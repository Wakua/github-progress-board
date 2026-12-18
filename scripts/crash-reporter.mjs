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
  if (crashed.length) yield `\nNodeが強制終了した（終了コード0xC0000409）：${crashed.join('、')}\n`
    + `Windows版Node ${versions.node}の既知の不具合で、試験の合否ではない。\n`
    + 'このファイルは最後まで実行されていないので、再実行する。Node 24.16.0以降への更新で直る。\n';
};

export default crashReporter(process);
