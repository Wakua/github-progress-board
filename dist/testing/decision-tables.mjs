import { comparisonRows, matrixRows, resultLabel, tally, verdicts } from './decision-table-model.mjs';

const content = document.querySelector('#content');
const status = document.querySelector('#status');
const error = document.querySelector('#error');
const reload = document.querySelector('#reload');
const download = document.querySelector('#download');
const counts = ['A', 'D', 'E', 'Z', 'none'];
const countLabels = counts.map(code => code === 'none' ? '判定なし' : verdicts[code]);
let snapshot;

function el(tag, label, attributes = {}) {
  const element = document.createElement(tag);
  if (label !== null) element.textContent = label;
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}

function textCell(value, scope) {
  return el(scope ? 'th' : 'td', String(value ?? ''), scope ? { scope } : {});
}

function row(values, header = false) {
  const element = el('tr', null);
  element.append(...values.map((value, index) => value instanceof Node ? value
    : textCell(value, header ? 'col' : index === 0 ? 'row' : undefined)));
  return element;
}

function tableElement(caption, aria, values, body, className = '') {
  const region = el('div', null, { class: 'table-scroll', role: 'region', 'aria-label': aria, tabindex: '0' });
  const table = el('table', null, { class: className });
  const head = el('thead', null);
  head.append(row(values, true));
  if (caption) table.append(el('caption', caption));
  table.append(head, ...body);
  region.append(table);
  return region;
}

function tableHref(id) {
  return id ? '?table=' + encodeURIComponent(id) : location.pathname;
}

function tableLink(label, id) {
  const a = el('a', label, { href: tableHref(id) });
  a.addEventListener('click', event => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    history.pushState(null, '', tableHref(id));
    render(true);
  });
  return a;
}

function indexView() {
  const body = el('tbody', null);
  for (const table of snapshot.tables) {
    const title = el('th', null, { scope: 'row' });
    title.append(tableLink(table.id + '　' + table.title, table.id));
    const totals = tally(table.cases);
    body.append(row([title, table.cases.length, ...counts.map(code => totals[code])]));
  }
  const header = el('h2', '表一覧', { tabindex: '-1' });
  return [header, tableElement(null, '表一覧の判定件数', ['確認すること', 'ケース数', ...countLabels], [body], 'index')];
}

function compareTable(table) {
  const bodies = comparisonRows(table).map(({ label, rows }) => {
    const body = el('tbody', null);
    const heading = el('th', label, { scope: 'rowgroup', colspan: table.cases.length + 1, class: 'band' });
    body.append(row([heading]));
    for (const { item, values } of rows) body.append(row([item, ...values.map(value => typeof value === 'number' ? value + '件' : value)]));
    return body;
  });
  const verdictsRow = el('tbody', null);
  verdictsRow.append(row(['判定', ...table.cases.map(({ id, result }) => {
    const cell = textCell('');
    const link = el('a', resultLabel(result), {
      href: '#record-' + id, class: 'verdict verdict-' + (result.decision || 'none'),
      'aria-label': id + ' ' + resultLabel(result) + 'の実施記録',
    });
    cell.append(link);
    return cell;
  })]));
  return tableElement('比較表', 'ケース別の条件と期待結果', ['項目', ...table.cases.map(({ id }) => id)], [...bodies, verdictsRow], 'comparison');
}

function matrix(table) {
  const detail = el('details', null);
  detail.append(el('summary', '条件マトリクスを開く'));
  const body = el('tbody', null);
  for (const { group, item, value, marks } of matrixRows(table)) {
    const expected = group === '期待される結果';
    const cells = marks.map(mark => {
      const cell = textCell(mark);
      if (mark === '●') cell.className = expected ? 'mark expected' : 'mark condition';
      return cell;
    });
    body.append(row([group, item, value, ...cells]));
  }
  detail.append(tableElement('条件マトリクス（●は該当する値）', '設計レビューの条件マトリクス',
    ['区分', '項目', '値', ...table.cases.map(({ id }) => id)], [body], 'matrix'));
  if (table.notes.length) {
    const notes = el('ul', null);
    notes.append(...table.notes.map(note => el('li', note)));
    detail.append(notes);
  }
  return detail;
}

function records(table) {
  const section = el('section', null, { 'aria-labelledby': 'record-heading' });
  section.append(el('h3', '判定と実施記録', { id: 'record-heading' }),
    el('p', 'テスト環境　' + snapshot.environment, { class: 'source' }));
  const body = el('tbody', null);
  for (const { id, result, manual } of table.cases) {
    const record = row([id, resultLabel(result), manual ? '手のケース' : '自動テスト',
      result.performer || '—', result.date || '—', result.comment || '—']);
    record.id = 'record-' + id;
    record.tabIndex = -1;
    body.append(record);
  }
  section.append(tableElement(null, 'ケース別の実施記録',
    ['ケースID', '判定', '記録の種別', '担当者', '実施日', 'コメント'], [body], 'records'));
  return section;
}

function detailView(table) {
  const heading = el('h2', table.id + '　' + table.title, { tabindex: '-1' });
  const source = el('details', null);
  const metadata = el('dl', null);
  for (const name of ['前提データ', '操作', '出典', '種別']) {
    if (!table.metadata[name]) continue;
    metadata.append(el('dt', name === '種別' ? '設計時の種別' : name), el('dd', table.metadata[name]));
  }
  source.append(el('summary', '前提と出典'), metadata);
  return [tableLink('表一覧へ', null), heading, source, compareTable(table), matrix(table), records(table)];
}

function render(focus) {
  if (!snapshot) return;
  const requested = new URLSearchParams(location.search).get('table');
  const table = snapshot.tables.find(item => item.id === requested);
  const info = el('div', null, { class: 'source', 'data-version': snapshot.version });
  const version = el('code', snapshot.version.slice(0, 12), { title: snapshot.version });
  const commit = snapshot.autoCommits.length ? snapshot.autoCommits.map(value => value.slice(0, 12)).join('、') : 'なし';
  info.append('入力版 ', version, '　自動結果の版 ', el('span', commit, { title: snapshot.autoCommits.join('、') }));
  const matched = el('p', '判定は入力時の記録。現在の期待結果との一致は要照合。', { class: 'source' });
  const views = table ? detailView(table) : indexView();
  content.replaceChildren(info, matched, ...views);
  if (focus) content.querySelector('h2').focus();
}

async function load() {
  reload.disabled = true;
  download.disabled = true;
  error.hidden = true;
  status.textContent = '読み込み中…';
  try {
    const result = await fetch('/api/testing/decision-tables', { headers: { 'x-test-client': '1' } });
    const payload = await result.json();
    if (!result.ok) throw new Error(payload.message || '入力を読み込めませんでした。');
    snapshot = payload;
    render(false);
    status.textContent = '';
  } catch (failure) {
    status.textContent = '';
    error.textContent = failure.message + (snapshot ? ' 表示と書き出しには直前に取得した入力版を使います。' : '');
    error.hidden = false;
  } finally {
    reload.disabled = false;
    download.disabled = !snapshot;
  }
}

window.addEventListener('popstate', () => render(false));
reload.addEventListener('click', load);
download.addEventListener('click', async () => {
  const displayed = snapshot;
  if (!displayed) return;
  try {
    const { decisionTableWorkbook } = await import('./decision-table-workbook.mjs');
    const url = URL.createObjectURL(new Blob(decisionTableWorkbook(displayed), {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }));
    const a = el('a', null, { href: url, download: 'デシジョンテーブル-' + displayed.version.slice(0, 12) + '.xlsx' });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    error.textContent = 'Excelを書き出せませんでした。';
    error.hidden = false;
  }
});
void load();
