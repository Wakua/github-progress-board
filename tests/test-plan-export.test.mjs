import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import { canExportPlan, exportPlan } from '../dist/testing/plan-export.mjs';

const plan = {
  id: 'TP-1', name: '予約 / 確認', state: 'Draft', version: '1.4', build: 'demo-04',
  conditions: [{ os: 'Windows', version: '11', model: 'Model A' }, { os: 'iOS', version: '18', model: 'iPhone' }],
  caseIds: ['TC-2', 'TC-1'],
  results: Array.from({ length: 4 }, () => ({ status: 'Not Run', recordedAt: null })),
};
const cases = [
  { id: 'TC-1', title: '検索', steps: '検索する', expected: '表示する', preconditions: ' ', cleanup: '' },
  { id: 'TC-2', title: '予約を保存', preconditions: '予約画面', steps: '1. 入力する\n2. 保存する', expected: '=1+1\n確認 & <完了>', cleanup: '後片付け' },
];

test('only complete sets of unrecorded units in open plans can be exported', () => {
  assert.equal(canExportPlan(plan), true);
  assert.equal(canExportPlan({ ...plan, state: 'In Progress' }), true);
  for (const variant of [
    { ...plan, version: '' }, { ...plan, version: '  ' },
    { ...plan, results: [] }, { ...plan, state: 'Completed' }, { ...plan, state: 'Archived' },
    { ...plan, results: [{ status: 'Not Run', recordedAt: '2026-11-29' }, ...plan.results.slice(1)] },
    { ...plan, results: [{ status: 'Failed', recordedAt: null }, ...plan.results.slice(1)] },
  ]) {
    assert.equal(canExportPlan(variant), false);
    assert.throws(() => exportPlan(variant, cases, 'md'), /結果を記録していない/);
  }
  assert.throws(() => exportPlan(plan, cases.slice(0, 1), 'xlsx'), /TC-2 が見つかりません/);
});

test('a saved case with missing instructions cannot be exported in either format', () => {
  for (const field of ['steps','expected']) {
    const incomplete = [{ ...cases[0], [field]: ' ' }, cases[1]];
    assert.equal(canExportPlan(plan, incomplete), false);
    for (const format of ['md','xlsx']) {
      assert.throws(() => exportPlan(plan, incomplete, format), /手順と期待結果/);
    }
  }
});

test('Markdown keeps the saved condition and case order, excludes blank optional fields and quotes markup', async () => {
  const output = exportPlan(plan, cases, 'md');
  assert.equal(output.name, 'TP-1-予約 - 確認.md');
  const text = await output.blob.text();
  assert.match(text, /Windows 11 ／ Model A<br>iOS 18 ／ iPhone/);
  assert.ok(text.includes('1\\. 入力する<br>\n2\\. 保存する'));
  assert.match(text, /予約を保存[^]*事前条件[^]*手順[^]*期待結果[^]*事後処理[^]*検索/);
  assert.match(text, /確認 &amp; &lt;完了&gt;/);
  assert.equal((text.match(/\*\*事前条件\*\*/g) ?? []).length, 1);
  assert.doesNotMatch(await exportPlan({ ...plan, build: '' }, cases, 'md').blob.text(), /対象ビルド/);
});

test('Markdown preserves links, the written step numbers, indent and identifiers', async () => {
  const url = 'http://localhost:4319/my-app/user_list?id=1&mode=read#top';
  const steps = `1. 開く (${url})\n3. 保存する\n\n    a_b\n  1) 表示する\n\t5) 戻る`;
  const text = await exportPlan(plan, [{ ...cases[0], steps }, cases[1]], 'md').blob.text();
  assert.ok(text.includes(`1\\. 開く (<${url}>)<br>\n3\\. 保存する<br>\n<br>\n`));
  assert.ok(text.includes('&nbsp;&nbsp;&nbsp;&nbsp;a\\_b<br>\n&nbsp;&nbsp;1\\) 表示する<br>\n&nbsp;&nbsp;&nbsp;&nbsp;5\\) 戻る'));
  assert.match(text, /\| 計画ID \| TP-1 \|/);
  assert.match(text, /\| 対象ビルド \| demo-04 \|/);
});

test('Markdown starts a paragraph when the saved body begins with a blank line', async () => {
  const url = 'http://localhost:4319/x';
  for (const newline of ['\n', '\r\n', '\r']) {
    const steps = ['', '1. a_b を開く', url, '[保存]を押す'].join(newline);
    const text = await exportPlan(plan, [{ ...cases[0], steps }, cases[1]], 'md').blob.text();
    const expected = ['&nbsp;', '1\\. a\\_b を開く', '<' + url + '>', '\\[保存\\]を押す'].join('<br>\n');
    assert.ok(text.includes('**手順**\n\n' + expected + '\n\n'));
  }
});

async function workbookParts(blob) {
  const zip = Buffer.from(await blob.arrayBuffer());
  const parts = new Map();
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    const nameSize = zip.readUInt16LE(offset + 26);
    const dataSize = zip.readUInt32LE(offset + 18);
    const name = zip.toString('utf8', offset + 30, offset + 30 + nameSize);
    const start = offset + 30 + nameSize;
    const bytes = zip.subarray(start, start + dataSize);
    assert.equal(crc32(bytes), zip.readUInt32LE(offset + 14));
    parts.set(name, bytes.toString('utf8'));
    offset = start + dataSize;
  }
  assert.equal(zip.readUInt32LE(offset), 0x02014b50);
  assert.equal(parts.size, 6);
  return parts;
}

test('Excel stores multiline Japanese text in the same order and does not turn case text into formulas', async () => {
  const output = exportPlan(plan, cases, 'xlsx');
  assert.equal(output.name, 'TP-1-予約 - 確認.xlsx');
  const parts = await workbookParts(output.blob);
  const sheet = parts.get('xl/worksheets/sheet1.xml');
  assert.match(sheet, /Windows 11 ／ Model A\niOS 18 ／ iPhone/);
  assert.match(sheet, /予約を保存[^]*事前条件[^]*手順[^]*期待結果[^]*事後処理[^]*検索/);
  assert.match(sheet, /t="inlineStr"><is><t xml:space="preserve">=1\+1\n確認 &amp; &lt;完了&gt;/);
  assert.doesNotMatch(sheet, /<f[ >]/);
});

test('Excel puts long paragraphs and individual long lines into successive readable rows', async () => {
  const expected = Array.from({ length: 40 }, (_, index) => `期待結果 ${index + 1}`).join('\n');
  const steps = '長'.repeat(1700);
  const output = exportPlan(plan, [cases[0], { ...cases[1], steps, expected }], 'xlsx');
  const sheet = (await workbookParts(output.blob)).get('xl/worksheets/sheet1.xml');
  const rows = [...sheet.matchAll(/<row r="\d+" ht="(\d+)"[^>]*>(.*?)<\/row>/gs)];
  const cells = row => [...row[2].matchAll(/<t xml:space="preserve">(.*?)<\/t>/gs)].map(match => match[1]);
  const stepsIndex = rows.findIndex(row => cells(row)[0] === '手順');
  const expectedIndex = rows.findIndex(row => cells(row)[0] === '期待結果');
  const cleanupIndex = rows.findIndex(row => cells(row)[0] === '事後処理');
  const stepRows = rows.slice(stepsIndex, expectedIndex);
  const expectedRows = rows.slice(expectedIndex, cleanupIndex);
  assert.ok(stepRows.length > 1 && expectedRows.length > 1);
  assert.equal(stepRows.map(row => cells(row)[1]).join(''), steps);
  assert.equal(expectedRows.map(row => cells(row)[1]).join(''), expected);
  assert.ok([...stepRows, ...expectedRows].every(row => Number(row[1]) <= 342));
});
