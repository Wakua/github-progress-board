import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../.agents/skills/test-case-design/scripts/combinations.mjs', import.meta.url));
const factors = { A: ['0', '1'], B: ['0', '1'], C: ['0', '1'] };
const caseRows = (...values) => ({ rows: values.map(([A, B, C], index) => ({
  id: 'C' + (index + 1), values: { A, B, C }
})) });
const diagonal = caseRows(['0', '0', '0'], ['1', '1', '1']);

function verifier(t) {
  const directory = mkdtempSync(join(tmpdir(), 'test-case-design-combinations-'));
  const modelFile = join(directory, 'model.json');
  const rowsFile = join(directory, 'rows.json');
  t.after(() => {
    rmSync(modelFile, { force: true });
    rmSync(rowsFile, { force: true });
    rmdirSync(directory);
  });
  return (model, rows = diagonal) => {
    writeFileSync(modelFile, JSON.stringify({ factors, ...model }));
    writeFileSync(rowsFile, JSON.stringify(rows));
    return spawnSync(process.execPath, [script, modelFile, '--verify', rowsFile], { encoding: 'utf8' });
  };
}

test('配列以外の網羅グループ指定を拒否する', t => {
  const verify = verifier(t);
  for (const groups of ['', 'AB', null, false, 0, {}]) {
    const result = verify({ groups });
    assert.equal(result.status, 1, JSON.stringify(groups));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Expected groups to be an array/);
  }
});

test('配列の要素が正しい網羅グループでなければ拒否する', t => {
  const verify = verifier(t);
  for (const group of [null, {}, { factors: ['A', 'D'], strength: 2 }]) {
    const result = verify({ groups: [group] });
    assert.equal(result.status, 1, JSON.stringify(group));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Invalid coverage group/);
  }
});

test('網羅グループの省略時は全因子のペアを点検する', t => {
  const result = verifier(t)({});
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.byStrength, { 1: { required: 6, covered: 6 }, 2: { required: 12, covered: 6 } });
  assert.equal(report.missing.length, 6);
});

test('空配列を明示したときは各因子の水準だけを点検する', t => {
  const result = verifier(t)({ groups: [] });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.byStrength, { 1: { required: 6, covered: 6 } });
  assert.deepEqual(report.missing, []);
});

test('配列で選んだ因子のペアを不足時は検出し、補った行は受け付ける', t => {
  const verify = verifier(t);
  const model = { groups: [{ factors: ['A', 'B'], strength: 2 }] };
  const missing = verify(model);
  assert.equal(missing.status, 1, missing.stderr);
  assert.deepEqual(JSON.parse(missing.stdout).missing, [{ A: '0', B: '1' }, { A: '1', B: '0' }]);

  const rows = caseRows(['0', '0', '0'], ['0', '1', '1'], ['1', '0', '0'], ['1', '1', '1']);
  const covered = verify(model, rows);
  assert.equal(covered.status, 0, covered.stderr);
  assert.deepEqual(JSON.parse(covered.stdout).byStrength, { 1: { required: 6, covered: 6 }, 2: { required: 4, covered: 4 } });
});
