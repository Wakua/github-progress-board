import { execFileSync } from 'node:child_process';
import { relative, sep } from 'node:path';

const casePrefix = /^(?:\[CI-\d{2}-[1-9]\d*\])+/;
const caseId = /CI-\d{2}-[1-9]\d*/g;
const commitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function testedCommit() {
  let commit;
  try {
    commit = execFileSync('git', ['rev-parse', '--verify', 'HEAD^{commit}'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    // A source archive can supply its verified commit explicitly.
    commit = process.env.DT_TEST_COMMIT;
  }
  if (!commitId.test(commit ?? '')) throw new Error('決定表の試験対象を識別できません。GitのHEADまたはDT_TEST_COMMITを指定してください。');
  return commit;
}

export default async function* decisionTableReporter(events) {
  const commit = testedCommit();
  const results = [];
  for await (const { type, data } of events) {
    if ((type !== 'test:pass' && type !== 'test:fail') || !data.file || data.details?.type === 'suite') continue;
    const prefix = data.name.match(casePrefix)?.[0];
    if (!prefix) continue;
    const skipped = Boolean(data.skip || data.todo);
    const status = skipped ? 'skipped' : type === 'test:pass' ? 'passed' : 'failed';
    const finishedAt = new Date().toISOString();
    const file = relative(process.cwd(), data.file).split(sep).join('/');
    for (const id of new Set(prefix.match(caseId))) {
      results.push({ id, status, file, testName: data.name, finishedAt, commit });
    }
  }
  yield JSON.stringify(results, null, 2) + '\n';
}
