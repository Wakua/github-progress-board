import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createProgressServer } from '../server.mjs';
import { TestStore } from '../server/test-store.mjs';
import { caseValues } from '../dist/testing/case-editor.mjs';
import { proposal, recordFixture, save } from './support/test-plan-fixture.mjs';

const source = '製品仕様 docs/test-management.md の一括取込と、設計試行 #235 の TC-19・I-D01水準B';
const mixed = {
  title: '取り消す取込と別の回に登録したケースを区別する',
  steps: '1. 午後に登録した取込を取り消し、午前の取込ケースを一覧で確認する。',
  expected: '1. 午前の取込で登録したケースが同じIDで残る。',
  reference: '試行 #235 TC-19 手順3から別取込の観察を抽出', status: 'Active',
};
const resultOnly = {
  title: '取消を確認した後に結果記録だけが増える',
  steps: '1. 取消の件数を確認した後、同じ計画で未実施のケースに結果を記録し、先に開いた確認から取消を確定する。',
  expected: '1. 古い件数では確定せず再確認を求められ、結果を記録したケースが残る。',
  reference: '試行 #235 TC-INT-006 と補足 I-D01 水準B', status: 'Active',
};
const kept = {
  title: '取り消した後も別の下書き計画の利用を保持する',
  steps: '1. 取込を取り消し、実施条件のない別の下書き計画を開く。',
  expected: '1. 下書き計画に同じケースIDの関連が残る。',
  reference: '試行 #235 TC-19 手順3から下書き計画の観察を抽出', status: 'Active',
};

function seed(store, withLargeDesign, withSingleImport) {
  const batch = cases => store.actOnCaseImport({ action: 'import', source: 'Excel', planId: null, cases, requestId: randomUUID() });
  if (withSingleImport) {
    for (const testCase of [mixed, kept]) {
      store.save({ values: { ...caseValues(), id: store.newCase().id, ...testCase }, revision: null, requestId: randomUUID() });
    }
  } else batch([mixed, kept]);
  batch([resultOnly]); // この取込で作るケースは1件。取消・復元で1件だけを変えられる。
  const cases = store.load().cases;
  const [morning, draftPlan, change] = cases;
  const plan = { ...proposal(store, [morning, draftPlan]), name: '一括取込の確認（架空の試験記録）' };
  const recorded = recordFixture(store, save(store, plan), ['Failed', 'Passed']);
  const notRun = save(store, { ...proposal(store, [draftPlan]), name: '別環境での再確認（架空）', version: '1.4.1' });
  const factors = [
    { id: 'batch', name: '取消の対象', levels: [{ id: 'mixed', name: '午前と午後に別々に登録', pending: false }] },
    { id: 'during', name: '取消を確認してからの変化', levels: [
      { id: 'none', name: '変化なし', pending: false },
      { id: 'result', name: '結果記録だけ増える', pending: false },
    ] },
    { id: 'outside', name: '実施条件のない別計画での利用', levels: [
      { id: 'yes', name: '利用あり', pending: false },
      { id: 'no', name: '利用なし', pending: false },
    ] },
  ];
  const policy = (id, name, values, observation) => ({ id, name, method: 'scenario', values, observation,
    reason: '取消対象以外の利用や記録を守るため、条件を変えたときの動作を確認する。', risk: '', factors: [], samples: [] });
  const policies = [
    policy('morning', '午前の登録を残す', { batch: 'mixed', during: 'none' }, mixed.expected),
    policy('result', '確認中に新しく記録した結果を守る', { during: 'result', outside: 'no' }, resultOnly.expected),
    policy('draft-plan', '別の下書き計画の利用を残す', { during: 'none', outside: 'yes' }, kept.expected),
  ];
  const bind = (key, testCase) => ({ key, decision: 'mapped',
    links: [{ caseId: testCase.id, step: testCase.steps, expected: testCase.expected, reviewedRevision: testCase.revision }] });
  const requirements = [
    { id: 'R-01', title: '午後の一括取込だけを取り消し、他のケースや結果を残す', source,
      outcome: '午後の登録を取り消しても、午前の登録、他計画の利用と記録済み結果は残る。',
      reviewedBy: '試験用の確認者', openQuestions: '', factors, constraints: [], policies,
      mappings: [bind('morning|batch=mixed,during=none', morning), bind('result|during=result,outside=no', change),
        bind('draft-plan|during=none,outside=yes', draftPlan)] },
    { id: 'R-02', title: '計画が空になっても作業を続ける', source,
      outcome: '計画を開き直し、ケースを追加して実施を始められる。',
      reviewedBy: '', openQuestions: '', factors: [], constraints: [], policies: [], mappings: [] },
    { id: 'R-03', title: '同じケースを復元して指定計画に追加する', source,
      outcome: 'IDを保って復元し、選んだ計画に追加したとき未実施と分かる。',
      reviewedBy: '試験用の確認者', openQuestions: '', constraints: [], policies: [], mappings: [],
      factors: [{ id: 'restored', name: '復元前の手順・期待結果', levels: [
        { id: 'filled', name: '入力済み', pending: false },
        { id: 'blank', name: '両方とも空欄', pending: true },
      ] }] },
  ];
  if (withLargeDesign) {
    const long = { title: '長文保存の試験ケース', steps: '1. ' + '手順'.repeat(120),
      expected: '1. ' + '結果'.repeat(120), status: 'Active' };
    batch([long]);
    const longCase = store.load().cases.at(-1);
    const levels = (count, prefix) => Array.from({ length: count }, (_, index) => ({
      id: 'v' + index, name: prefix + (index + 1), pending: false,
    }));
    const left = levels(15, '試験値A'), right = levels(20, '試験値B');
    const large = {
      id: 'R-LARGE', title: '長文の対応300件を保存', source: '負荷試験用の架空仕様', outcome: '対応を保持できる。',
      reviewedBy: '試験用確認者', openQuestions: '', constraints: [],
      factors: [{ id: 'a', name: '要因A', levels: left }, { id: 'b', name: '要因B', levels: right }],
      policies: [{ id: 'long', name: '2因子の負荷試験', method: 'pairwise', reason: '保存試験',
        observation: '長文が保存される。', risk: '', factors: ['a', 'b'], values: {}, samples: [] }],
      mappings: left.flatMap(a => right.map(b => bind('long|a=' + a.id + ',b=' + b.id, longCase))),
    };
    requirements.push(large);
  }
  store.saveCoverage({ revision: 0, requirements });
  return { cases, plans: [recorded, notRun] };
}

export async function startCoverageFixture({ port = 0, withLargeDesign = false, withSingleImport = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'gpb249-'));
  const testDataDir = join(directory, 'testing');
  const store = new TestStore(testDataDir);
  let server;
  try {
    const initial = seed(store, withLargeDesign, withSingleImport);
    server = createProgressServer({ repositories: [], githubRepository: null,
      testDataDir, dataDir: join(directory, 'bugs') });
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
    return { url: 'http://127.0.0.1:' + server.address().port, ...initial, close };
  } catch (error) { await close(); throw error; }
  async function close() {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await server?.bugClosed;
    store.close();
    if (dirname(resolve(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith('gpb249-')) {
      throw new Error('Unexpected fixture directory');
    }
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const fixture = await startCoverageFixture({ port: Number(process.argv[2] || 0) });
  console.log(fixture.url + '/testing/');
  console.log('架空のケース3件と独立した一時DB。終了すると削除されます。');
  process.once('SIGINT', () => void fixture.close());
  process.once('SIGTERM', () => void fixture.close());
}
