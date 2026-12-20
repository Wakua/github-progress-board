export const IMPORT_FIELDS = [
  ['title','タイトル'], ['category','カテゴリ'], ['steps','手順'], ['expected','期待結果'],
  ['parameters','組み合わせ'], ['preconditions','事前条件'], ['purpose','目的'], ['cleanup','事後処理'],
  ['priority','優先度'], ['type','テスト種別'], ['status','状態'], ['reference','関連する仕様'], ['notes','備考']
];

const unsupported = message => { throw new Error(message); };
const textLimit = 1024 * 1024;
export const CASE_IMPORT_BODY_LIMIT = 4 * 1024 * 1024;
export const caseImportTooLargeMessage = '取込データが4 MiBを超えています。行を分けるか、共通の手順・期待結果を短くしてください。';

export function caseImportRequestTooLarge(payload) {
  return new TextEncoder().encode(JSON.stringify(payload)).length > CASE_IMPORT_BODY_LIMIT;
}
const aliases = {
  title: ['title','ケース名','観点'], category: ['category','分類'], steps: ['steps','操作手順'],
  expected: ['expected','expected result','確認結果'], preconditions: ['preconditions','前提'],
  priority: ['priority','重要度'], type: ['type'], status: ['status'], purpose: ['purpose'], cleanup: ['cleanup'],
  notes: ['notes','確認内容'], reference: ['reference']
};

export function readTable(text) {
  if (new TextEncoder().encode(text).length > textLimit) unsupported('貼り付けられる表は1 MiBまでです。');
  const input = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const rows = [];
  let row = [], cell = '', quoted = false, closed = false, line = 1, rowStart = 1;
  for (let i = 0; i <= input.length; i++) {
    const current = input[i];
    if (quoted) {
      if (current === undefined) unsupported('引用符で囲ったセルを閉じてください。');
      if (current === '"' && input[i+1] === '"') { cell += '"'; i++; }
      else if (current === '"') { quoted = false; closed = true; }
      else cell += current;
    } else if (current === '\t' || current === '\n' || current === undefined) {
      row.push(cell);
      if (current !== '\t') {
        rows.push({number:rowStart,cells:row});
        row = [];
        rowStart = line+1;
      }
      cell = ''; closed = false;
    } else if (closed) {
      unsupported('引用符の後に余分な文字があります。');
    } else if (current === '"' && !cell) {
      quoted = true;
    } else {
      cell += current;
    }
    if (current === '\n') line++;
  }
  return normalizeTable(rows);
}

export function normalizeTable(rows) {
  const nonEmpty = rows.filter(row => row.cells.some(cell => cell?.trim()));
  if (nonEmpty.length < 2) unsupported('1行目に列名、その下にケースの行がある表を選んでください。');
  if (nonEmpty.length > 501) unsupported('一度に取り込めるケースは500件までです。');
  const width = Math.max(...nonEmpty.map(row => row.cells.length));
  if (width > 50) unsupported('一度に取り込める列は50列までです。');
  const headers = Array.from({length:width},(_,index)=>nonEmpty[0].cells[index]?.trim() || '列 ' + (index+1));
  const dataRows = nonEmpty.slice(1);
  return {
    headers,
    rows:dataRows.map(row=>Array.from({length:width},(_,index)=>row.cells[index] || '')),
    rowNumbers:dataRows.map(row=>row.number)
  };
}

export function suggestMapping(headers,source) {
  if (source==='PICT') return headers.map(()=> 'parameters');
  const used = new Set();
  return headers.map(header => {
    const normalized = header.trim().toLowerCase();
    const field = IMPORT_FIELDS.find(([key,label])=>
      key!=='parameters' && !used.has(key) && [label,...(aliases[key]||[])].includes(normalized));
    if (!field) return '';
    used.add(field[0]);
    return field[0];
  });
}

const choices = {
  status: {draft:'Draft',active:'Active',deprecated:'Deprecated','下書き':'Draft','有効':'Active','廃止':'Deprecated'},
  priority: {high:'High',medium:'Medium',low:'Low','高':'High','中':'Medium','低':'Low'},
  type: {manual:'Manual',automated:'Automated',exploratory:'Exploratory','手動':'Manual','自動':'Automated','探索的':'Exploratory'}
};

export function prepareImportRows(table, mapping, shared={}) {
  const unique = mapping.filter(key=>key && key!=='parameters');
  if (new Set(unique).size !== unique.length) unsupported('同じ項目に2つ以上の列を割り当てています。');
  return table.rows.map((row,index)=>{
    const rowNumber = table.rowNumbers[index];
    const values = {};
    const parameters = [];
    for (let column=0; column<mapping.length; column++) {
      const key = mapping[column], field = row[column]?.trim();
      if (!key || !field) continue;
      if (key==='parameters') { parameters.push(table.headers[column] + '=' + field); continue; }
      const options = choices[key];
      if (options && !Object.hasOwn(options,field.toLowerCase())) unsupported(rowNumber + '行目の' + IMPORT_FIELDS.find(([id])=>id===key)[1] + 'を確認してください。');
      values[key] = options ? options[field.toLowerCase()] : field;
    }
    if (!Object.keys(values).length && !parameters.length) unsupported(rowNumber + '行目に取り込む値がありません。');
    values.title ||= parameters.join(' / ').slice(0,500) || '取込ケース ' + (index+1);
    if (parameters.length) values.preconditions = [values.preconditions,...parameters].filter(Boolean).join('\n');
    values.steps ||= shared.steps?.trim() || '';
    values.expected ||= shared.expected?.trim() || '';
    values.status = !values.steps || !values.expected ? 'Draft' : values.status || 'Active';
    for (const [key,value] of Object.entries(values)) {
      const limit = {title:500,category:120,reference:2000}[key] || 20000;
      if (value.length > limit || value.includes('\0')) unsupported(rowNumber + '行目の' + IMPORT_FIELDS.find(([id])=>id===key)[1] + 'が長すぎるか、無効な文字を含みます。');
    }
    return values;
  });
}
