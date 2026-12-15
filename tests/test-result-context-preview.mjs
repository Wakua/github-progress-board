import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProgressServer } from '../server.mjs';
import { TestStore } from '../server/test-store.mjs';
import { caseValues } from '../dist/testing/case-editor.mjs';
import { numberedEvidence } from '../dist/testing/coverage-model.mjs';
import { proposal, recordFixture, save } from './support/test-plan-fixture.mjs';

const windows = { id: 'windows', os: 'Windows', version: '11', model: 'なし（共通）' };
const mac = { id: 'mac', os: 'macOS', version: '15', model: 'なし（共通）' };

function saveCase(store, values, existing) {
  return store.save({
    values: caseValues({ ...existing, id: existing?.id ?? store.newCase().id, ...values }),
    revision: existing?.revision ?? null,
    requestId: randomUUID(),
  });
}

function addPlan(store, item, name, version, conditions = [windows]) {
  const draft = save(store, { ...proposal(store, [item], conditions), name, version });
  return save(store, { ...draft, state: 'In Progress' });
}

function recordInput(plan, subject) {
  return { planId: plan.id, caseId: subject.id, envId: windows.id, performer: '架空のQA担当',
    caseRevision: subject.revision, revision: plan.revision, requestId: randomUUID() };
}

function requirement(id, title, condition, testCase, number) {
  const { step, expected } = numberedEvidence(testCase).find(entry => entry.number === number);
  return {
    id, title, outcome: expected,
    source: 'テスト管理の仕様「一括取込」、#235 TC-19/20、#237の試行。架空の点検データ。',
    reviewedBy: '架空の設計担当', openQuestions: '',
    factors: [{ id: 'condition', name: '取消前の条件', levels: [{ id: 'example', name: condition, pending: false }] }],
    constraints: [], policies: [{ id: 'scenario', name: '必須のシナリオ', method: 'scenario',
      values: { condition: 'example' }, reason: '取り消しの影響を確かめる。', observation: expected,
      risk: '', factors: [], samples: [] }],
    mappings: [{ key: 'scenario|condition=example', decision: 'mapped', links: [
      { caseId: testCase.id, step, expected, reviewedRevision: testCase.revision },
    ] }],
  };
}

function seed(store) {
  const original = saveCase(store, {
    title: '午後の取込だけを取り消す',
    purpose: '別の取込と利用中のケースを保護する。',
    preconditions: '午前の取込はA・B、午後の取込はC・D。Cを別の下書き計画に追加する。',
    steps: '1. 午後の取込を取り消し、午前のケース一覧を開く。\n2. Cを利用する別の下書き計画を開く。',
    expected: '1. AとBは取り消されない。\n2. 下書き計画にCが残る。',
    status: 'Active', type: 'Manual', notes: '架空データ。#235 TC-19、#237の保護条件を使用。',
  });
  let earlier = addPlan(store, original, '12月10日の取消確認', '0.6.0', [windows, mac]);
  earlier = store.recordFailure({
    ...recordInput(earlier, original), actual: '架空の結果。午前のケースBを一覧で確認できなかった。',
  });
  let legacy = addPlan(store, original, '引継ぎデータの取消確認', '0.5.0');
  legacy = recordFixture(store, legacy, ['Failed']);
  let current = saveCase(store, {
    expected: '1. 午前のA・Bが同じケースIDで残る。\n2. 下書き計画にCが同じケースIDで残る。',
  }, original);
  let latest = addPlan(store, current, '12月15日の取消確認', '0.6.1');
  latest = store.recordPass(recordInput(latest, current));
  current = saveCase(store, { category: '一括取込' }, current); // 分類だけ変更しても本文は同じ。
  const separate = saveCase(store, {
    title: '0件になった同じ計画で作業を続ける', status: 'Active', type: 'Manual',
    steps: '1. 0件の計画に別ケースを追加し、実施を開始する。', expected: '1. 同じ計画が実施中になる。',
  });
  const unlinked = saveCase(store, {
    title: '他の要求に対応づけていない架空のケース', status: 'Active', type: 'Manual',
    steps: '1. 架空の画面を開く。', expected: '1. 画面が表示される。',
  });
  let none = addPlan(store, unlinked, '別件の確認', '0.6.1');
  none = store.recordPass(recordInput(none, unlinked));
  store.saveCoverage({ revision: 0, requirements: [
    requirement('R-01', '対象の取込だけを取り消す', '午前と午後に別々に登録', current, 1),
    requirement('R-02', '0件になった同じ計画で作業を続ける', '計画内のケースが0件', separate, 1),
    requirement('R-03', '他の下書き計画での利用を残す', '実施条件がない別計画にCを追加', current, 2),
  ] });
  return { current, earlier, legacy, latest, none };
}

export async function startResultContextFixture({ port = 0, root } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'gpb250-result-'));
  const testDataDir = join(directory, 'testing');
  let server;
  try {
    const store = new TestStore(testDataDir);
    let initial;
    try { initial = seed(store); }
    finally { store.close(); }
    server = createProgressServer({ root, repositories: [], githubRepository: null,
      testDataDir, dataDir: join(directory, 'bugs') });
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
    return { url: 'http://127.0.0.1:' + server.address().port, ...initial, close };
  } catch (error) {
    await close();
    throw error;
  }

  async function close() {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await server?.bugClosed;
    if (dirname(resolve(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith('gpb250-result-')) {
      throw new Error('Unexpected fixture directory');
    }
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const fixture = await startResultContextFixture({ port: Number(process.argv[2] || 0) });
  console.log(fixture.url + '/testing/plans.html');
  console.log('一括取込の取り消しを題材にした架空の計画と試験結果。Ctrl+Cで終了します。');
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void fixture.close());
}
