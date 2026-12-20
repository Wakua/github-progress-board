import assert from 'node:assert/strict';
import test from 'node:test';
import { combineResults, coverageMarkdown, parseDecisionTables, parseManualResults } from '../scripts/decision-table-data.mjs';

const headers = '| ID | 判定(A/D/E/Z) | 担当者 | 実施日 | コメント |\n| --- | --- | --- | --- | --- |\n';
const actualLike = `## DT-EX-01 検索
- 種別：統合

| 区分 | 項目 | 値 | 1 | 2 | 3 | 4 | 5 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 必須条件 | 予約状態 | 確定 | ○ | ○ | ○ | ○ | ○ |
| 期待される結果 | 一覧 | 検索対象が見える | ○ | ○ | ○ | ○ | ○ |
`;
const human = `## DT-EX-02 台帳
- 種別：手のケース

| 区分 | 項目 | 値 | 1 | 2 | 3 | 4 |
| --- | --- | --- | --- | --- | --- | --- |
| 期待される結果 | 帳票 | 対象の氏名が出る | ○ | ○ | ○ | ○ |
`;
const tables = () => parseDecisionTables(actualLike + '\n' + human, 'example.md');
const record = (caseNumber, status) => ({
  id: 'EX-01-' + caseNumber, status, file: 'tests/search.test.mjs', testName: '検索',
  finishedAt: '2026-12-19T16:00:00.000Z', commit: '1'.repeat(40),
});

test('自動結果は不合格優先で集約し、スキップのみ・0件・合格との混在を区別する', () => {
  const automatic = [
    record(1, 'passed'), record(1, 'passed'),
    record(2, 'passed'), record(2, 'skipped'), record(2, 'failed'),
    record(3, 'skipped'), record(5, 'passed'), record(5, 'skipped'),
  ];
  const result = combineResults(tables(), automatic, new Map());
  const cases = result[0].cases.map(({ result }) => result);
  assert.deepEqual(cases.map(({ decision, state }) => [decision, state]), [
    ['A', 'automatic'], ['D', 'automatic'], ['', 'skipped'], ['', 'missing'], ['', 'mixed'],
  ]);
  assert.equal(cases[0].date, '2026-12-20');
  assert.match(cases[1].comment, /検索\ntests\/search\.test\.mjs @ 1111111/u);
  assert.equal(cases[4].comment, '合格 1件・スキップ 1件');
  const report = coverageMarkdown(result);
  assert.match(report, /未実装のケース[\s\S]*EX-01-3[^\n]*スキップのみ[^\n]*\n- EX-01-4\n\n## 合格とスキップが混在するケース\n\n- EX-01-5/u);
});

test('手動4判定の詳細を保持し、表とケース列の順序や文言を変更してもIDで対応する', () => {
  const manual = parseManualResults(headers + [
    '| EX-02-4 | Z | 担当D | 2026-12-08 | コメントD |',
    '| EX-02-1 | A | 担当A | 2026-12-05 | 値\\|A |',
    '| EX-02-3 | E | 担当C | 2026-12-07 | コメントC |',
    '| EX-02-2 | D | 担当B | 2026-12-06 | コメントB |',
  ].join('\n'));
  const modified = human.replace('1 | 2 | 3 | 4', '4 | 2 | 1 | 3').replace('台帳', '貸出台帳') + '\n' + actualLike;
  const automatic = [record(1, 'passed')];
  const before = combineResults(tables(), automatic, manual);
  const after = combineResults(parseDecisionTables(modified, 'renamed.md'), automatic, manual);
  const cases = data => Object.fromEntries(data.flatMap(table => table.cases).map(({ id, result }) => [id, result]));
  assert.deepEqual(cases(after), cases(before));
  assert.deepEqual(after[0].cases.map(({ id, result }) => [id, result.decision, result.performer, result.date, result.comment]), [
    ['EX-02-4', 'Z', '担当D', '2026-12-08', 'コメントD'],
    ['EX-02-2', 'D', '担当B', '2026-12-06', 'コメントB'],
    ['EX-02-1', 'A', '担当A', '2026-12-05', '値|A'],
    ['EX-02-3', 'E', '担当C', '2026-12-07', 'コメントC'],
  ]);
  assert.equal(after[0].title, '貸出台帳');
});

test('手のケースと自動ケースは同じ表に混在でき、判定未入力の手動用行を許容する', () => {
  const mixed = parseDecisionTables(actualLike + '| ケース情報 | 種別 |  | 統合 | 手のケース |  |  |  |\n', 'mix.md');
  const manual = parseManualResults(headers + '| EX-01-2 |  |  |  |  |\n');
  const cases = combineResults(mixed, [record(1, 'passed')], manual)[0].cases;
  assert.deepEqual(cases.map(({ manual }) => manual), [false, true, false, false, false]);
  assert.equal(cases[1].result.state, 'manual-unrun');
  assert.match(coverageMarkdown([{ cases }]), /未実施の手のケース\n\n- EX-01-2/u);
});

test('誤ったID、種別、日付、JSONと重複する表・列を拒否する', () => {
  assert.throws(() => combineResults(tables(), [record(6, 'passed')], new Map()), /EX-01-6/u);
  assert.throws(() => combineResults(tables(), [{ ...record(1, 'passed'), id: 'EX-02-1' }], new Map()), /EX-02-1/u);
  assert.throws(() => combineResults(tables(), [], new Map([['EX-01-1', {}]])), /EX-01-1/u);
  assert.throws(() => combineResults(tables(), [{ ...record(1, 'passed'), status: 'success' }], new Map()), /6項目/u);
  assert.throws(() => parseManualResults(headers + '| EX-02-1 | A | 担当A | 2026-02-30 |  |'), /実施日/u);
  assert.throws(() => combineResults([...tables(), ...tables()], [], new Map()), /表IDが重複/u);
  assert.throws(() => parseDecisionTables(actualLike.replace('1 | 2 |', '1 | 1 |'), 'duplicate.md'), /ケース番号/u);
});

test('Markdownの外側の区切りがない行でも手動の不合格と原本の期待結果を保持する', () => {
  const manual = parseManualResults([
    'ID | 判定(A/D/E/Z) | 担当者 | 実施日 | コメント',
    '--- | --- | --- | --- | ---',
    '| EX-02-1 | D | 田中 | 2026-12-19 | 改行が消えた',
    'EX-02-2 | A | 佐藤 | 2026-12-19 | 値\\|A',
  ].join('\n'));
  const original = [
    '## DT-EX-02 台帳',
    '- 種別：手のケース',
    '',
    '区分 | 項目 | 値 | 1 | 2',
    '--- | --- | --- | --- | ---',
    '| 必須条件 | 準備 | 貸出済み | ○ | ○',
    '期待される結果 | 台帳 | 延長日を表示 | ○ | ○',
    '',
    '値の説明に | を含めてよい。',
  ].join('\n');
  const tables = parseDecisionTables(original, '台帳.md');
  assert.deepEqual(tables[0].fields.map(({ item }) => item), ['準備', '台帳']);
  assert.deepEqual(tables[0].fields[1].values, [{ value: '延長日を表示', marks: ['○', '○'] }]);
  assert.deepEqual(tables[0].notes, ['値の説明に | を含めてよい。']);
  const cases = combineResults(tables, [], manual)[0].cases;
  assert.deepEqual(cases.map(({ result }) => [result.decision, result.performer, result.date, result.comment]), [
    ['D', '田中', '2026-12-19', '改行が消えた'],
    ['A', '佐藤', '2026-12-19', '値|A'],
  ]);
});

test('判定行や期待結果の列が不足すると、行の内容と場所を示して停止する', () => {
  assert.throws(() => parseManualResults(headers + '\nEX-02-1 D 田中 2026-12-19'),
    /結果\.md.*列数.*4行目.*EX-02-1/u);
  assert.throws(() => parseDecisionTables(human + '期待される結果 | 台帳 | 返却日 | ○\n', '欠落.md'),
    /DT-EX-02.*列数.*期待される結果/u);
  assert.throws(() => parseManualResults(headers.replace('| --- | --- | --- | --- | --- |', '| --- | --- |')),
    /結果\.md.*区切り行/u);
});
