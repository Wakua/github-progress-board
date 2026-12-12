import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { checkRequirement, resultsFor, validRequirements } from '../dist/testing/coverage-model.mjs';
import { TestStore } from '../server/test-store.mjs';

const testCase = { id: 'TC-1', status: 'Active', steps: '1. 取り消す', expected: '1. 残る' };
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
const caseLink = { caseId: testCase.id, step: testCase.steps, expected: testCase.expected };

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
  assert.equal(check([{ ...testCase, expected: '違う結果' }]).policies[0].rows[0].links[0].state, '期待結果不足');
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
