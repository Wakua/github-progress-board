import { readdir, readFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

const tableIdPattern = /^DT-[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*$/;
const decisions = new Set(['A', 'D', 'E', 'Z']);
const statuses = new Set(['passed', 'failed', 'skipped']);
const columns = ['区分', '項目', '値'];
const manualColumns = ['ID', '判定(A/D/E/Z)', '担当者', '実施日', 'コメント'];
const dateInJapan = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo', dateStyle: 'short' });

function cells(line) {
  const parts = line.trim().split(/(?<!\\)\|/u);
  if (parts.length === 1) return null;
  if (parts[0] === '') parts.shift();
  if (parts.at(-1) === '') parts.pop();
  return parts.map(value => value.replaceAll('\\|', '|').trim());
}

function readMarkdownTable(lines, { heading, label, looksLikeRow }) {
  const splitRows = lines.map(cells);
  const start = splitRows.findIndex(row => row && heading(row));
  if (start === -1) return { header: null, rows: [], notes: lines };
  const header = splitRows[start];
  const separator = splitRows[start + 1];
  if (separator?.length !== header.length || !separator.every(cell => /^:?-+:?$/.test(cell))) {
    throw new Error(label + ' の表に見出しと同じ列数の区切り行が必要です。');
  }

  const rows = [];
  const notes = lines.slice(0, start);
  let inTable = true;
  for (let index = start + 2; index < lines.length; index++) {
    const line = lines[index].trim();
    if (!line) inTable = false;
    if (line && (inTable || looksLikeRow(line))) {
      const row = splitRows[index];
      if (row?.length !== header.length) {
        throw new Error(label + ' の表の列数がそろっていません。' + (index + 1) + '行目: ' + line);
      }
      rows.push(row);
    } else {
      notes.push(lines[index]);
    }
  }
  return { header, rows, notes };
}

function parseTable(id, title, source, filename) {
  if (!tableIdPattern.test(id) || id.length > 31) throw new Error(filename + ' の表IDが不正です: ' + id);
  const { header, rows, notes: sourceNotes } = readMarkdownTable(source, {
    heading: row => columns.every((value, index) => row[index] === value),
    label: id,
    looksLikeRow: line => /^(?:\||必須条件|オプション条件|期待される結果|ケース情報)/u.test(line),
  });
  if (!header || header.length <= 3) {
    throw new Error(id + ' の見出しは「区分 | 項目 | 値 | ケース番号」です。');
  }
  const numbers = header.slice(3);
  if (new Set(numbers).size !== numbers.length || numbers.some(value => !/^[1-9]\d*$/.test(value))) {
    throw new Error(id + ' のケース番号が不正または重複しています。');
  }
  if (!rows.length) throw new Error(id + ' の表に条件や期待結果の行がありません。');

  const fields = new Map();
  const metadata = {};
  const notes = [];
  for (const line of sourceNotes.filter(value => value.trim())) {
    const label = line.match(/^-\s*(出典|前提データ|操作|種別)：(.*)$/);
    if (label) metadata[label[1]] = label[2].trim();
    else notes.push(line.replace(/^\s*-\s*/, '').trim());
  }
  if (!metadata.種別) throw new Error(id + ' の種別がありません。');
  for (const [group, item, value, ...marks] of rows) {
    const key = JSON.stringify([group, item]);
    if (!fields.has(key)) fields.set(key, { group, item, values: [] });
    fields.get(key).values.push({ value, marks });
  }
  const details = [...fields.values()];
  const cases = numbers.map((number, index) => {
    const kind = details.find(field => field.group === 'ケース情報' && field.item === '種別');
    const type = kind?.values[0]?.marks[index] || metadata.種別;
    return { id: id.slice(3) + '-' + number, manual: type === '手のケース' };
  });
  return { id, title, filename, metadata, notes, fields: details, cases };
}

export function parseDecisionTables(text, filename) {
  const parts = text.replace(/^\uFEFF/, '').split(/^##\s+(DT-\S+)\s+(.+)$/mu);
  const tables = [];
  for (let index = 1; index < parts.length; index += 3) {
    tables.push(parseTable(parts[index], parts[index + 1].trim(), parts[index + 2].split(/\r?\n/), filename));
  }
  if (!tables.length) throw new Error(filename + ' にデシジョンテーブルがありません。');
  return tables;
}

export function parseManualResults(text) {
  const { header, rows } = readMarkdownTable(text.split(/\r?\n/), {
    heading: row => row.length === manualColumns.length &&
      row.every((value, index) => value.replace(/[（）]/g, mark => mark === '（' ? '(' : ')') === manualColumns[index]),
    label: '結果.md',
    looksLikeRow: line => /^(?:\||[A-Z][A-Z0-9-]*-\d+(?=\s|\||$))/u.test(line),
  });
  if (!header) {
    throw new Error('結果.md の見出しは「' + manualColumns.join(' | ') + '」です。');
  }
  const results = new Map();
  const ids = new Set();
  for (const row of rows) {
    const [id, decision, performer, date, comment] = row;
    if (row.length !== 5 || !id || ids.has(id)) throw new Error('手動結果のIDが空欄、重複、または列数が不正です: ' + id);
    ids.add(id);
    if (!decision && !performer && !date && !comment) continue;
    if (!decisions.has(decision) || !performer || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        new Date(date + 'T00:00:00Z').toJSON()?.slice(0, 10) !== date) {
      throw new Error(id + ' の手動結果には A/D/E/Z、担当者、実施日（YYYY-MM-DD）が必要です。');
    }
    results.set(id, { decision, performer, date, comment, state: 'manual' });
  }
  return results;
}

function groupAutoResults(raw) {
  if (!Array.isArray(raw)) throw new Error('自動結果JSONは配列で指定します。');
  const groups = new Map();
  for (const [index, entry] of raw.entries()) {
    const { id, status, file, testName, finishedAt, commit } = entry ?? {};
    const textFields = [id, file, testName, finishedAt, commit];
    if (!textFields.every(value => typeof value === 'string' && value.trim()) || !statuses.has(status) ||
        !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(finishedAt) ||
        !Number.isFinite(Date.parse(finishedAt)) || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(commit)) {
      throw new Error('自動結果JSONの ' + (index + 1) + ' 件目の6項目を確認してください。');
    }
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(entry);
  }
  return groups;
}

const unrun = (state, comment = '') => ({ decision: '', performer: '', date: '', comment, state });
function summarizeAuto(entries) {
  if (!entries.length) return unrun('missing');
  const failures = entries.filter(entry => entry.status === 'failed');
  const passes = entries.filter(entry => entry.status === 'passed');
  if (!failures.length && !passes.length) return unrun('skipped', 'スキップのみ（' + entries.length + '件）');

  const date = dateInJapan.format(Math.max(...entries.map(entry => Date.parse(entry.finishedAt))));
  if (!failures.length && passes.length !== entries.length) {
    return { decision: '', performer: '自動テスト', date, state: 'mixed',
      comment: '合格 ' + passes.length + '件・スキップ ' + (entries.length - passes.length) + '件' };
  }
  const contributing = failures.length ? failures : passes;
  const comment = [...new Set(contributing.map(entry => {
    const source = entry.file + ' @ ' + entry.commit.slice(0, 7);
    return failures.length ? entry.testName + '\n' + source : source;
  }))].join('\n');
  return { decision: failures.length ? 'D' : 'A', performer: '自動テスト', date, comment, state: 'automatic' };
}

export function combineResults(tables, automatic, manual) {
  const byId = new Map();
  const tableIds = new Set();
  for (const table of tables) {
    if (tableIds.has(table.id)) throw new Error('表IDが重複しています: ' + table.id);
    tableIds.add(table.id);
    for (const testCase of table.cases) byId.set(testCase.id, testCase);
  }
  const auto = groupAutoResults(automatic);
  for (const id of auto.keys()) {
    if (!byId.has(id) || byId.get(id).manual) throw new Error('自動結果に自動ケースとして定義されていないIDがあります: ' + id);
  }
  for (const id of manual.keys()) {
    if (!byId.get(id)?.manual) throw new Error('手動結果に手のケースとして定義されていないIDがあります: ' + id);
  }
  return tables.map(table => ({
    ...table,
    cases: table.cases.map(testCase => ({
      ...testCase,
      result: testCase.manual ? manual.get(testCase.id) ?? unrun('manual-unrun') : summarizeAuto(auto.get(testCase.id) ?? []),
    })),
  }));
}

export async function readDecisionTables(directory) {
  const root = join(resolve(directory), 'DT');
  const files = (await readdir(root, { withFileTypes: true }))
    .filter(entry => entry.isFile() && /\.md$/i.test(entry.name)).map(entry => entry.name).sort();
  if (!files.length) throw new Error(root + ' に DT の Markdown がありません。');
  const documents = await Promise.all(files.map(file => readFile(join(root, file), 'utf8')));
  return documents.flatMap((text, index) => parseDecisionTables(text, basename(files[index])));
}

export function coverageMarkdown(tables) {
  const cases = tables.flatMap(table => table.cases);
  const list = entries => entries.length ? entries.map(({ id, result }) => '- ' + id +
    (result.comment ? '　' + result.comment : '')).join('\n') : '該当なし';
  return [
    '# 網羅の確認', '', '## 自動テスト未実装のケース', '',
    '結果なし、またはスキップのみの自動ケース。', '',
    list(cases.filter(({ result }) => ['missing', 'skipped'].includes(result.state))), '',
    '## 合格とスキップが混在するケース', '',
    list(cases.filter(({ result }) => result.state === 'mixed')), '',
    '## 未実施の手のケース', '',
    list(cases.filter(({ result }) => result.state === 'manual-unrun')), '',
  ].join('\n');
}
