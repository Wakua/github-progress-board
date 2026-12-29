import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSnapshot, validateSnapshot, attachSnapshot } from '../dist/github-snapshot.mjs';
import { githubPlan, githubProgress, githubModules, snapshotItemTitle } from '../dist/github-planning.mjs';
import { renderGithubWork, renderGithubPeriods, githubItemPlanning, githubGoalTree, githubProgressMarkup, githubStateProgressMarkup } from '../dist/github-planning-view.mjs';
import { githubProgressStates } from '../dist/github-work.mjs';
import { buildPlanning } from '../scripts/github-planning-fetch.mjs';
import { createGithubRefresher } from '../scripts/local-github-refresh.mjs';
import { hierarchyFixture, qaWorkspace } from './local-github-fixture.mjs';

const repo = 'https://github.com/qa-local/board';
const at = '2026-10-03T12:00:00Z';
const connection = nodes => ({ totalCount: nodes.length, pageInfo: { hasNextPage: false }, nodes });
const single = (field, name) => ({ __typename: 'ProjectV2ItemFieldSingleSelectValue', name, field: { name: field } });
const project = (id, owner, status, points = 2, iteration = 'it1') => ({
  project: { id, title: id, url: 'https://github.com/users/Wakua/projects/' + (id === 'P1' ? 3 : 4) },
  fieldValues: connection([single('担当', owner), single('Status', status),
    { __typename: 'ProjectV2ItemFieldNumberValue', number: points, field: { name: 'Estimate' } },
    { __typename: 'ProjectV2ItemFieldIterationValue', iterationId: iteration, title: iteration, startDate: '2026-10-05', duration: 7, field: { name: 'Iteration' } }]),
});
function inputs() {
  const records = [1, 2, 3, 4, 5, 6].map(number => ({ number, html_url: repo + '/issues/' + number, title: 'QA Issue ' + number,
    state: number === 4 ? 'closed' : 'open', updated_at: '2026-10-02T12:00:00Z', closed_at: number === 4 ? '2026-10-02T11:00:00Z' : null,
    milestone: [1, 3, 4].includes(number) ? { number: 1 } : null }));
  const response = hierarchyFixture(records), nodes = response.data.repository.issues.nodes;
  nodes[0].subIssuesSummary.total = 2;
  nodes[1].parent = { number: 1, url: records[0].html_url }; nodes[1].subIssuesSummary.total = 1;
  nodes[2].parent = { number: 2, url: records[1].html_url };
  nodes[3].parent = { number: 1, url: records[0].html_url };
  nodes[5].parent = { number: 7, url: 'https://github.com/qa-fixture/other/issues/7' };
  nodes[1].projectItems = connection([project('P1', 'Codex', 'Todo', 999)]);
  nodes[2].projectItems = connection([project('P1', 'Codex', 'In Progress')]);
  nodes[3].projectItems = connection([project('P1', 'Wakua', 'Done', 1)]);
  nodes[4].projectItems = connection([project('P1', 'Codex', 'Todo', 3, 'it2'), project('P2', 'Claude', 'In Progress', 8)]);
  return { repositoryUrl: repo, fetchedAt: at, issuePages: [records], pullPages: [[]],
    milestonePages: [[{ number: 1, html_url: repo + '/milestone/1', title: 'QA release', description: null, state: 'open',
      due_on: '2026-10-18T00:00:00Z', updated_at: '2026-10-02T12:00:00Z', closed_at: null }]], hierarchyPages: [response] };
}
const snapshot = data => buildSnapshot({ ...data, planning: buildPlanning(data) });

test('Issue本文から計画上の関係だけを取得し、本文のない旧データは未取得にする', () => {
  const data = inputs();
  const [receiver, older, empty] = data.issuePages[0];
  receiver.body = '非公開の作業メモ\n\n## 計画上の関係\n\n- 再利用｜#999｜既存機能';
  empty.body = null;
  const fetched = snapshot(data);
  const find = record => fetched.planning.issues.find(issue=>issue.number===record.number);
  assert.deepEqual(find(receiver).planRelations,[{kind:'reuse',sourceNumber:999,name:'既存機能'}]);
  assert.equal(Object.hasOwn(find(older),'planRelations'),false);
  assert.deepEqual(find(empty).planRelations,[]);
  assert.ok(!JSON.stringify(fetched).includes('非公開の作業メモ'));
});

test('親は目標と集約に使い、作業・期間・Milestoneには末端Issueだけを一度ずつ数える', () => {
  const value = snapshot(inputs()), plan = githubPlan(value);
  assert.deepEqual(plan.tasks.map(t => t.number), [3, 4, 5, 6]);
  assert.deepEqual(plan.goals.map(g => [g.number, g.tasks.map(t => t.number)]), [[1, [3, 4]]]);
  assert.equal(plan.tasks.find(t => t.number === 5).goal, null);
  assert.equal(plan.tasks.find(t => t.number === 6).goal, null);
  assert.deepEqual(plan.releases[0].tasks.map(t => t.number), [3, 4]);
  assert.deepEqual(plan.periods.find(p => p.key === 'P1:it1').tasks.map(t => t.number), [3, 4]);
  assert.equal(plan.tasks.some(t => t.projects.some(p => p.estimatePoints === 999)), false);
  assert.equal(value.items.every(i => i.estimatePoints === null && i.deadline === null), true);
});

test('複数Projectの担当と割当を保ち、未設定・未取得とClosedの受入未確認を表示する', () => {
  const value = snapshot(inputs());
  const work = renderGithubWork(value, { owner: 'Claude' });
  assert.ok(work.includes('data-github-task="5"'));
  assert.ok(!work.includes('data-github-task="3"'));
  assert.ok(work.includes('P1：Codex') && work.includes('P2：Claude'));
  assert.ok(work.includes('受入完了は未確認'));
  assert.ok(renderGithubPeriods(value).includes('リリース（Milestone）'));
  value.planning.issues[2].projects[0].owner = null;
  assert.ok(githubItemPlanning(value, 3).includes('未設定'));
  delete value.planning;
  validateSnapshot(value, { now: Date.parse(at) });
  assert.equal(githubPlan(value), null);
  assert.ok(renderGithubWork(value).includes('未取得'));
});

test('計画の循環・欠落・異なる出典・不正な属性・重複を拒否する', () => {
  const original = snapshot(inputs());
  for (const mutate of [
    v => { v.planning.issues[0].parent = { number: 3, url: repo + '/issues/3' }; },
    v => v.planning.issues.pop(),
    v => { v.planning.issues[2].parent = { number: 99, url: repo + '/issues/99' }; },
    v => { v.planning.issues[0].childCount = 0; },
    v => { v.planning.issues[2].milestoneNumber = 99; },
    v => { v.planning.issues[2].projects[0].estimatePoints = -1; },
    v => { v.planning.issues[2].projects[0].iteration.startDate = '2026-02-30'; },
    v => { v.planning.issues[2].projects[0].url = 'javascript:alert(1)'; },
    v => { v.planning.issues[2].projects[0].iteration.duration = 8; },
    v => { v.planning.issues[2].projects[0].title = '別Project'; },
    v => v.planning.issues[2].projects.push(structuredClone(v.planning.issues[2].projects[0])),
    v => { v.planning.sources.hierarchy.complete = false; },
    v => { v.planning.sources.milestones.urls[0] = 'https://api.github.com/repos/other/repo/milestones'; },
    v => { v.planning.milestones[0].updatedAt = '2027-01-01T00:00:00Z'; },
  ]) {
    const value = structuredClone(original); mutate(value); assert.throws(() => validateSnapshot(value, { now: Date.parse(at) }));
  }
});

test('GraphQLの権限エラーと未取得の次ページ、RESTとの取得中の変更を拒否する', () => {
  for (const mutate of [
    d => { d.hierarchyPages[0].errors = [{ message: 'QA denied' }]; },
    d => { d.hierarchyPages[0].data.repository.issues.totalCount++; },
    d => { d.hierarchyPages[0].data.repository.issues.pageInfo.hasNextPage = true; },
    d => { d.hierarchyPages[0].data.repository.issues.nodes[2].projectItems.pageInfo.hasNextPage = true; },
    d => { d.hierarchyPages[0].data.repository.issues.nodes[2].projectItems.nodes[0].fieldValues.pageInfo.hasNextPage = true; },
    d => { d.hierarchyPages[0].data.repository.issues.nodes[2].updatedAt = at; },
    d => { d.hierarchyPages[0].data.repository.issues.nodes[2].projectItems.nodes[0].fieldValues.nodes[0].__typename = 'ProjectV2ItemFieldTextValue'; },
  ]) { const d = inputs(); mutate(d); assert.throws(() => snapshot(d)); }
});

test('GraphQLとMilestoneも次ページを読み、途中エラーをキャッシュしない', async () => {
  const record = inputs().issuePages[0][0];
  const records = Array.from({ length: 101 }, (_, i) => ({ ...record, number: i + 1, html_url: repo + '/issues/' + (i + 1), milestone: null }));
  const nodes = hierarchyFixture(records).data.repository.issues.nodes;
  const milestones = Array.from({ length: 101 }, (_, i) => ({ ...inputs().milestonePages[0][0], number: i + 1, html_url: repo + '/milestone/' + (i + 1) }));
  let reads = 0, fail = false;
  const run = async (_, args) => {
    reads++;
    if (args[3] === 'graphql') {
      if (fail) return { stdout: JSON.stringify({ errors: [{ message: 'QA secret denied' }] }) };
      const second = args.at(-1).includes('after:"cursor1"');
      return { stdout: JSON.stringify({ data: { repository: { issues: { totalCount: 101,
        pageInfo: { hasNextPage: !second, endCursor: second ? null : 'cursor1' }, nodes: second ? nodes.slice(100) : nodes.slice(0, 100) } } } }) };
    }
    const route = args.at(-1);
    return { stdout: JSON.stringify(route.includes('/issues?') ? (route.endsWith('page=1') ? records.slice(0, 100) : records.slice(100)) : route.includes('/milestones?') ? (route.endsWith('page=1') ? milestones.slice(0, 100) : milestones.slice(100)) : []) };
  };
  let clock = Date.parse(at);
  const refresher = createGithubRefresher({ repositories: [repo], run, now: () => clock });
  assert.equal((await refresher.refresh(repo.toLowerCase())).planning.issues.length, 101);
  assert.equal(reads, 7);
  clock += 16000; fail = true;
  await assert.rejects(refresher.refresh(repo.toLowerCase()), { code: 'invalid_snapshot' });
  fail = false;
  assert.equal((await refresher.refresh(repo.toLowerCase())).planning.issues.length, 101);
});

test('新しいProject値はsnapshotだけを更新し、失敗時は手動計画と直前snapshotを保全する', () => {
  const projectData = qaWorkspace().projects[0], manual = structuredClone(projectData.data);
  const initial = snapshot(inputs()); attachSnapshot(projectData, initial, Date.parse(at));
  const d = inputs(); d.fetchedAt = '2026-10-03T12:01:00Z';
  d.hierarchyPages[0].data.repository.issues.nodes[2].projectItems.nodes[0].fieldValues.nodes[0].name = 'Wakua';
  attachSnapshot(projectData, snapshot(d), Date.parse(d.fetchedAt));
  assert.equal(projectData.githubSnapshot.planning.issues[2].projects[0].owner, 'Wakua');
  assert.deepEqual(projectData.data, manual);
  const before = structuredClone(projectData);
  const bad = snapshot(inputs()); bad.fetchedAt = '2026-10-03T12:02:00Z'; bad.planning.issues.pop();
  assert.throws(() => attachSnapshot(projectData, bad, Date.parse(bad.fetchedAt)));
  assert.deepEqual(projectData, before);
});

test('GitHubの文字列をHTMLとして実行せず、Project別の状態と期日を表示する', () => {
  const d = inputs(); d.issuePages[0][2].title = '<img src=x onerror=alert(1)>';
  d.milestonePages[0][0].description = '<script>QA</script>';
  const value = snapshot(d), html = renderGithubPeriods(value) + renderGithubWork(value);
  assert.ok(html.includes('&lt;img') && html.includes('&lt;script&gt;'));
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('2026-10-05–2026-10-11') && html.includes('2026-10-18'));
});

const labelledInputs = () => { const data = inputs(); for (const record of data.issuePages[0]) record.labels = []; return data; };
test('親と中間Issueのモジュールラベルを継承し、作業自身の明示ラベルを優先する', () => {
  const data = labelledInputs();
  data.issuePages[0][0].labels = [{ name: 'module:進捗管理' }, { name: 'enhancement' }];
  data.issuePages[0][3].labels = [{ name: 'module:バグ管理' }];
  const plan = githubPlan(snapshot(data));
  assert.deepEqual(plan.tasks.find(t => t.number === 3).module, { kind: 'assigned', name: '進捗管理', source: 1 });
  assert.deepEqual(plan.tasks.find(t => t.number === 4).module, { kind: 'assigned', name: 'バグ管理', source: 4 });
  assert.equal(plan.tasks.find(t => t.number === 5).module.kind, 'unassigned');
  assert.deepEqual(githubModules(plan).filter(m => m.kind === 'assigned').map(m => [m.name, m.tasks.map(t => t.number), m.goals[0].tasks.map(t => t.number)]), [['バグ管理', [4], [4]], ['進捗管理', [3], [3]]]);
  assert.equal(githubModules(plan).reduce((n, m) => n + m.tasks.length, 0), plan.tasks.length);
});
test('複数モジュールの共有作業を各モジュールに含め、全体では一度だけ数える', () => {
  const data = labelledInputs();
  data.issuePages[0][1].labels = [{ name: 'module:進捗管理' }, { name: 'module:バグ管理' }];
  const plan = githubPlan(snapshot(data)), task = plan.tasks.find(t => t.number === 3);
  assert.deepEqual(task.module, { kind: 'assigned', name: '進捗管理 / バグ管理', names: ['進捗管理', 'バグ管理'], source: 2 });
  const modules = githubModules(plan).filter(m => m.kind === 'assigned');
  assert.equal(modules.length, 2);
  for (const module of modules) { assert.deepEqual(module.tasks.map(t => t.number), [3]); assert.equal(githubProgress(module.tasks).totalPoints, 2); }
  const whole = githubProgress(githubModules(plan).flatMap(m => m.tasks));
  assert.equal(whole.total, plan.tasks.length);
  assert.equal(whole.closed, 1);
  assert.equal(githubProgress(plan.tasks).total, plan.tasks.length);
});
test('旧snapshotのモジュール未取得と、ラベルを取得した未分類を区別する', () => {
  const legacy = snapshot(inputs()), current = snapshot(labelledInputs());
  validateSnapshot(legacy, { now: Date.parse(at) });
  assert.equal(githubPlan(legacy).tasks.every(t => t.module.kind === 'unfetched'), true);
  assert.equal(githubPlan(current).tasks.every(t => t.module.kind === 'unassigned'), true);
  assert.ok(renderGithubPeriods(legacy).includes('モジュール情報未取得'));
  assert.ok(renderGithubPeriods(current).includes('モジュール未分類'));
});
test('モジュールの部分取得と不正なラベルを保存しない', () => {
  const original = snapshot(labelledInputs());
  for (const mutate of [
    v => { delete v.planning.issues[0].moduleLabels; },
    v => { v.planning.issues[0].moduleLabels = ['bug']; },
    v => { v.planning.issues[0].moduleLabels = ['module: ']; },
    v => { v.planning.issues[0].moduleLabels = ['module:a', 'module:a']; },
    v => { v.planning.issues[0].moduleLabels = null; },
  ]) { const value = structuredClone(original); mutate(value); assert.throws(() => validateSnapshot(value, { now: Date.parse(at) })); }
  const data = labelledInputs(); data.issuePages[0][0].labels = [{ color: 'invalid' }];
  assert.throws(() => snapshot(data));
});
test('末端Issueの見積で重みを付け、Closedだけを終了として集計する', () => {
  const plan = githubPlan(snapshot(inputs()));
  const progress = githubProgress(plan.goals[0].tasks);
  assert.deepEqual(progress, { total: 2, closed: 1, estimatedTasks: 2, totalPoints: 3, closedPoints: 1, remainingPoints: 2, missingEstimates: 0, openMissingEstimates: 0, ambiguousEstimates: 0, percent: 33 });
  assert.equal(githubProgress([...plan.goals[0].tasks, plan.goals[0].tasks[0]]).total, 2);
  const openDone = structuredClone(plan.goals[0].tasks); openDone[1].item.state = 'open';
  assert.equal(githubProgress(openDone).percent, 0);
  assert.equal(githubProgress([]).percent, null);
});
test('未設定・ゼロ見積・複数Projectの見積を補わず、期間内は出典Projectだけを使う', () => {
  const tasks = githubPlan(snapshot(inputs())).tasks;
  assert.equal(githubProgress(tasks).percent, null);
  assert.equal(githubProgress(tasks).missingEstimates, 1);
  assert.equal(githubProgress(tasks).ambiguousEstimates, 1);
  assert.equal(githubProgress([tasks.find(t => t.number === 5)], 'P1').totalPoints, 3);
  assert.equal(githubProgress([tasks.find(t => t.number === 5)], 'P2').totalPoints, 8);
  const value = structuredClone(tasks.find(t => t.number === 3)); value.projects[0].estimatePoints = 0;
  assert.equal(githubProgress([value]).percent, null);
  assert.equal(githubProgress([value]).missingEstimates, 1);
});
test('集計対象の未終了を丸めて100%にせず、対象作業がClosedの場合だけ100%にする', () => {
  const tasks = structuredClone(githubPlan(snapshot(inputs())).goals[0].tasks);
  tasks[0].projects[0].estimatePoints = 0.001;
  tasks[1].projects[0].estimatePoints = 999;
  assert.equal(githubProgress(tasks).percent, 99);
  tasks[0].item.state = 'closed'; assert.equal(githubProgress(tasks).percent, 100);
});
test('モジュール別の目標とMilestoneは同じ範囲だけを表示し、ラベルをHTMLにしない', () => {
  const data = labelledInputs();
  data.issuePages[0][0].labels = [{ name: 'module:<img src=x onerror=alert(1)>' }];
  data.issuePages[0][3].labels = [{ name: 'module:バグ管理' }];
  const value = snapshot(data), html = renderGithubPeriods(value);
  assert.ok(html.includes('&lt;img') && !html.includes('<img src=x'));
  const plan = githubPlan(value), bugModule = githubModules(plan).find(m => m.name === 'バグ管理');
  assert.deepEqual(bugModule.releases[0].tasks.map(t => t.number), [4]);
  assert.ok(html.includes('aria-valuenow="100"'));
  assert.ok(githubItemPlanning(value, 3).includes('親Issue #1から継承'));
});

test('見積未設定を分母と分子から除外し、Issueの件数と一覧には残す', () => {
  const plan = githubPlan(snapshot(inputs())), missing = structuredClone(plan.tasks.find(t => t.number === 6));
  for (const state of ['open', 'closed']) {
    missing.item.state = state;
    const tasks = [...plan.goals[0].tasks, missing, missing];
    const progress = githubProgress(tasks);
    assert.equal(progress.total, 3);
    assert.equal(progress.closed, state === 'closed' ? 2 : 1);
    assert.equal(progress.estimatedTasks, 2);
    assert.equal(progress.missingEstimates, 1);
    assert.equal(progress.totalPoints, 3);
    assert.equal(progress.closedPoints, 1);
    assert.equal(progress.remainingPoints, 2);
    assert.equal(progress.percent, 33);
  }
});
test('見積のある作業が全てClosedでも、未見積のOpenが残るあいだは、終了率を100%にしない。残りがなければ100%', () => {
  const plan = githubPlan(snapshot(inputs()));
  const closed = plan.tasks.find(t => t.number === 4), missing = structuredClone(plan.tasks.find(t => t.number === 6));
  const progress = githubProgress([closed, missing]);
  assert.equal(progress.percent, 99, '見積のないOpenが残る');
  assert.equal(progress.remainingPoints, 0);
  const html = githubProgressMarkup([closed, missing], '確認用');
  assert.ok(html.includes('aria-valuenow="99"') && !html.includes('aria-valuenow="100"'));
  assert.equal(progress.openMissingEstimates, 1);
  assert.ok(!html.includes('github-progress-remaining'), '見積のない未完了の作業が残り、残りの点数が0のときは、「残り 0pt」を出さない');
  assert.ok(html.includes('class="github-progress no-remaining"'), '残りを出さないときは、帯が、残りの欄まで広がる');
  const period = githubProgressMarkup([closed, missing], '確認用', 'P1');
  assert.ok(!period.includes('github-progress-remaining') && period.includes('no-remaining'), '期間の行（Projectを指定した集計）も、同じ');
  assert.ok(html.includes('見積未設定 1件を除外'));
  assert.ok(html.includes('終了 1pt / 1pt'));
  assert.ok(html.includes('（見積設定済みの作業）'));
  missing.item.state = 'closed';
  assert.equal(githubProgress([closed, missing]).percent, 100, '見積のない作業もClosedなら、100%');
  const finished = githubProgressMarkup([closed, missing], '確認用');
  assert.ok(finished.includes('github-progress-remaining') && !finished.includes('no-remaining'), '残りがなければ、「残り 0pt」を出す');
  assert.equal(githubProgress([closed]).percent, 100, '残りがなければ、100%');
  missing.item.state = 'open';
  assert.equal(githubProgress([closed, missing], 'P1').percent, 99, '期間の行（Projectを指定した集計）も、同じ');
});
test('見積のある未完了の作業があるときは、見積のない未完了の作業が残っていても、残りの点数を出す', () => {
  const plan = githubPlan(snapshot(inputs()));
  const open = plan.tasks.find(t => t.number === 3), missing = plan.tasks.find(t => t.number === 6);
  const progress = githubProgress([open, missing]);
  assert.equal(progress.remainingPoints, 2);
  assert.equal(progress.openMissingEstimates, 1);
  const html = githubProgressMarkup([open, missing], '確認用');
  assert.ok(html.includes('github-progress-remaining') && html.includes('2pt'));
});
test('未設定とゼロ見積しかない範囲は集計対象なしと示し、割合や残りを作らない', () => {
  const plan = githubPlan(snapshot(inputs()));
  const zero = structuredClone(plan.tasks.find(t => t.number === 3)); zero.projects[0].estimatePoints = 0;
  const missing = plan.tasks.find(t => t.number === 6);
  const progress = githubProgress([zero, missing]);
  assert.equal(progress.estimatedTasks, 0);
  assert.equal(progress.missingEstimates, 2);
  assert.equal(progress.totalPoints, null);
  assert.equal(progress.percent, null);
  const html = githubProgressMarkup([zero, missing], '確認用');
  assert.ok(html.includes('見積のある作業なし'));
  assert.ok(html.includes('見積未設定 2件を除外'));
  assert.ok(!html.includes('progressbar') && !html.includes('github-progress-remaining'));
});

// 目標・モジュールの進み具合の帯：完了・進行中・止まっている・未着手に分け、見積がなくても数える。
const stateFixture = () => {
  const value = snapshot(inputs()), plan = githubPlan(value), today = '2026-10-06', tasks = structuredClone(plan.tasks);
  const clone = (number, change = {}) => Object.assign(structuredClone(tasks[0]), { number }, change);
  const blocked = clone(7, { blockedBy: [{ number: 5, url: repo + '/issues/5', title: 'QA Issue 5', state: 'open', spec: false }] });
  const reviewed = clone(8, { pullRequests: [{ number: 20, url: repo + '/pull/20', draft: false }] });
  return { value, plan, today, tasks: [...tasks, blocked, reviewed], clone };
};
test('作業を、完了・進行中・止まっている・未着手に分け、前提が未完了なら作業中でも止まっているとする', () => {
  const { plan, today, tasks } = stateFixture();
  const { total, groups, points, totalPoints, missing, sourceCheck } = githubProgressStates(plan, tasks, repo, today);
  assert.equal(total, 6);
  assert.deepEqual(groups.done.map(i => i.number), [4]);
  assert.deepEqual(groups.active.map(i => i.number), [3, 8], '作業中と、承認待ちのPRがある作業は進行中');
  assert.deepEqual(groups.blocked, [{ number: 7, waitingOn: ['#5'], points: 2 }]);
  assert.deepEqual(groups.todo.map(i => i.number), [5, 6], 'StatusがProjectごとに違う作業と、Project未登録の作業は未着手');
  assert.deepEqual(points, { done: 1, active: 4, blocked: 2, todo: 0 });
  assert.equal(totalPoints, 7);
  assert.deepEqual(missing.map(i => i.number), [6], 'Project未登録で、見積のない未完了の作業は、見積なし');
  assert.deepEqual(sourceCheck.map(i => i.number), [5], '複数Projectで出典が決まらない作業は、見積なしと区別して、出典確認');
});
test('担当者のいない作業中は、要対応でも進行中に数える', () => {
  const { plan, today, tasks, clone } = stateFixture();
  const noOwner = clone(9, { projects: tasks[0].projects.map(p => ({ ...p, owner: null })) });
  assert.deepEqual(githubProgressStates(plan, [noOwner], repo, today).groups.active.map(i => i.number), [9]);
});
test('進み具合の帯は、状態ごとのEstimateの合計の長さで描き、見積のない作業は帯に入れず、件数と番号を出す', () => {
  const { plan, today, tasks } = stateFixture();
  const html = githubStateProgressMarkup(plan, tasks, repo, today, { numbers: true });
  assert.ok(html.includes('1 / 7pt 完了 · 1 / 6件'));
  assert.ok(html.includes('class="state-bar" aria-hidden="true"'), '凡例が同じ内容を文字で示すため、帯は読み上げない');
  const widths = [...html.matchAll(/<i class="(\w+)" style="width:([\d.]+)%"/g)];
  assert.deepEqual(widths.map(m => m[1]), ['done', 'active', 'blocked'], '点数のない未着手は、帯に出さない');
  assert.ok(Math.abs(widths.reduce((sum, m) => sum + Number(m[2]), 0) - 100) < 1e-9);
  assert.ok(Math.abs(Number(widths[1][2]) - 400 / 7) < 1e-9, '進行中は4/7');
  for (const text of ['完了 1件</b> 1pt', '進行中・確認待ち 2件</b> 4pt', '止まっている 1件</b> 2pt', '未着手 2件</b>']) assert.ok(html.includes(text), text);
  assert.ok(html.includes('#7（#5待ち）') && html.includes('#3 #8') && html.includes('#5 #6'));
  assert.ok(html.includes('見積なし 1件') && html.includes('見積の出典確認 1件'));
  assert.match(html, /見積の出典確認 1件<\/b> <span class="state-numbers">#5<\/span><\/span>/, '出典確認の行は、番号だけを持ち、リンクを持たない');
  assert.ok(!html.includes('見積を付ける'), 'Projectに登録した、見積のない作業がないときは、リンクを出さない');
  assert.ok(!html.includes('#4'), '完了の番号は出さない');
  const plain = githubStateProgressMarkup(plan, tasks, repo, today);
  assert.ok(!plain.includes('#7') && !plain.includes('#3 #8'), '状態ごとの番号は numbers のときだけ');
  assert.ok(plain.includes('見積なし 1件') && plain.includes('見積の出典確認 1件'), '見積なしと出典確認の件数は、目標の行にも出す');
  const estimated = githubStateProgressMarkup(plan, [tasks[1]], repo, today, { numbers: true });
  assert.ok(estimated.includes('1 / 1pt 完了 · 1 / 1件') && !estimated.includes('見積なし'));
});
test('見積を付けるリンクは、Projectに登録した作業があるときだけ出す。完了した作業は、見積がなくても、見積なしにも出典確認にも入れない', () => {
  const { plan, today, tasks, clone } = stateFixture();
  const withProject = clone(10, { projects: tasks[0].projects.map(p => ({ ...p, estimatePoints: null })) });
  const finished = clone(11, { item: { ...tasks[0].item, state: 'closed' }, projects: tasks[0].projects.map(p => ({ ...p, estimatePoints: null, status: 'Done' })) });
  const html = githubStateProgressMarkup(plan, [withProject, finished], repo, today, { numbers: true });
  assert.ok(html.includes('<b>見積なし 1件</b>') && html.includes('href="https://github.com/users/Wakua/projects/3"') && html.includes('見積を付ける'));
  assert.ok(!html.includes('#11') && !html.includes('出典確認'));
  assert.ok(html.includes('1 / 2件 完了'), '完了した作業も、件数には数える');
  const only = githubStateProgressMarkup(plan, [finished], repo, today, { numbers: true });
  assert.ok(!only.includes('<b>見積なし') && only.includes('1 / 1件 完了'), '完了した作業は、見積なしの行には出さない');
  assert.ok(only.includes('（うち見積なし 1件）'), '完了の行に、見積のない件数だけを添える');
  assert.ok(html.includes('（うち見積なし 1件）') && !html.includes('#11'), '番号は出さない');
  const states = githubProgressStates(plan, [withProject, finished], repo, today);
  assert.deepEqual([states.missing.map(i => i.number), states.sourceCheck.length, states.doneMissing.map(i => i.number)], [[10], 0, [11]]);
});
test('完了の行には、見積のない完了した作業があるときだけ、その件数を添える。目標の行にも添え、見積のある完了だけなら添えない', () => {
  const { plan, today, tasks, clone } = stateFixture();
  const finished = (number, projects) => clone(number, { item: { ...tasks[0].item, state: 'closed' }, projects: projects.map(p => ({ ...p, status: 'Done' })) });
  const noEstimate = finished(11, tasks[0].projects.map(p => ({ ...p, estimatePoints: null })));
  const twoProjects = finished(12, [...tasks[0].projects, { ...tasks[0].projects[0], id: 'P2', title: 'P2' }]);
  const estimated = finished(13, tasks[0].projects);
  const note = html => html.match(/（うち見積なし (\d+)件）/)?.[1];
  assert.equal(note(githubStateProgressMarkup(plan, [estimated], repo, today, { numbers: true })), undefined, '見積のある完了だけなら、添えない');
  assert.equal(note(githubStateProgressMarkup(plan, [estimated, noEstimate, twoProjects], repo, today, { numbers: true })), '2', '見積のない完了と、出典の決まらない完了を数える');
  assert.equal(note(githubStateProgressMarkup(plan, [estimated, noEstimate, twoProjects], repo, today)), '2', '目標の行にも添える');
  assert.ok(githubStateProgressMarkup(plan, [noEstimate], repo, today).includes('完了 1件</b> <span class="state-note">'), '完了の行の中に添える');
});
test('進み具合の帯の番号は15件までにし、残りは件数で示す。点数がなければ帯を空にし、作業がなければ作業未登録と示す', () => {
  const { plan, today, clone } = stateFixture();
  const many = Array.from({ length: 20 }, (_, i) => clone(100 + i, { projects: [] }));
  const html = githubStateProgressMarkup(plan, many, repo, today, { numbers: true });
  assert.ok(html.includes('未着手 20件') && html.includes('見積なし 20件') && html.includes('#114') && !html.includes('#115') && html.includes('ほか5件'));
  assert.ok(!html.includes('見積を付ける'), 'Projectに登録した作業がなければ、リンクを出さない');
  assert.ok(html.includes('0 / 20件 完了') && !html.includes('<i class='));
  assert.ok(githubStateProgressMarkup(plan, [], repo, today).includes('作業未登録'));
});
test('モジュールと目標の行に帯を出し、リリースと期間の行は見積の終了率のままにする', () => {
  const { value, today } = stateFixture(), html = renderGithubPeriods(value, today);
  assert.equal([...html.matchAll(/class="state-bar"/g)].length >= 2, true, 'モジュールと目標の行');
  assert.ok(html.includes('class="state-summary"') && html.includes('リリース（Milestone）'));
  assert.ok(html.includes('github-progress-track'), 'リリースと期間の行');
});

test('親・子・孫・単独Issueは一覧と詳細で先頭の[Hub]を一度外し、snapshotの原題を保つ', () => {
  const d = inputs();
  const names = ['QA目標', 'QA中間の親', 'QA孫作業', 'QA子作業', 'QA単独作業'];
  for (const [index, name] of names.entries()) d.issuePages[0][index].title = '[Hub] ' + name;
  const value = snapshot(d), original = structuredClone(value);
  for (const html of [renderGithubPeriods(value), renderGithubWork(value), githubGoalTree(value), githubItemPlanning(value, 1), githubItemPlanning(value, 3)])
    assert.ok(!html.includes('[Hub] '));
  const tree = githubGoalTree(value);
  for (const [index, name] of names.entries()) assert.ok(tree.includes('#' + (index + 1) + ' ' + name));
  assert.match(githubItemPlanning(value, 3), /目標：QA目標/);
  assert.deepEqual(value, original);
});

test('前提の表示名だけを整え、同番号の別repositoryの前提も原題とリンクを保つ', () => {
  const value = snapshot(inputs());
  const target = value.planning.issues.find(i => i.number === 3);
  const ref = url => ({ number: 1, url, title: '[Hub] QA前提', state: 'open', spec: false });
  target.blockedBy = [ref(repo + '/issues/1'), ref('https://github.com/another/board/issues/1')];
  const blockers = githubPlan(value).tasks.find(i => i.number === 3).blockedBy;
  assert.deepEqual(blockers.map(b => b.title), ['QA前提', 'QA前提']);
  assert.deepEqual(blockers.map(b => b.url), target.blockedBy.map(b => b.url));
  assert.doesNotMatch(githubItemPlanning(value, 3), /\[Hub\] QA前提/);
  assert.equal(target.blockedBy[0].title, '[Hub] QA前提');
});

test('親子情報がなくてもIssueの先頭だけを除く。空欄になる場合とPR名は原題を保つ', () => {
  const issue = title => snapshotItemTitle({kind:'issue',title});
  assert.equal(issue('[Hub] 作業'), '作業');
  assert.equal(issue('[Hub]子作業'), '子作業');
  assert.equal(issue('[Hub]　　子作業'), '子作業');
  assert.equal(issue('[Hub]'), '[Hub]');
  assert.equal(issue('[Hub]　'), '[Hub]　');
  assert.equal(issue(' [Hub] 子作業'), ' [Hub] 子作業');
  assert.equal(issue('[Hub] [Hub] 作業'), '[Hub] 作業');
  assert.equal(issue('途中 [Hub] 作業'), '途中 [Hub] 作業');
  assert.equal(issue('[Hub]  '), '[Hub]  ');
  assert.equal(issue('[hub] 作業'), '[hub] 作業');
  assert.equal(snapshotItemTitle({kind:'pull_request',title:'[Hub] QA変更'}), '[Hub] QA変更');
});

test('ガント用のPriorityを取得し、既存の優先度を保持する', () => {
  const data = inputs();
  const fields = data.hierarchyPages[0].data.repository.issues.nodes[2].projectItems.nodes[0].fieldValues;
  fields.nodes.push(single('優先度','緊急'), single('Priority','P1'));
  fields.totalCount += 2;
  const task = snapshot(data).planning.issues.find(i => i.number === 3);
  assert.equal(task.projects[0].priority,'緊急');
  assert.equal(task.projects[0].ganttPriority,'P1');
  assert.equal(task.projects[0].statusGanttPriority,undefined);
  const invalid = snapshot(data);
  invalid.planning.issues.find(i => i.number === 3).projects[0].ganttPriority = 'P9';
  assert.throws(() => validateSnapshot(invalid));
});
