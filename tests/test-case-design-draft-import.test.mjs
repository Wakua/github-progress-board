import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { prepareImportRows, readTable, suggestMapping } from '../dist/testing/case-import-model.mjs';

const script = fileURLToPath(new URL('../.agents/skills/test-case-design/scripts/draft-import.mjs', import.meta.url));
const run = file => spawnSync(process.execPath, [script, file], { encoding: 'utf8' });
const step = (action, expected) => ({ action, expected });

function runInput(t, input) {
  const folder = mkdtempSync(join(tmpdir(), 'gpb-draft-import-'));
  const file = join(folder, 'cases.json');
  t.after(() => {
    rmSync(file);
    rmdirSync(folder);
  });
  writeFileSync(file, JSON.stringify(input));
  return run(file);
}

function readDrafts(result) {
  assert.equal(result.status, 0, result.stderr);
  const table = readTable(result.stdout);
  const mapping = suggestMapping(table.headers, 'Excel');
  assert.equal(mapping.length, 12);
  assert.ok(mapping.every(Boolean));
  return prepareImportRows(table, mapping);
}

test('ケースをDraftとして変換し、共通準備・借用手順・番号と引用符を取込後も保持する', t => {
  const result = runInput(t, {
    commonPreparation: { shared: '隔離データだけを使用する。' },
    cases: [{
      id: 'C1', level: 'システム', title: '名前 "A" を確認', purpose: '作業を再開する',
      commonPreparation: ['shared'], preconditions: '自分の入力を控える',
      borrowedSteps: [{ from: 'P1', steps: [1], changes: '件数を1件にする', ready: '1件表示' }],
      steps: [step('「開く」を押す', '一覧'), step('タブ記号\tを入力', '—')],
      cleanup: '一覧を閉じる', category: '確認', priority: 'High', reference: '#123', notes: '残件'
    }],
    referenceCases: [{ id: 'P1', preconditions: '参照元の事前条件', steps: [step('準備の操作', '準備後の観察')] }]
  });
  const [value, extra] = readDrafts(result);
  assert.equal(extra, undefined);
  assert.equal(value.status, 'Draft');
  assert.equal(value.type, 'Manual');
  assert.equal(value.title, '名前 "A" を確認');
  assert.equal(value.steps, '1. 「開く」を押す\n2. タブ記号\tを入力');
  assert.equal(value.expected, '1. 一覧\n2. —');
  assert.equal(value.notes, '生成ID　C1\n区分　システム\n残件');
  assert.match(value.preconditions, /隔離データ[\s\S]*自分の入力[\s\S]*参照元の事前条件[\s\S]*件数を1件[\s\S]*準備の操作[\s\S]*準備後の観察[\s\S]*1件表示/);
  assert.equal(value.cleanup, '一覧を閉じる');
  assert.equal(value.reference, '#123');
});

test('一括取込の取り消し4要求の引き継ぎ表を既存のExcel貼り付けモデルで読める', () => {
  const rows = readDrafts(run(fileURLToPath(new URL('../docs/verification/237/cases.json', import.meta.url))));
  assert.deepEqual(rows.map(row => [row.type, row.status]), Array(6).fill(['Manual', 'Draft']));
  assert.deepEqual(rows.map(row => row.notes.split('\n')[0]), [
    '生成ID　TC-19', '生成ID　TC-20', '生成ID　TC-21',
    '生成ID　S-D01-A', '生成ID　S-D01-B', '生成ID　S-D01-C'
  ]);
  const [first, , , completed, archived, deleted] = rows;
  assert.match(first.preconditions, /AはPにだけ所属し、全実施条件で結果未記録。BはPで結果を記録する。CはPに加えて/);
  assert.match(first.steps, /取り消す/);
  assert.match(first.expected, /隠す1・外す1・残す2[\s\S]+Aだけが一覧から隠れPから外れる/);
  for (const scenario of [completed, archived, deleted]) {
    assert.match(scenario.preconditions, /借用元　TC-21[\s\S]+取り消す[\s\S]+取消済み/);
    assert.equal(scenario.preconditions.match(/QA用の別SQLiteを使う/g).length, 1);
    assert.match(scenario.expected, /自動追加されない[\s\S]+元計画Pが候補に出ず[\s\S]+未実施/);
  }
  assert.match(completed.preconditions, /対照ケースB[\s\S]+「計画を完了」/);
  assert.match(archived.preconditions, /対照ケースB[\s\S]+「計画を完了」[\s\S]+「保管する」/);
  assert.match(deleted.preconditions, /結果記録のない0件の下書き[\s\S]+「この下書きを削除」/);
});

test('未展開の共通準備、借用元、手順番号をエラーにし、部分的な表を返さない', async t => {
  const original = { id: 'C1', level: '統合', title: '確認', steps: [step('開く', '表示')] };
  const referenceCases = [{ id: 'P1', steps: [step('準備', '完了')] }];
  const borrow = { from: 'P1', steps: [1], changes: '', ready: '準備を確認' };
  for (const [patch, message] of [
    [{ commonPreparation: ['missing'] }, /共通準備が見つかりません/],
    [{ borrowedSteps: [{ ...borrow, from: 'missing' }] }, /借用元が見つかりません/],
    [{ borrowedSteps: [{ ...borrow, steps: [2] }] }, /手順番号が範囲外/],
    [{ borrowedSteps: [{ ...borrow, from: 'C1' }] }, /借用元が循環/],
    [{ steps: [step('開く', '')] }, /操作と期待結果/]
  ]) {
    await t.test(message.source, context => {
      const result = runInput(context, { cases: [{ ...original, ...patch }], referenceCases });
      assert.equal(result.status, 1);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, message);
    });
  }
});
