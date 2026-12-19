import test from 'node:test';
import assert from 'node:assert/strict';

test('[CI-99-1][CI-99-2] two columns share one test', () => {});
test('[CI-99-1] another test of the same column', () => {});
test('[CI-99-3] skipped is not a pass', { skip: 'fixture' }, () => {});
test('[CI-99-4] todo is not a pass', { todo: 'fixture' }, () => {});
test('untagged [CI-99-7] text is ignored', () => {});
test('[CI-99-5] failure is reported', () => {
  assert.fail('fixture failure');
});
