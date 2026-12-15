import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { checkRequirement, resultsFor, validRequirements } from '../dist/testing/coverage-model.mjs';
import { relatedRequirements, resultBodyState } from '../dist/testing/result-context.mjs';
import { TestStore } from '../server/test-store.mjs';

const testCase = { id: 'TC-1', revision: 1, status: 'Active', steps: '1. 取り消す', expected: '1. 残る' };
const keys = ['batch', 'result', 'reuse'];
function requirement() {
  const levels = ['no', 'yes'].map(id => ({ id, name: id, pending: false }));
  return {
    id: 'req', title: '対象だけを取り消す', source: '仕様1', outcome: 'その他が残る',
    reviewedBy: '担当者', openQuestions: '',
    factors: keys.map(id => ({ id, name: id, levels: structuredClone(levels) })),
    constraints: [{ id: 'forbidden', values: { batch: 'no', result: 'yes', reuse: 'yes' }, reason: '成立しない' }],
    policies: [], mappings: [],
  };
}
function policy(method, factors, other = {}) {
  return { id: method, name: method, method, factors, reason: '失敗の影響を確認する', observation: 'その他が残る',
    risk: '', values: {}, samples: [], ...other };
}
const caseLink = { caseId: testCase.id, step: testCase.steps, expected: testCase.expected, reviewedRevision: testCase.revision };

test('3因子で除いた行の各ペアは、別の有効行があれば点検対象に残る', () => {
  const req = requirement();
  req.policies = [policy('pairwise', keys), policy('threeway', keys),
    policy('sampling', keys, { risk: '他の有効な組は仕様変更時に見直す', samples: [{ batch: 'yes', result: 'yes', reuse: 'yes' }] })];
  assert.equal(validRequirements([req]), true);
  const [pairs, triples, samples] = checkRequirement(req, []).policies;
  assert.equal(pairs.rows.length, 12);
  assert.equal(pairs.invalid.length, 0);
  assert.equal(triples.rows.length, 7);
  assert.deepEqual(triples.invalid, [{ batch: 'no', result: 'yes', reuse: 'yes' }]);
  assert.equal(samples.rows.length, 1);
  assert.equal(samples.invalid.length, 1);
  assert.equal(samples.excluded.length, 6);
});

test('未分析・水準不足・制約と矛盾するサンプルを点検済みにしない', () => {
  const req = requirement();
  req.policies = [policy('sampling', keys,
    { risk: '見直す', samples: [{ batch: 'no', result: 'yes', reuse: 'yes' }] })];
  const impossible = checkRequirement(req, []);
  assert.match(impossible.policies[0].message, /制約/);
  assert.equal(impossible.total, 0);
  req.reviewedBy = '';
  req.factors[0].levels[0].pending = true;
  const pending = checkRequirement(req, [testCase]);
  assert.deepEqual(pending.pending, ['要因未検討', '水準不足 · batch · no']);
  assert.equal(pending.covered, 0);
});

test('実在するActiveケースの本文を照合し、ないケース、Draft、未設定を分ける', () => {
  const req = requirement();
  req.policies = [
    policy('scenario', [], { values: { batch: 'yes' } }),
    policy('scenario', [], { id: 'another', values: { batch: 'no' } }),
  ];
  req.mappings = [{ key: 'scenario|batch=yes', decision: 'mapped', links: [caseLink] }];
  const check = cases => checkRequirement(req, cases);
  assert.equal(check([testCase]).covered, 1);
  assert.equal(check([testCase]).policies[1].rows[0].state, '対応未設定');
  assert.equal(check([]).policies[0].rows[0].links[0].state, '対応ケースが見つからない');
  assert.equal(check([{ ...testCase, status: 'Draft' }]).covered, 0);
  assert.equal(check([{ ...testCase, expected: '違う結果' }]).policies[0].rows[0].links[0].state, '同じ番号の期待結果を要確認');
  req.mappings.push({ key: 'another|batch=no', decision: 'missing', links: [] });
  assert.equal(check([testCase]).policies[1].rows[0].state, 'ケース未作成');
  assert.equal(check([testCase]).covered, 1);
});

test('実施結果は同じケースでも計画・対象版・環境ごとに残る', () => {
  const environment = { id: 'env', os: 'Windows', version: '11' };
  const plans = ['Failed', 'Not Run'].map((status, index) => ({ id: 'TP-' + (index + 1),
    version: String(index + 1), conditions: [environment], results: [{ caseId: testCase.id, envId: 'env', status }] }));
  assert.deepEqual(resultsFor(plans, testCase.id).map(result => [result.status, result.version, result.condition.os]),
    [['Failed', '1', 'Windows'], ['Not Run', '2', 'Windows']]);
  assert.deepEqual(resultsFor(plans, 'TC-2'), []);
});

test('SQLiteに設計を永続化し、再送は重複させず、古い画面で上書きしない', t => {
  const directory = mkdtempSync(join(tmpdir(), 'gpb249-store-'));
  const first = new TestStore(directory);
  const second = new TestStore(directory);
  t.after(() => {
    first.close();
    second.close();
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.ok(basename(directory).startsWith('gpb249-store-'));
    rmSync(directory, { recursive: true, force: true });
  });
  assert.deepEqual(first.loadCoverage(), { revision: 0, requirements: [], cases: [], hiddenImports: {}, plans: [] });
  const request = { revision: 0, requirements: [requirement()] };
  const saved = first.saveCoverage(request);
  assert.equal(saved.revision, 1);
  assert.deepEqual(second.loadCoverage(), saved);
  assert.deepEqual(second.saveCoverage(request), saved);
  assert.throws(() => second.saveCoverage({ ...request, requirements: [] }), { code: 'coverage_conflict' });
  const invalid = requirement();
  invalid.factors[0].levels = [null];
  assert.throws(() => second.saveCoverage({ revision: 1, requirements: [invalid] }), { code: 'invalid_coverage' });
  assert.deepEqual(second.loadCoverage(), saved);
});

test('同番号の全文と確認したケースの版がそろうまで対応ありにしない', () => {
  const current = { ...testCase, steps: '1. 取り消す\n2. 一覧を開く', expected: '1. 残る\n2. 一覧が見える' };
  const model = requirement();
  model.policies = [policy('scenario', [], { values: { batch: 'yes' } })];
  const state = link => {
    model.mappings = [{ key: 'scenario|batch=yes', decision: 'mapped', links: [link] }];
    return checkRequirement(model, [current]).policies[0].rows[0].links[0].state;
  };
  assert.equal(state({ ...caseLink, step: '1', expected: 'る' }), '手順不足');
  assert.equal(state({ ...caseLink, expected: '2. 一覧が見える' }), '同じ番号の期待結果を要確認');
  const { reviewedRevision, ...legacy } = caseLink;
  assert.equal(state(legacy), '要再確認');
  assert.equal(state(caseLink), '対応あり');
  current.revision++;
  current.expected = '1. 残ることはない\n2. 一覧が見える';
  assert.equal(state(caseLink), '要再確認');
  assert.equal(state({ ...caseLink, reviewedRevision: current.revision }), '同じ番号の期待結果を要確認');
  assert.equal(state({ ...caseLink, reviewedRevision: current.revision, expected: '1. 残ることはない' }), '対応あり');
});

test('保留の水準と判断範囲だけを分け、他の不足や対応を表示する', () => {
  const req = requirement();
  req.policies = [policy('pairwise', ['result', 'reuse'])];
  req.mappings = [{ key: 'pairwise|result=no,reuse=no', decision: 'mapped', links: [caseLink] }];
  req.factors[1].levels[1].pending = true;
  const first = checkRequirement(req, [testCase]);
  assert.deepEqual([first.total, first.covered, first.withheld], [2, 1, 2]);
  assert.ok(first.policies[0].rows.some(item => item.state === '対応未設定'));
  req.openQuestions = '仕様の確認中';
  req.questionScope = { result: 'no', reuse: 'yes' };
  const scoped = checkRequirement(req, [testCase]);
  assert.deepEqual([scoped.total, scoped.covered, scoped.withheld], [1, 1, 3]);
  req.questionScope = {};
  const unscoped = checkRequirement(req, [testCase]);
  assert.deepEqual([unscoped.total, unscoped.covered, unscoped.withheld], [2, 1, 2]);
  assert.ok(unscoped.pending.includes('判断保留の影響範囲が未設定'));
  req.factors[0].levels = [];
  assert.equal(checkRequirement(req, [testCase]).total, 2);
});

test('根拠・成功条件・要因の変更と水準の削除で記述を保持し、再確認した対応だけを戻す', t => {
  const directory = mkdtempSync(join(tmpdir(), 'gpb249-review-'));
  const store = new TestStore(directory);
  t.after(() => {
    store.close();
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.ok(basename(directory).startsWith('gpb249-review-'));
    rmSync(directory, { recursive: true, force: true });
  });
  const caseId = store.newCase().id;
  const item = store.save({ revision: null, requestId: 'review-case', values: {
    id: caseId, status: 'Active', title: '取消を確認する', steps: testCase.steps, expected: testCase.expected,
  } });
  const original = requirement();
  original.policies = [policy('pairwise', ['result', 'reuse'])];
  const affected = 'pairwise|result=yes,reuse=no';
  const unaffected = 'pairwise|result=no,reuse=no';
  original.mappings = [affected, unaffected].map(key => ({ key, decision: 'mapped', links: [{ ...caseLink, caseId }] }));
  store.saveCoverage({ revision: 0, requirements: [original] });
  const changeAnalysis = mutate => {
    const snapshot = store.loadCoverage();
    const { mappings, ...analysis } = snapshot.requirements[0];
    mutate(analysis);
    const packet = { revision: snapshot.revision, change: { kind: 'analysis', analysis } };
    const saved = store.saveCoverage(packet);
    assert.deepEqual(store.saveCoverage(packet), saved);
    return store.loadCoverage().requirements[0];
  };
  const confirm = key => {
    const snapshot = store.loadCoverage();
    const mapping = original.mappings.find(item => item.key === key);
    store.saveCoverage({ revision: snapshot.revision, change: {
      kind: 'mapping', requirementId: original.id, mapping,
      confirm: { caseId, revision: item.revision },
    } });
  };
  const marked = req => req.mappings.filter(mapping => mapping.links[0].requiresReview).map(mapping => mapping.key);
  const written = req => req.mappings.map(mapping => mapping.links[0].expected);
  const verifyWords = req => assert.deepEqual(written(req), [testCase.expected, testCase.expected]);
  let view = changeAnalysis(req => { req.source += '。'; });
  assert.deepEqual(marked(view), [affected, unaffected]); verifyWords(view);
  confirm(affected); confirm(unaffected);
  view = changeAnalysis(req => { req.outcome += '。'; });
  assert.deepEqual(marked(view), [affected, unaffected]); verifyWords(view);
  confirm(affected); confirm(unaffected);
  view = changeAnalysis(req => { req.factors[1].name += '（改名）'; });
  assert.deepEqual(marked(view), [affected, unaffected]); verifyWords(view);
  confirm(affected); confirm(unaffected);
  view = changeAnalysis(req => { req.factors[1].levels[1].name += '（改名）'; });
  assert.deepEqual(marked(view), [affected]); verifyWords(view);
  confirm(affected);
  const beforeRace = store.loadCoverage();
  assert.equal(checkRequirement(beforeRace.requirements[0], [item]).covered, 2);
  const { revision, ...values } = item;
  store.save({ revision, requestId:'review-case-concurrent', values: { ...values, expected: '1. 残ることはない' } });
  assert.throws(() => store.saveCoverage({ revision: beforeRace.revision, change: {
    kind: 'mapping', requirementId: original.id, mapping: original.mappings[0],
    confirm: { caseId, revision },
  } }), { code: 'coverage_case_conflict' });
  assert.equal(store.loadCoverage().revision, beforeRace.revision);
  verifyWords(store.loadCoverage().requirements[0]);
  view = changeAnalysis(req => { req.constraints = []; req.factors[1].levels.pop(); });
  assert.deepEqual(marked(view), [affected]); verifyWords(view);
  assert.equal(checkRequirement(view, [item]).staleMappings[0].links[0].expected, testCase.expected);
  view = changeAnalysis(req => { req.policies = []; req.factors.splice(1, 1); });
  assert.deepEqual(marked(view), [affected, unaffected]); verifyWords(view);
});

test('300件以上を保存しても要求名だけ変更でき、古い差分は上書きできない', t => {
  const directory = mkdtempSync(join(tmpdir(), 'gpb249-large-'));
  const store = new TestStore(directory);
  t.after(() => {
    store.close();
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.ok(basename(directory).startsWith('gpb249-large-'));
    rmSync(directory, { recursive: true, force: true });
  });
  const req = requirement();
  req.mappings = Array.from({ length: 305 }, (_, i) => ({ key: 'old|result=' + i, decision: 'mapped', links: [
    { ...caseLink, step: '1. ' + '手順'.repeat(120), expected: '1. ' + '結果'.repeat(120) },
  ] }));
  assert.ok(Buffer.byteLength(JSON.stringify(req)) > 262144);
  store.saveCoverage({ revision: 0, requirements: [req] });
  const { mappings, ...analysis } = req;
  const edit = { revision: 1, change: { kind: 'analysis', analysis: { ...analysis, title: '新しい要求名' } } };
  assert.ok(Buffer.byteLength(JSON.stringify(edit)) < 10000);
  const saved = store.saveCoverage(edit);
  assert.equal(saved.requirements[0].title, '新しい要求名');
  assert.deepEqual(saved.requirements[0].mappings.map(item => item.links[0].expected), mappings.map(item => item.links[0].expected));
  assert.throws(() => store.saveCoverage({ ...edit, change: { ...edit.change, analysis } }), { code: 'coverage_conflict' });
});

test('射影した組が保留水準を含む元の行でしか成立しない場合は点検保留にする', () => {
  const req = requirement();
  req.constraints = [{ id:'blocked', values:{ batch:'no', result:'yes', reuse:'yes' }, reason:'成立しない' }];
  req.factors[0].levels[1].pending = true;
  req.policies = [policy('pairwise', ['result', 'reuse'])];
  const design = checkRequirement(req, []);
  assert.deepEqual([design.total, design.withheld], [3, 1]);
  assert.deepEqual(design.policies[0].withheld[0].values, { result:'yes', reuse:'yes' });
});

test('制約で元の前提が成立しなくなったペアは、別の水準で成立しても対応を要再確認にする', t => {
  const directory = mkdtempSync(join(tmpdir(), 'gpb249-constraint-'));
  const store = new TestStore(directory);
  t.after(() => {
    store.close();
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.ok(basename(directory).startsWith('gpb249-constraint-'));
    rmSync(directory, { recursive: true, force: true });
  });
  const saveCase = (preconditions, requestId) => store.save({ revision: null, requestId, values: {
    id: store.newCase().id, status: 'Active', title: '取消を確認する',
    preconditions, steps: testCase.steps, expected: testCase.expected,
  } });
  const draft = saveCase('batch=no の計画を用意する。', 'constraint-draft');
  const active = saveCase('batch=yes の計画を用意する。', 'constraint-active');
  const req = requirement();
  const affected = 'pairwise|result=yes,reuse=no';
  const unaffected = 'pairwise|result=no,reuse=no';
  const bind = (key, item) => ({ key, decision: 'mapped', links: [{
    caseId: item.id, step: item.steps, expected: item.expected, reviewedRevision: item.revision,
  }] });
  req.policies = [policy('pairwise', ['result', 'reuse'])];
  req.mappings = [bind(affected, draft), bind(unaffected, active)];
  const other = { ...req, id: 'other' };
  const initial = store.saveCoverage({ revision: 0, requirements: [req, other] });
  const row = (snapshot, key) => checkRequirement(snapshot.requirements[0], snapshot.cases)
    .policies[0].rows.find(check => check.key === key);
  assert.equal(row(initial, affected).state, '対応あり');

  const { mappings, ...analysis } = req;
  const added = { id: 'no-draft-record', values: { batch: 'no', result: 'yes', reuse: 'no' },
    reason: 'この計画では結果を記録できない。' };
  const change = { revision: initial.revision, change: {
    kind: 'analysis', analysis: { ...analysis, constraints: [...analysis.constraints, added] },
  } };
  store.saveCoverage(change);
  const saved = store.loadCoverage();
  assert.deepEqual(store.saveCoverage(change), saved);
  assert.equal(row(saved, affected).state, '要再確認');
  assert.equal(row(saved, unaffected).state, '対応あり');
  assert.deepEqual(saved.requirements[1], initial.requirements[1]);
  const evidence = saved.requirements[0].mappings.find(mapping => mapping.key === affected).links[0];
  assert.deepEqual(evidence, { ...mappings[0].links[0], requiresReview: true });
  assert.equal(row(saved, affected).links[0].testCase.preconditions, draft.preconditions);

  store.saveCoverage({ revision: saved.revision, change: {
    kind: 'mapping', requirementId: req.id, mapping: bind(affected, active),
    confirm: { caseId: active.id, revision: active.revision },
  } });
  const confirmed = store.loadCoverage();
  assert.equal(row(confirmed, affected).state, '対応あり');
  assert.equal(row(confirmed, affected).links[0].caseId, active.id);

  const { mappings: storedMappings, ...confirmedAnalysis } = confirmed.requirements[0];
  const removal = store.saveCoverage({ revision: confirmed.revision, change: {
    kind: 'analysis', analysis: { ...confirmedAnalysis, constraints: analysis.constraints },
  } });
  assert.equal(row(removal, affected).state, '要再確認');
  assert.equal(row(removal, unaffected).state, '対応あり');
  assert.deepEqual(removal.requirements[1], initial.requirements[1]);
  assert.equal(removal.requirements[0].mappings[0].links[0].expected, storedMappings[0].links[0].expected);
});

test('現在の関連要求と組はケース単位で求め、対象外と他のケースを含めない', () => {
  const first = requirement();
  first.policies = [
    policy('scenario', [], { values: { batch: 'yes' } }),
    policy('scenario', [], { id: 'unmapped', values: { batch: 'no' } }),
    policy('scenario', [], { id: 'invalid', values: { batch: 'no', result: 'yes', reuse: 'yes' } }),
  ];
  first.mappings = [
    { key: 'scenario|batch=yes', decision: 'mapped', links: [caseLink] },
    { key: 'removed|batch=no', decision: 'mapped', links: [caseLink] },
    { key: 'invalid|batch=no,result=yes,reuse=yes', decision: 'mapped', links: [caseLink] },
  ];
  const second = { ...structuredClone(first), id: 'pending', title: '仕様確認待ち' };
  second.factors[0].levels[1].pending = true;
  const third = { ...structuredClone(first), id: 'recheck' };
  third.mappings[0].links[0].requiresReview = true;
  const fourth = { ...structuredClone(first), id: 'other-case' };
  fourth.mappings[0].links[0].caseId = 'TC-20';
  fourth.mappings.pop();
  const snapshot = { requirements: [first, second, third, fourth], cases: [testCase] };
  const actual = relatedRequirements(snapshot, testCase.id);
  assert.deepEqual(actual.map(item => [item.requirementId, item.state]),
    [['req', '対応あり'], ['pending', '設計保留'], ['recheck', '要再確認']]);
  for (const item of actual) {
    const url = new URL(item.href, 'http://localhost');
    assert.equal(url.searchParams.get('requirement'), item.requirementId);
    assert.equal(url.searchParams.get('combination'), 'scenario|batch=yes');
    assert.equal(url.hash, '#cases');
    assert.equal(item.combination, 'batch＝yes');
  }
  assert.deepEqual(relatedRequirements(snapshot, 'TC-404'), []);
});

test('同一IDの結果でも計画の確定本文と、分類変更・旧本文・コピーなし・未実施を区別する', () => {
  const body = { title: '取消', purpose: '保持', preconditions: '準備', steps: '1. 取り消す',
    expected: '1. 残る', cleanup: '片付ける' };
  const live = { ...body, id: 'TC-1', category: '改名後', priority: 'High', status: 'Active', revision: 12 };
  const plan = (id, snapshot, statuses) => ({
    id, caseSnapshots: snapshot && { 'TC-1': snapshot }, conditions: [],
    results: statuses.map(status => ({ caseId: 'TC-1', status })),
  });
  const results = resultsFor([
    plan('TP-1', body, ['Passed']),
    plan('TP-2', { ...body, preconditions: '別の準備' }, ['Failed', 'Not Run']),
    plan('TP-3', undefined, ['Failed', 'Not Run']),
    plan('TP-4', undefined, ['Not Run']),
    plan('TP-5', { title: '本文の一部しかない' }, ['Passed']),
  ], live.id);
  assert.deepEqual(results.map(result => resultBodyState(result, live)),
    ['current', 'previous', 'previous', 'unknown', 'unknown', 'current', 'unknown']);
  for (const field of Object.keys(body)) {
    assert.equal(resultBodyState({ caseSnapshot: body, caseHasRecord: true }, { ...live, [field]: '変更' }), 'previous');
  }
});

test('要求と水準が同じ複数の組は方針と対応手順で見分けられる', () => {
  const req = requirement();
  const live = { ...testCase, steps: '1. 一覧を開く\n2. 下書きを開く', expected: '1. Aが残る\n2. Bが残る' };
  function add(id, name, number) {
    req.policies.push(policy('scenario', [], { id, name, values: { batch: 'yes' } }));
    req.mappings.push({ key: id + '|batch=yes', decision: 'mapped', links: [{ ...caseLink,
      step: live.steps.split('\n')[number - 1], expected: live.expected.split('\n')[number - 1],
    }] });
  }
  add('first', '一覧の保持', 1);
  add('second', '別計画の利用', 2);
  const snapshot = { requirements: [req], cases: [live] };
  const results = relatedRequirements(snapshot, live.id);
  assert.deepEqual(results.map(({ policyLabel }) => policyLabel), ['方針 一覧の保持 · 手順 1', '方針 別計画の利用 · 手順 2']);
  assert.deepEqual(results.map(({ href }) => new URL(href, 'http://localhost').searchParams.get('combination')),
    ['first|batch=yes', 'second|batch=yes']);
  add('third', '別計画の利用', 2);
  const repeated = relatedRequirements(snapshot, live.id);
  assert.equal(new Set(repeated.map(({ policyLabel }) => policyLabel)).size, 3);
  req.mappings.at(-1).links[0].expected = '旧本文の期待結果';
  const recheck = relatedRequirements(snapshot, live.id).at(-1);
  assert.equal(recheck.policyLabel, '方針 別計画の利用');
  assert.equal(recheck.state, '同じ番号の期待結果を要確認');
});
