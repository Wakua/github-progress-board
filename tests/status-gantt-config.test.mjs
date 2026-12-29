import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProgressServer } from '../server.mjs';
import { configuredStatusGantt, createGithubRefresher } from '../scripts/local-github-refresh.mjs';
import { validateStatusGanttConfig } from '../dist/status-gantt-config.mjs';
import { applyRefreshedSnapshot, createLocalGithubClient, getStatusGanttConfig, setLocalRepositories } from '../dist/local-github.mjs';
import { validateSnapshot } from '../dist/github-snapshot.mjs';
import { validateWorkspace } from '../dist/workspace.mjs';
import { hierarchyFixture, qaWorkspace, QA_REPOSITORIES } from './local-github-fixture.mjs';
import { connection, projectNode } from './github-schedule-fixture.mjs';

const [development, , board] = QA_REPOSITORIES;
const repositories = [development, board];
const settings = {
  rows: [{ milestoneUrl: development + '/milestone/1', projectUrl: 'https://github.com/users/qa/projects/1',
    testIssueUrls: [board + '/issues/1'] }],
  testProjectUrl: 'https://github.com/users/qa/projects/2', unassignedTestIssueUrls: [board + '/issues/2'],
  priorityField: 'Priority', priorities: ['P0', 'P1', 'P2'], activeStatuses: ['In Progress'], reviewStatuses: ['In review']
};
const directory = t => {
  const dir = mkdtempSync(join(tmpdir(), 'gantt-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('設定なしは従来どおり。確認待ちの指定を省略した場合と未割当の省略は空配列で渡す', () => {
  assert.equal(configuredStatusGantt(repositories, {}), null);
  setLocalRepositories(repositories);
  assert.equal(getStatusGanttConfig(), null);
  const { reviewStatuses, unassignedTestIssueUrls, ...minimal } = settings;
  const expected = { ...minimal, reviewStatuses: [], unassignedTestIssueUrls: [] };
  assert.deepEqual(validateStatusGanttConfig(minimal, repositories), expected);
  assert.deepEqual(validateStatusGanttConfig(expected, repositories), expected);
  const aliases = { ...settings, activeStatuses: ['In Progress', 'In progress'] };
  assert.deepEqual(validateStatusGanttConfig(aliases, repositories), aliases);
});

test('許可外の参照、重複、未定義項目、曖昧な状態、不正なファイルは設定に使えない', t => {
  const check = overrides => assert.throws(() => validateStatusGanttConfig({ ...settings, ...overrides }, repositories));
  const [row] = settings.rows;
  check({ rows: [{ ...row, milestoneUrl: 'https://github.com/qa-local/other/milestone/1' }] });
  check({ rows: [{ ...row, testIssueUrls: ['https://github.com/qa-local/other/issues/1'] }] });
  check({ rows: [row, row] });
  check({ unassignedTestIssueUrls: [board + '/issues/1'] });
  check({ testProjectUrl: 'https://example.invalid/users/qa/projects/2' });
  check({ reviewStatuses: ['In Progress'] });
  check({ reviewStatuses: ['in PROGRESS'] });
  check({ activeStatuses: ['QA中'], reviewStatuses: ['qa中'] });
  check({ priorityField: ' ' });
  check({ priorities: ['P0','P0'] });
  check({ rows: [{ ...row, testIssueUrls: [board + '/issues/0'] }] });
  check({ query: '自由入力の操作' });
  const file = join(directory(t), 'config.json');
  for (const invalid of ['{', ' '.repeat(128 * 1024) + JSON.stringify(settings)]) {
    writeFileSync(file, invalid);
    assert.throws(() => configuredStatusGantt(repositories, { PROGRESS_STATUS_GANTT_FILE: file }), /PROGRESS_STATUS_GANTT_FILE/);
  }
});

// 開発は101件で2ページ。両方のリポジトリに同じ番号のIssueを置く。
const at = '2026-10-02T12:00:00Z';
function issues(repo) {
  return Array.from({ length: repo === development ? 101 : 3 }, (_, index) => {
    const number = index + 1, closed = number === 3 || number === 101;
    return { number, title: repo === development ? '開発' : 'テスト', html_url: repo + '/issues/' + number,
      state: closed ? 'closed' : 'open', state_reason: number === 3 ? 'not_planned' : closed ? 'completed' : null,
      updated_at: at, closed_at: closed ? at : null, milestone: repo === development ? { number: 1 } : null };
  });
}
function hierarchy(repo, page) {
  const all = issues(repo);
  const response = hierarchyFixture(all.slice(page * 100, (page + 1) * 100));
  const data = response.data.repository.issues;
  data.totalCount = all.length;
  if (page === 0 && all.length > 100) data.pageInfo = { hasNextPage: true, endCursor: 'next' };
  for (const issue of data.nodes) {
    const selected = projectNode(repo === development ? 'P1' : 'P2', 35, 'In Progress');
    const fields = selected.fieldValues.nodes;
    fields.push({ __typename: 'ProjectV2ItemFieldSingleSelectValue', field: { name: '優先度' }, name: '緊急' });
    if (issue.number !== 2) fields.push({ __typename: 'ProjectV2ItemFieldSingleSelectValue',
      field: { name: 'Priority' }, name: issue.number === 1 ? 'P1' : 'Other' });
    selected.fieldValues = connection(fields.filter(v => issue.number !== 2 || v.field.name !== 'Estimate'));
    issue.projectItems = connection(repo === development ? [projectNode('P2'), selected] : [selected]);
    if (issue.number === 1) issue.blockedBy = connection([{ number: 2, url: repo + '/issues/2', title: '前提',
      state: 'OPEN', labels: connection([]) }]);
  }
  return response;
}

function readOnlyGh(alter = () => {}) {
  return async (command, args, options) => {
    assert.equal(command, 'gh');
    assert.equal(options.shell, false);
    assert.deepEqual(args.slice(0,3), ['api', '--hostname', 'github.com']);
    let payload;
    if (args[3] === 'graphql') {
      const query = args.at(-1);
      assert.match(query, /^query=query \{/);
      assert.doesNotMatch(query, /\bmutation\b/);
      const [, name] = query.match(/repository\(owner:"qa-local",name:"(alpha|board)"\)/);
      const repo = 'https://github.com/qa-local/' + name;
      payload = hierarchy(repo, query.includes('after:"next"') ? 1 : 0);
      alter(payload.data.repository.issues, repo);
    } else {
      assert.deepEqual(args.slice(3,6), ['--method','GET','--include']);
      const url = new URL('https://api.github.com/' + args.at(-1));
      const [,name,endpoint] = url.pathname.match(/^\/repos\/qa-local\/(alpha|board)\/(issues|milestones|pulls)$/);
      const repo = 'https://github.com/qa-local/' + name;
      const start = (Number(url.searchParams.get('page')) - 1) * 100;
      if (endpoint === 'issues') payload = issues(repo).slice(start, start + 100);
      else if (endpoint === 'milestones' && repo === development) payload = [{ number: 1, title: '架空の公開',
        html_url: settings.rows[0].milestoneUrl, description: null, state: 'open', created_at: '2026-09-01T01:00:00Z',
        due_on: '2026-11-01T00:00:00Z', updated_at: at, closed_at: null }];
      else payload = [];
    }
    return { stdout: JSON.stringify(payload) };
  };
}

test('専用サーバーで設定から2リポジトリを取得し保存後もProject・Issue・前提を取り違えない', async t => {
  const dir = directory(t), file = join(dir, 'config.json');
  writeFileSync(file, JSON.stringify(settings));
  const statusGantt = configuredStatusGantt(repositories, { PROGRESS_STATUS_GANTT_FILE: file });
  const refresher = createGithubRefresher({ repositories, statusGantt, run: readOnlyGh() });
  const server = createProgressServer({ repositories, statusGantt, refresher, githubRepository: null,
    testBugRepository: null, dataDir: join(dir, 'bugs'), testDataDir: join(dir, 'tests') });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const origin = 'http://127.0.0.1:' + server.address().port;
    const workspace = qaWorkspace();
    const client = createLocalGithubClient({
      fetchImpl: (path, options) => fetch(origin + path, { ...options, headers: { ...options.headers, Origin: origin } }),
      getWorkspace: () => workspace, canRefresh: () => true,
      saveSnapshot: (snapshot, targets) => applyRefreshedSnapshot(workspace, snapshot, targets)
    });
    assert.equal(await client.connect(), true);
    assert.deepEqual(getStatusGanttConfig(), settings);
    assert.equal(server.bugWorker, undefined);
    await client.refresh();
    const saved = JSON.parse(JSON.stringify(workspace));
    validateWorkspace(saved);
    const snapshot = url => saved.projects.find(p => p.repositoryUrl === url).githubSnapshot;
    const dev = snapshot(development), tests = snapshot(board);
    assert.equal(dev.items.length, 101);
    assert.equal(tests.items.length, 3);
    assert.equal(snapshot(QA_REPOSITORIES[1]), undefined);
    assert.equal(dev.planning.milestones[0].createdAt, '2026-09-01T01:00:00Z');
    assert.equal(dev.planning.milestones[0].dueOn, '2026-11-01T00:00:00Z');
    assert.equal(dev.items.find(i => i.number === 3).notPlanned, true);
    assert.equal(dev.items.find(i => i.number === 101).closedAt, at);
    const [one, two] = dev.planning.issues;
    assert.equal(one.blockedBy[0].url, development + '/issues/2');
    const [other, chosen] = one.projects;
    assert.equal(other.statusGanttPriority, undefined);
    assert.equal(chosen.priority, '緊急');
    assert.equal(chosen.statusGanttPriorityField, settings.priorityField);
    assert.equal(chosen.statusGanttPriority, 'P1');
    assert.equal(chosen.status, 'In Progress');
    assert.equal(chosen.estimatePoints, 1);
    assert.equal(two.projects[1].estimatePoints, null);
    assert.equal(two.projects[1].statusGanttPriority, null);
    assert.equal(dev.planning.issues[100].projects[1].statusGanttPriority, 'Other');
    const task = tests.planning.schedule.issues.find(i => i.key === settings.rows[0].testIssueUrls[0]);
    const project = task.projects.find(p => p.url === settings.testProjectUrl);
    assert.equal(project.workProgressPercent.value, 35);
    assert.deepEqual(project.iteration.value, { startDate: '2026-10-05', endDate: '2026-10-11' });
    assert.equal(task.blockedBy.keys[0], board + '/issues/2');
  } finally {
    server.close(); server.closeAllConnections(); await server.bugClosed;
    setLocalRepositories([]);
  }
});

test('設定ファイルを差し替えると開発側の別Projectと優先度を読み、以前のsnapshotには影響しない', async t => {
  const env = { PROGRESS_STATUS_GANTT_FILE: join(directory(t), 'gantt.json') };
  async function read(input) {
    writeFileSync(env.PROGRESS_STATUS_GANTT_FILE, JSON.stringify(input));
    const statusGantt = configuredStatusGantt(repositories, env);
    const snapshot = await createGithubRefresher({ repositories, statusGantt, run: readOnlyGh() }).refresh(development);
    return snapshot.planning.issues[0].projects;
  }
  const original = await read(settings);
  const standard = await read({ ...settings, priorityField: '優先度' });
  assert.equal(standard[1].statusGanttPriority, '緊急');
  assert.equal(standard[1].statusGanttPriorityField, '優先度');
  const other = await read({ ...settings, rows: [{ ...settings.rows[0], projectUrl: settings.testProjectUrl }] });
  assert.equal(other[0].statusGanttPriority, null);
  assert.equal(other[1].statusGanttPriority, undefined);
  assert.equal(original[1].statusGanttPriorityField, 'Priority');
  assert.equal(original[1].statusGanttPriority, 'P1');
});

test('設定のない旧snapshotを読み、欠損を推定せず、追加項目だけが壊れた取込を拒否する', async () => {
  const fetcher = createGithubRefresher({ repositories, run: readOnlyGh() });
  const original = await fetcher.refresh(development);
  const legacy = structuredClone(original);
  delete legacy.planning.milestones[0].createdAt;
  assert.equal(validateSnapshot(legacy).planning.milestones[0].createdAt, undefined);
  assert.equal(legacy.planning.issues[0].projects[1].statusGanttPriority, undefined);
  const invalid = structuredClone(legacy);
  invalid.planning.milestones[0].createdAt = '2027-02-30T00:00:00Z';
  assert.throws(() => validateSnapshot(invalid));
  const selected = legacy.planning.issues[0].projects[1];
  selected.statusGanttPriority = 'P2';
  assert.throws(() => validateSnapshot(legacy));
  selected.statusGanttPriorityField = '優先度';
  assert.throws(() => validateSnapshot(legacy));
});

test('許可外はghを起動せず、2ページ目の欠落とフィールド一覧の打ち切りは不完全なまま保存しない', async () => {
  let calls = 0;
  const denied = createGithubRefresher({ repositories, statusGantt: settings, run: () => { calls++; } });
  await assert.rejects(denied.refresh(QA_REPOSITORIES[1]), { code: 'forbidden' });
  assert.equal(calls, 0);
  for (const alter of [
    page => { if (!page.pageInfo.hasNextPage) page.nodes = []; },
    page => { page.nodes[0].projectItems.nodes[1].fieldValues.pageInfo.hasNextPage = true; },
    page => { page.nodes[0].projectItems.nodes[1].fieldValues.nodes.at(-1).__typename = 'ProjectV2ItemFieldNumberValue'; }
  ]) {
    const fetcher = createGithubRefresher({ repositories, statusGantt: settings, run: readOnlyGh(alter) });
    await assert.rejects(fetcher.refresh(development), { code: 'invalid_snapshot' });
  }
});
