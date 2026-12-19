import { comparisonRows, matrixLegend, matrixRows, resultLabel, tally, verdicts } from './decision-table-model.mjs';
import { createSpreadsheet, spreadsheet, xmlText } from './spreadsheet-package.mjs';

const styles = {
  normal: ['192D39', 'FFFFFF'], heading: ['FFFFFF', '153E39'], title: ['153E39', 'E1F1EB'],
  matrix: ['FFFFFF', '16365A'], rule: ['192D39', 'F1F5F6'], condition: ['134D7E', 'E2EEFB'],
  expected: ['086258', 'DBF0E8'], pass: ['086258', 'DBF0E8'], bad: ['843817', 'FBE6DF'],
  pending: ['714206', 'FBE9C0'], date: ['192D39', 'FFFFFF'], link: ['075DAA', 'E3F1FA'],
  summaryTable: ['16365A', 'F1F5F6'], summaryCases: ['1B51A5', 'E2EEFB'],
  summaryPass: ['086258', 'DBF0E8'], summaryBad: ['843817', 'FBE6DF'], summaryPending: ['714206', 'FBE9C0'],
};
const styleIds = new Map(Object.keys(styles).map((style, index) => [style, index + 1]));
const cell = (value, style = 'normal', target) => ({ value, style, target });
const cells = (values, style = 'normal') => values.map(value => cell(value, style));
const text = value => xmlText(String(value ?? ''));

function styleSheet() {
  const colors = Object.values(styles);
  const fonts = colors.map(([ink], index) =>
    `<font>${!['normal', 'rule', 'date'].includes(Object.keys(styles)[index]) ? '<b/>' : ''}<sz val="11"/><color rgb="FF${ink}"/><name val="Yu Gothic"/></font>`);
  const fills = colors.map(([, fill]) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${fill}"/><bgColor indexed="64"/></patternFill></fill>`);
  const xfs = colors.map((_, i) => `<xf numFmtId="${Object.keys(styles)[i] === 'date' ? 164 : 0}" fontId="${i}" fillId="${i + 2}" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center" wrapText="1"${Object.keys(styles)[i].startsWith('summary') ? ' horizontal="center"' : ''}/></xf>`);
  return `<styleSheet xmlns="${spreadsheet}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts><fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length + 2}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fills.join('')}</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length + 1}"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
}

function columnName(index) {
  let result = '';
  for (let column = index + 1; column; column = Math.floor((column - 1) / 26)) {
    result = String.fromCharCode(65 + (column - 1) % 26) + result;
  }
  return result;
}

function worksheet(rows, widths, spans = []) {
  const links = [];
  const columns = widths.map((width, index) =>
    `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('');
  const data = rows.map((row, index) => {
    const rowNumber = index + 1;
    const span = spans.find(item => item.row === rowNumber);
    const height = Math.max(1, ...row.flatMap(({ value }, column) => {
      const width = span?.start === column ? widths.slice(column, span.end + 1).reduce((sum, item) => sum + item, 0) : widths[column];
      return String(value ?? '').split('\n').reduce((lines, line) => {
        const size = [...line].reduce((length, char) => length + (char.codePointAt(0) > 255 ? 2 : 1), 0);
        return lines + Math.max(1, Math.ceil(size / Math.max(5, width - 2)));
      }, 0);
    }));
    const values = row.map(({ value, style, target }, column) => {
      if (value === '' && style === 'normal' && !target) return '';
      const ref = columnName(column) + rowNumber;
      if (target) links.push(`<hyperlink ref="${ref}" location="${text(target)}" display="${text(value)}"/>`);
      const attributes = `r="${ref}" s="${styleIds.get(style)}"`;
      return typeof value === 'number' ? `<c ${attributes}><v>${value}</v></c>`
        : `<c ${attributes} t="inlineStr"><is><t xml:space="preserve">${text(value)}</t></is></c>`;
    }).join('');
    return `<row r="${rowNumber}" ht="${Math.min(409, 7 + 15 * height)}" customHeight="1">${values}</row>`;
  }).join('');
  const merges = spans.map(({ row, start, end }) => `<mergeCell ref="${columnName(start)}${row}:${columnName(end)}${row}"/>`);
  return `<worksheet xmlns="${spreadsheet}"><sheetViews><sheetView showGridLines="0" workbookViewId="0"/></sheetViews><cols>${columns}</cols><sheetData>${data}</sheetData>${merges.length ? `<mergeCells count="${merges.length}">${merges.join('')}</mergeCells>` : ''}${links.length ? `<hyperlinks>${links.join('')}</hyperlinks>` : ''}</worksheet>`;
}

function detailSheet(table, snapshot) {
  const cases = table.cases;
  const last = Math.max(5, cases.length + 3);
  const caseWidth = cases.length <= 2 ? 32 : cases.length <= 4 ? 25 : 20;
  const widths = [3, 16, 28, 24, ...Array(last - 3).fill(caseWidth)];
  const rows = [];
  const spans = [];
  const add = (values, style) => rows.push([cell(''), ...cells(values, style)]);
  const span = (start, end = last) => { if (start < end) spans.push({ row: rows.length, start, end }); };
  const band = (value, style) => { add([value], style); span(1); };
  const metadata = (label, value) => { add([label, value || '未記録'], 'rule'); span(2); };
  add([]);
  add(['', '', table.id]);
  band(table.title, 'title');
  for (const label of ['前提データ', '操作', '出典']) {
    const source = label === '出典' ? [table.metadata[label], 'DT/' + table.filename].filter(Boolean).join('　') : table.metadata[label];
    metadata(label, source);
  }
  metadata('設計時の種別', table.metadata.種別);
  add([]);
  add(['ケースID', '', '', ...cases.map(({ id }) => id)], 'heading'); span(1, 3);
  for (const { label, rows: groups } of comparisonRows(table)) {
    for (const [index, { item, values }] of groups.entries()) {
      const kind = label === '期待結果' ? 'heading' : label === '条件' ? 'title' : label === '確認件数' ? 'pending' : 'rule';
      const compare = label === '期待結果' && values.length >= 3 && new Set(values).size === 2 &&
        values.every(value => value && !String(value).startsWith('ー'));
      rows.push([cell(''), cell(index === 0 ? label : '', kind), cell(item), cell(''),
        ...values.map(value => {
          const emphasized = compare && values.filter(other => value === other).length === 1;
          const style = emphasized ? 'pending' : label === '確認件数' && value > 0 ? 'expected' : index % 2 ? 'rule' : 'normal';
          return cell(typeof value === 'number' ? value + ' 件' : value, style);
        })]);
      span(2, 3);
    }
  }
  const verdictCells = cases.map(({ result }) => cell(resultLabel(result),
    result.decision === 'A' ? 'pass' : result.decision ? 'bad' : 'pending'));
  rows.push([cell(''), ...cells(['判定', '', ''], 'heading'), ...verdictCells]); span(1, 3);
  add([]);
  const matrix = rows.length + 1;
  band('設計レビュー ／ 条件マトリクス', 'matrix');
  rows.push([cell(''), cell('比較表に戻る', 'link', `'${table.id}'!B2`), cell('● 該当する値')]);
  add(['区分', '項目', '値', ...cases.map(({ id }) => id)], 'matrix');
  for (const { group, item, value, marks } of matrixRows(table)) {
    const kind = group === '期待される結果' ? 'expected' : 'condition';
    rows.push([cell(''), cell(group, kind), cell(item), cell(value), ...marks.map(mark => cell(mark, mark === '●' ? kind : 'rule'))]);
  }
  const legend = matrixLegend(table);
  if (legend) metadata('記号', legend);
  for (const note of table.notes) metadata('設計メモ', note);
  rows.push([cell(''), ...cells(['判定', '', ''], 'matrix'), ...verdictCells]); span(1, 3);
  add([]);
  const results = rows.length + 1;
  band('判定と実施記録', 'title');
  rows.push([cell(''), cell('比較表に戻る', 'link', `'${table.id}'!B2`)]);
  metadata('テスト環境', snapshot.environment);
  metadata('入力版', snapshot.version);
  add(['ケースID', '判定', '担当者', '実施日', 'コメント'], 'heading'); span(5);
  for (const [index, { id, result }] of cases.entries()) {
    const date = result.date ? Date.parse(result.date + 'T00:00:00Z') / 86400000 + 25569 : '';
    add([id, result.decision, result.performer, date, result.comment], index % 2 ? 'rule' : 'normal');
    if (result.date) rows.at(-1)[4] = cell(date, 'date');
    span(5);
  }
  rows[1][1] = cell('全体集計へ', 'link', "'目次'!B2");
  rows[1][2] = cell('判定と実施記録', 'link', `'${table.id}'!B${results}`);
  rows[1][4] = cell('設計レビュー', 'link', `'${table.id}'!B${matrix}`);
  return { name: table.id, xml: worksheet(rows, widths, spans), matrix };
}

export function decisionTableWorkbook(snapshot) {
  const details = snapshot.tables.map(table => detailSheet(table, snapshot));
  const totals = tally(snapshot.tables.flatMap(table => table.cases));
  const rows = [
    [],
    cells(['', 'デシジョンテーブル ／ 全体集計'], 'heading'),
    cells(['', '入力版', snapshot.version]),
    cells(['', '自動結果のコミット', snapshot.autoCommits.join('　') || 'なし']),
  ];
  const spans = [{ row: 2, start: 1, end: 10 }, ...[3, 4].map(row => ({ row, start: 2, end: 10 }))];
  const cards = [
    { start: 1, end: 1, label: '表', value: snapshot.tables.length + ' 表', style: 'summaryTable' },
    { start: 2, end: 2, label: 'ケース', value: Object.values(totals).reduce((sum, count) => sum + count, 0) + ' 件', style: 'summaryCases' },
    { start: 3, end: 4, label: '合格', value: totals.A + ' 件', style: 'summaryPass' },
    { start: 5, end: 7, label: '不合格・実施不可・不備', value: (totals.D + totals.E + totals.Z) + ' 件', style: 'summaryBad' },
    { start: 8, end: 10, label: '未実施・判定保留', value: totals.none + ' 件', style: 'summaryPending' },
  ];
  for (const field of ['label', 'value']) {
    const cardRow = [];
    for (const { start, end, label, value, style } of cards) {
      cardRow[start] = cell(field === 'label' ? label : value, style);
      if (start !== end) spans.push({ row: rows.length + 1, start, end });
    }
    rows.push(cardRow);
  }
  rows.push(cells(['', '判定記号　A 合格 ／ D 不合格 ／ E 実施不可 ／ Z ケース不備 ／ 空欄 未実施・判定保留'], 'rule'));
  spans.push({ row: rows.length, start: 1, end: 10 });
  rows.push(cells(['', '表ID', '確認すること', 'ケース数', ...Object.entries(verdicts).map(([id, label]) => id + ' ' + label),
    '判定なし', '比較表', '設計レビュー'], 'heading'));
  rows.at(-1)[10].style = 'matrix';
  snapshot.tables.forEach((table, index) => {
    const counts = tally(table.cases);
    const shade = index % 2 ? 'rule' : 'normal';
    rows.push([...cells(['', table.id, table.title, table.cases.length], shade),
      cell(counts.A, counts.A ? 'pass' : shade),
      ...[counts.D, counts.E, counts.Z].map(value => cell(value, value > 0 ? 'bad' : shade)),
      cell(counts.none, counts.none ? 'pending' : shade),
      cell('比較表 ›', 'link', `'${table.id}'!B2`), cell('レビュー ›', 'link', `'${table.id}'!B${details[index].matrix}`)]);
  });
  rows.push(cells(['', '判定は入力時の記録。現在の期待結果との一致は要照合。'], 'rule'));
  spans.push({ row: rows.length, start: 1, end: 10 });
  const index = worksheet(rows, [3, 20, 42, 11, 11, 11, 13, 14, 14, 17, 17], spans);
  return createSpreadsheet([{ name: '目次', xml: index }, ...details], styleSheet());
}
