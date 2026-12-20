import test from 'node:test';
import assert from 'node:assert/strict';
import { crashReporter } from '../scripts/crash-reporter.mjs';

const windows = version => ({ platform: 'win32', versions: { node: version } });
const failed = (name, exitCode) => ({ type: 'test:fail', data: { name, details: { error: { exitCode } } } });
async function report(environment, events) {
  let text = '';
  for await (const part of crashReporter(environment)((async function* () { yield* events; })())) text += part;
  return text;
}

test('終了コード0xC0000409のファイルだけに、原因を断定せず再実行を案内する', async () => {
  const text = await report(windows('24.15.0'), [
    { type: 'test:pass', data: { name: '成功した試験', details: {} } },
    failed('アサーションの失敗', undefined),
    failed('tests/other-exit.test.mjs', 1),
    failed('tests/crashed.test.mjs', 3221226505),
  ]);
  assert.match(text, /^\n試験ファイルが終了した（終了コード0xC0000409）：tests\/crashed\.test\.mjs\n/);
  assert.match(text, /Windows版Node 24\.15\.0.*既知の不具合.*TCP接続中.*可能性/);
  assert.match(text, /終了コードだけでは原因を特定できない.*再実行/);
  assert.match(text, /Node 24\.16\.0以降/);
  assert.doesNotMatch(text, /アサーションの失敗|other-exit|更新で直る/);
});

test('不具合がないNodeやOSでは、既知の不具合と説明しない', async () => {
  const events = [failed('tests/crashed.test.mjs', 3221226505)];
  for (const environment of [windows('24.16.0'), windows('26.0.0'), { platform: 'linux', versions: { node: '24.15.0' } }]) {
    assert.equal(await report(environment, events), '');
  }
});
