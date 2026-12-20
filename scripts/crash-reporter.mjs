// `npm test` の追加レポーター。
// Windows版のNode 24.16.0より前は、TCP接続中にプロセスが終了コード0xC0000409で落ちることがある（libuvの不具合、nodejs/node#62561で修正）。
// 試験ファイルが落ちると表示は 'test failed' だけになるため、試験の失敗と区別できる説明を足す。
const failFast = 0xC0000409;

export const crashReporter = ({ platform, versions }) => async function* (source) {
  const [major, minor] = versions.node.split('.').map(Number);
  const affected = platform === 'win32' && major === 24 && minor < 16;
  const crashed = [];
  for await (const { type, data } of source) {
    if (affected && type === 'test:fail' && data.details.error.exitCode === failFast) crashed.push(data.name);
  }
  if (crashed.length) yield `\n試験ファイルが終了した（終了コード0xC0000409）：${crashed.join('、')}\n`
    + `Windows版Node ${versions.node}の既知の不具合（TCP接続中の強制終了）の可能性がある。\n`
    + '終了コードだけでは原因を特定できない。該当ファイルを再実行する。\n'
    + 'この不具合の修正はNode 24.16.0以降に含まれる。\n';
};

export default crashReporter(process);
