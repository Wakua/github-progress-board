import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const fixture = 'tests/fixtures/dt-test-reporter-fixture.mjs';
const reporter = './scripts/dt-test-reporter.mjs';

function gitHead() {
  const { status, stdout } = spawnSync('git', ['rev-parse', '--verify', 'HEAD^{commit}'], { cwd: root, encoding: 'utf8' });
  return status === 0 ? stdout.trim() : null;
}

function runReporter(...options) {
  const env = { ...process.env, DT_TEST_COMMIT: 'd'.repeat(40) };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, ['--test', '--test-reporter=' + reporter, ...options, fixture], {
    cwd: root, encoding: 'utf8', env,
  });
}

test('決定表のレポーターが6項目を出し、同じIDの別試験と一試験の複数IDを保持する', () => {
  const run = runReporter('--test-name-pattern=columns share|another test');
  assert.equal(run.status, 0, run.stderr);
  const rows = JSON.parse(run.stdout).filter(row => row.status === 'passed');
  assert.deepEqual(rows.map(row => row.id).sort(), ['CI-99-1', 'CI-99-1', 'CI-99-2']);
  assert.notEqual(rows[0].testName, rows.at(-1).testName);
  const commit = gitHead() ?? 'd'.repeat(40);
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(), ['commit', 'file', 'finishedAt', 'id', 'status', 'testName']);
    assert.equal(row.file, fixture);
    assert.equal(row.commit, commit);
    assert.equal(new Date(row.finishedAt).toISOString(), row.finishedAt);
  }
});

test('決定表の失敗とスキップを区別し、node:testの非ゼロ終了と結果JSONを保つ', () => {
  const run = runReporter();
  assert.equal(run.status, 1, run.stderr);
  const rows = JSON.parse(run.stdout);
  const statuses = rows => rows.map(row => [row.id, row.status]);
  assert.deepEqual(statuses(rows), [
    ['CI-99-1', 'passed'], ['CI-99-2', 'passed'], ['CI-99-1', 'passed'],
    ['CI-99-3', 'skipped'], ['CI-99-4', 'skipped'], ['CI-99-5', 'failed'],
  ]);
});
