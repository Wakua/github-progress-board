import test from 'node:test';
import assert from 'node:assert/strict';
import { main as ganttSummary } from '../scripts/gantt-summary.mjs';
import { releaseGanttModel } from '../dist/release-gantt-model.mjs';
import { main, parallelWork, formatParallelWork, errorMessage } from '../scripts/list-parallel-work.mjs';
import { mainMergedIssueKeys } from '../scripts/main-merged-issues.mjs';
import { RefreshError } from '../scripts/local-github-refresh.mjs';
import { hierarchyFixture } from './local-github-fixture.mjs';
import { scheduleSnapshot, connection, repo, external, url } from './github-schedule-fixture.mjs';

// 区分の規則はここで確かめる。日程と前提の展開は tests/milestone-schedule.test.mjs、取得は tests/github-schedule-fetch.test.mjs が確かめる。
const now = Date.parse('2026-10-05T00:00:00Z');
const updatedAt = '2026-10-02T12:00:00Z';
function projectItem({ status = 'Todo', owner = 'Claude', estimate = 1, progress = 0, start = '2026-10-05' } = {}) {
  const single = (name, value) => ({ __typename: 'ProjectV2ItemFieldSingleSelectValue', name: value, field: { id: name, name } });
  const number = (name, value) => ({ __typename: 'ProjectV2ItemFieldNumberValue', number: value, field: { id: name, name } });
  return { project: { id: 'P1', title: '開発', url: 'https://github.com/users/qa/projects/1' }, fieldValues: connection([
    ...(status === null ? [] : [single('Status', status)]),
    ...(owner === null ? [] : [single('担当', owner)]),
    ...(estimate === null ? [] : [number('Estimate', estimate)]),
    ...(progress === null ? [] : [number('作業進捗率', progress)]),
    ...(start === null ? [] : [{ __typename: 'ProjectV2ItemFieldIterationValue', iterationId: start, title: start, startDate: start, duration: 7, field: { id: 'Iteration', name: 'Iteration' } }]),
  ]) };
}
// 1件の指定は { number, closed, spec, milestone, parent, blockers, fields }。blockersは番号か、別のrepositoryのIssueのURL。
function fixture(specs, { milestoneState = 'open', dueOn = '2026-10-18T00:00:00Z' } = {}) {
  const issuePages = [specs.map(s => ({ number: s.number, html_url: url(s.number), title: `作業${s.number}`, state: s.closed ? 'closed' : 'open',
    updated_at: updatedAt, closed_at: s.closed ? updatedAt : null, milestone: s.milestone ? { number: 1 } : null, labels: s.spec ? [{ name: '仕様' }] : [] }))];
  const hierarchy = hierarchyFixture(issuePages[0]);
  for (const node of hierarchy.data.repository.issues.nodes) {
    const spec = specs.find(s => s.number === node.number);
    node.parent = spec.parent ? { number: spec.parent, url: url(spec.parent) } : null;
    node.subIssuesSummary.total = specs.filter(s => s.parent === spec.number).length;
    node.blockedBy = connection((spec.blockers ?? []).map(b => {
      const address = typeof b === 'number' ? url(b) : b;
      return { number: Number(address.split('/').at(-1)), url: address, title: 'QA', state: specs.find(s => url(s.number) === address)?.closed ? 'CLOSED' : 'OPEN', labels: connection([]) };
    }));
    node.projectItems = connection(spec.fields === null ? [] : [projectItem(spec.fields)]);
  }
  const milestonePages = [[{ number: 1, html_url: `${repo}/milestone/1`, title: 'QA release', description: null, state: milestoneState,
    due_on: dueOn, updated_at: updatedAt, closed_at: milestoneState === 'closed' ? updatedAt : null }]];
  return { repositoryUrl: repo, fetchedAt: '2026-10-05T00:00:00Z', issuePages, pullPages: [[]], hierarchyPages: [hierarchy], milestonePages };
}
const options = { projectId: 'P1', milestone: 1, baseDate: '2026-10-05' };
const report = async (specs, extra) => parallelWork(await scheduleSnapshot(fixture(specs, extra)), options);
const lines = items => items.map(item => [item.title, ...(item.owner ? [item.owner] : []), ...item.notes].join(' | '));

// ghの代わりに、同じfixtureのRESTとGraphQLの応答を返す。書き込みの呼び出しがあれば失敗させる。
const fakeRun = data => async (command, args) => {
  assert.equal(command, 'gh');
  if (args[3] === 'graphql') {
    assert.ok(args.some(arg => arg.startsWith('query=') && !/\bmutation\b/.test(arg)), 'GraphQLはqueryだけを送る');
    return { stdout: JSON.stringify(data.hierarchyPages[0]) };
  }
  assert.deepEqual(args.slice(3, 5), ['--method', 'GET']);
  const route = args.at(-1);
  const pages = route.includes('/issues?') ? data.issuePages : route.includes('/pulls?') ? data.pullPages : data.milestonePages;
  return { stdout: JSON.stringify(pages[0]) };
};
const args = ['--repo', 'qa-local/board', '--project-id', 'P1', '--milestone', '1'];
function pullRequest(number, body, { branch = 'main', state = 'closed', mergedAt = updatedAt } = {}) {
  return { number, body, state, html_url: `${repo}/pull/${number}`, title: `PR ${number}`, draft: false,
    base: { ref: branch, repo: { html_url: repo } }, updated_at: updatedAt,
    merged_at: mergedAt, closed_at: state === 'closed' ? updatedAt : null };
}

test('コマンドは、ゴール、期日、取得時点を先頭に、着手の可否で分けた作業と担当を出す', async () => {
  const data = fixture([
    // 9は目標の親Issue。親の下の作業がマイルストーンにあれば、ゴールに出す。
    { number: 9 },
    { number: 1, milestone: true, closed: true, parent: 9 },
    { number: 2, milestone: true, blockers: [1], parent: 9 },
    { number: 3, milestone: true, fields: { status: 'In Progress', owner: 'Codex' } },
    { number: 4, milestone: true, fields: { status: 'In Progress', progress: 100 } },
    { number: 5, milestone: true, blockers: [3, 4] },
    { number: 6, milestone: true, fields: { start: '2026-10-12' } },
    { number: 7, milestone: true, fields: { progress: null, owner: null } },
    // 日程が出ない作業も、前提がなければ着手できる。
    { number: 8, milestone: true, fields: { start: null, estimate: null } },
  ]);
  assert.equal(await main(args, { run: fakeRun(data), now: () => now }), [
    '- ゴール: #9 作業9',
    '- 期日: 2026-10-18　マイルストーン1: QA release',
    '- 取得: 2026-10-05 09:00（日本時間）',
    '- 対象: qa-local/board　開発',
    '',
    '## 着手できる 2件',
    '- #2 作業2　担当: Claude',
    '- #8 作業8　担当: Claude　日程なし: Estimate未設定、Iteration未設定',
    '',
    '## 作業中 1件',
    '- #3 作業3　担当: Codex',
    '',
    '## 待っている 2件',
    '- #5 作業5　担当: Claude　前提: #3、#4（進捗100%・mainへの取り込み確認待ち）',
    '- #6 作業6　担当: Claude　開始日: 2026-10-12',
    '',
    '## 受入などを待つ 1件',
    '- #4 作業4　担当: Claude',
    '',
    '## 判断できない 1件',
    '- #7 作業7　担当: 未設定　理由: 作業進捗率が未入力',
    '',
    '完了 1件',
  ].join('\n'));
});

test('mainにマージしたClosesを使い、同じIssueを閉じるmain向けの未マージPRがあれば除く', () => {
  const prs = [
    pullRequest(180, '## 目的\r\n\r\n- #171\r\n\r\nRefs #171\r\nCloses #173\r\n'),
    pullRequest(181, 'Closes #174', { branch: 'trial' }),
    pullRequest(182, 'Closes #175', { mergedAt: null }),
    pullRequest(183, 'Closes #176'),
    pullRequest(184, 'Closes #176', { state: 'open', mergedAt: null }),
    pullRequest(185, 'Closes #173', { branch: 'trial', state: 'open', mergedAt: null }),
    pullRequest(186, null),
    pullRequest(187, [
      '次の例', '```md', 'Closes #177', '```', '', '> 引用', 'Closes #178', '',
      '<!--', 'Closes #179', '-->', '', 'Closes other/repo#180', '',
      '複数行のコード例 `', 'Closes #181', '`',
    ].join('\n')),
    pullRequest(188, '検証用のPR\n\nRefs #173', { mergedAt: null }),
    pullRequest(189, '別件のPR\n\nRefs #173', { state: 'open', mergedAt: null }),
  ];
  assert.deepEqual(mainMergedIssueKeys(repo, prs), new Set([url(173)]));
});

test('インラインコードのHTMLとテンプレートのコメントの外にある正式なPR参照を読む', () => {
  const prs = [
    pullRequest(6, 'テンプレートの `<!--` を更新\n\nCloses #1'),
    pullRequest(7, '証跡を `<details>` に畳む\n\nCloses #2'),
    pullRequest(8, '説明\r\n\r\n<!-- コメント内の ` はコードを始めない\r\nCloses #8\r\n-->\r\nCloses #3'),
    pullRequest(9, '<details>\n\nCloses #9\n\n</details>\n\nCloses #4'),
    pullRequest(10, '複数行の例 ``\n`<details>`\nCloses #10\n``\n\nCloses #5'),
    pullRequest(11, '説明 <!-- 本文中のコメントに ` を含む -->\n\nCloses #6'),
    pullRequest(12, '説明 \\` と実際のコメント <!--\nCloses #12\n-->\n\nCloses #7'),
  ];
  assert.deepEqual(mainMergedIssueKeys(repo, prs), new Set([1, 2, 3, 4, 5, 6, 7].map(n => url(n))));
});

test('コマンドは100%かつmainにマージ済みの前提を着手可否にだけ使う', async () => {
  const data = fixture([
    { number: 169, closed: true },
    { number: 171, fields: { status: 'In Progress', progress: 100 } },
    { number: 172, milestone: true, blockers: [169, 171] },
    { number: 173, fields: { status: 'In Progress', progress: 100 } },
    { number: 174, milestone: true, blockers: [171, 173] },
    { number: 175, fields: { status: 'In Progress', progress: 50 } },
    { number: 176, milestone: true, blockers: [175] },
  ]);
  data.pullPages[0].push(pullRequest(180, 'Closes #171\nCloses #175'));
  data.issuePages[0].push({ number: 180, pull_request: {} });
  const output = await main(args, { run: fakeRun(data), now: () => now });
  assert.match(output, /## 着手できる 1件\n- #172 作業172　担当: Claude\n/);
  assert.match(output, /## 待っている 2件\n- #174 作業174　担当: Claude　前提: #173（進捗100%・mainへの取り込み確認待ち）\n- #176 作業176　担当: Claude　前提: #175\n/);
  assert.match(output, /## 受入などを待つ 2件\n- #171 作業171　担当: Claude　マイルストーン外の前提\n- #173 作業173/);
  assert.match(output, /完了 0件$/);
  const { readyIssues } = JSON.parse(await ganttSummary(args, { run: fakeRun(data), now: () => now }));
  assert.deepEqual(readyIssues.map(item => item.issue), ['qa-local/board#172']);
});

test('分割提出の途中と別件の関連参照だけがmainにマージされた前提を待つ', async () => {
  const data = fixture([
    { number: 1, fields: { status: 'In Progress', progress: 100 } },
    { number: 2, milestone: true, blockers: [1] },
    { number: 3, fields: { status: 'In Progress', progress: 100 } },
    { number: 4, milestone: true, blockers: [3] },
    { number: 194, fields: { status: 'In Progress', progress: 100 } },
    { number: 196, milestone: true, blockers: [194] },
  ]);
  data.pullPages[0].push(
    pullRequest(10, '部分実装\n\nRefs #1'),
    pullRequest(195, '別件の実装\n\nCloses #194\nRefs #3'),
  );
  data.issuePages[0].push(...[10, 195].map(number => ({ number, pull_request: {} })));

  const output = await main(args, { run: fakeRun(data), now: () => now });
  assert.match(output, /## 着手できる 1件\n- #196 作業196　担当: Claude\n/);
  assert.match(output, /## 待っている 2件\n- #2 作業2　担当: Claude　前提: #1（進捗100%・mainへの取り込み確認待ち）\n- #4 作業4　担当: Claude　前提: #3（進捗100%・mainへの取り込み確認待ち）\n/);
  assert.match(output, /## 受入などを待つ 3件\n- #1 作業1/);

  const finalClosedAt = '2026-10-03T12:00:00Z';
  data.pullPages[0].push({
    ...pullRequest(11, '残りの実装\n\nCloses #1', { mergedAt: null }),
    updated_at: finalClosedAt, closed_at: finalClosedAt,
  });
  data.issuePages[0].push({ number: 11, pull_request: {} });
  assert.equal(await main(args, { run: fakeRun(data), now: () => now }), output);
});

test('残りの未マージPRにインラインコードやテンプレートコメントがあっても後続は待つ', async t => {
  const cases = [
    ['開いたPRとインラインコード', 'open', '証跡を `<details>` に畳む\n\nCloses #1'],
    ['未マージで閉じたPRとテンプレートコメント', 'closed', '<!-- 対応Issueを書く -->\nCloses #1'],
  ];
  for (const [label, state, body] of cases) {
    await t.test(label, async () => {
      const data = fixture([
        { number: 1, fields: { status: 'In Progress', progress: 100 } },
        { number: 2, milestone: true, blockers: [1] },
      ]);
      data.pullPages[0].push(pullRequest(3, '先にマージされたPR\n\nCloses #1'), pullRequest(4, body, { state, mergedAt: null }));
      data.issuePages[0].push({ number: 3, pull_request: {} }, { number: 4, pull_request: {} });

      const output = await main(args, { run: fakeRun(data), now: () => now });
      assert.match(output, /## 着手できる 0件\n/);
      assert.match(output, /## 待っている 1件\n- #2 作業2/);
      assert.match(output, /## 受入などを待つ 1件\n- #1 作業1/);
    });
  }
});

test('親の前提とマイルストーン外の前提を引き継ぎ、仕様の決定、作業中、先の開始日を添える', async () => {
  const result = await report([
    { number: 10, blockers: [20] },
    { number: 11, parent: 10, milestone: true, fields: { status: 'In Progress' } },
    { number: 12, parent: 10, milestone: true, fields: { start: '2026-10-12' } },
    // 日程が出ない理由は、値の不正と、日付が扱える範囲を超える場合も示す。
    { number: 20, spec: true, fields: { estimate: 0 } },
    { number: 21, milestone: true, fields: { estimate: 1e12 } },
  ]);
  assert.deepEqual(lines(result.waiting), ['#11 作業11 | Claude | 前提: #20 | 作業中', '#12 作業12 | Claude | 前提: #20 | 開始日: 2026-10-12']);
  assert.deepEqual(lines(result.ready), ['#20 作業20 | Claude | 仕様の決定 | 日程なし: Estimateが不正 | マイルストーン外の前提', '#21 作業21 | Claude | 日程なし: 日付を計算できない']);
});

test('判定に必要な情報がない作業は、理由を付けて判断できないに分ける', async () => {
  const data = fixture([
    { number: 1, milestone: true, fields: null },
    { number: 2, milestone: true, fields: { status: null, progress: 101 } },
    { number: 3, milestone: true, fields: { status: 'Blocked' } },
    { number: 4, milestone: true, blockers: [5] },
    { number: 5, milestone: true, blockers: [4] },
    { number: 6, milestone: true, blockers: [url(7, external)] },
  ]);
  const prerequisite = { number: 7, url: url(7, external), title: '外部の作業', state: 'OPEN', updatedAt, parent: null,
    subIssues: connection([]), blockedBy: connection([]), projectItems: connection([]) };
  const snapshot = await scheduleSnapshot(data, { readIssue: async () => ({ data: { repository: { issue: prerequisite } } }) });
  const result = parallelWork(snapshot, options);
  assert.deepEqual(lines(result.unknown), [
    '#1 作業1 | 理由: 指定したProjectに未登録',
    '#2 作業2 | Claude | 理由: Status未設定、作業進捗率が0〜100の整数でない',
    '#3 作業3 | Claude | 理由: Status「Blocked」',
    '#4 作業4 | Claude | 理由: 前提が循環している',
    '#5 作業5 | Claude | 理由: 前提が循環している',
    'qa-external/other#7 外部の作業 | 理由: 対象repository外で、Projectの指定がない | マイルストーン外の前提',
  ]);
  assert.deepEqual(lines(result.waiting), ['#6 作業6 | Claude | 前提: qa-external/other#7']);
  assert.deepEqual(result.ready, []);
});

test('前提を確認しきれない作業は、着手できるに入れない', async () => {
  const data = fixture([
    { number: 1, milestone: true, blockers: [url(7, external)] },
    { number: 2, milestone: true, blockers: [url(8, external)] },
  ]);
  const readIssue = async key => ({ data: { repository: { issue: { number: Number(key.split('/').at(-1)), url: key, title: '外部の作業', state: 'OPEN',
    updatedAt, parent: null, subIssues: connection([]), blockedBy: connection([]), projectItems: connection([]) } } } });
  const snapshot = await scheduleSnapshot(data, { readIssue });
  const record = n => snapshot.planning.schedule.issues.find(i => i.key === url(n, external));
  record(7).children = { keys: [], totalCount: null, complete: false, problem: 'failed' };
  record(8).state = { value: null, problem: 'failed' };
  const result = parallelWork(snapshot, options);
  assert.deepEqual(lines(result.unknown), [
    '#1 作業1 | Claude | 理由: 前提を全件取得できていない',
    '#2 作業2 | Claude | 理由: 前提qa-external/other#8の完了を判定できない',
    'qa-external/other#8 外部の作業 | 理由: Issueの開閉が未取得 | マイルストーン外の前提',
  ]);
  assert.deepEqual(result.ready, []);
});

test('閉じたマイルストーンは区分を出さず、指定の誤りと取得の失敗は理由を示す', async () => {
  const closed = await report([{ number: 1, milestone: true, closed: true }], { milestoneState: 'closed', dueOn: null });
  assert.match(formatParallelWork(closed), /^- ゴール: 目標の親Issueなし\n- 期日: 未設定/);
  assert.match(formatParallelWork(closed), /このマイルストーンは閉じています。$/);
  const snapshot = await scheduleSnapshot(fixture([{ number: 1, milestone: true }]));
  assert.throws(() => parallelWork(snapshot, { ...options, projectId: 'other' }), /指定できるProject: P1（開発）/);
  assert.throws(() => parallelWork(snapshot, { ...options, milestone: 9 }), /開いているマイルストーン: 1（QA release）/);
  for (const wrong of [[], args.slice(0, 4), [...args.slice(0, 5), 'R5'], ['--repo', 'a/b,c/d', ...args.slice(2)]]) {
    await assert.rejects(main(wrong, { run: async () => assert.fail('取得しない') }), /使い方/);
  }
  const failure = await main(args, { run: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); } }).catch(errorMessage);
  assert.equal(failure, 'GitHubから取得できませんでした（gh_unavailable）。');
  assert.equal(errorMessage(new Error('指定の誤り')), '指定の誤り');
  assert.equal(errorMessage(new RefreshError('rate_limited', now)), 'GitHubから取得できませんでした（rate_limited、再開: 2026-10-05T00:00:00.000Z）。');
});

test('JSONは同じsnapshotのガントの完了位置・下限・クリティカルパスと、着手できるIssueを返す', async () => {
  const data = fixture([
    { number: 1 },
    { number: 2, milestone: true, fields: { estimate: 0.5 } },
    { number: 3, milestone: true, blockers: [1, 2] },
    { number: 4, fields: { estimate: null } },
  ], { dueOn: '2026-10-05T00:00:00Z' });
  const line = await ganttSummary(args, { run: fakeRun(data), now: () => now });
  assert.doesNotMatch(line, /[\r\n]/);
  const snapshot = await scheduleSnapshot(data);
  const { result } = releaseGanttModel(snapshot, { selectedProjectId: options.projectId, baseDate: options.baseDate });
  const milestone = result.milestones[0];
  const ref = key => key.replace(repo + '/issues/', 'qa-local/board#');
  assert.deepEqual(JSON.parse(line), {
    fetchedAt: new Date(now).toISOString(),
    dueDate: milestone.dueDate,
    completionForecast: {
      state: 'calculated', dependencyFinish: milestone.finish,
      minimumWorkdays: milestone.completionBounds.bound.days, overdueWorkdays: milestone.completionBounds.overdue.days,
    },
    readyIssues: [
      { issue: 'qa-local/board#1', title: '#1 作業1', owner: 'Claude' },
      { issue: 'qa-local/board#2', title: '#2 作業2', owner: 'Claude' },
    ],
    criticalPath: {
      issues: milestone.criticalTaskKeys.map(ref),
      dependencies: result.edges.filter(edge => milestone.criticalEdgeIds.includes(edge.id)).map(edge => [ref(edge.from), ref(edge.to)]),
    },
    missingInformation: { schedule: [], workload: [], start: [] },
  });
});

test('JSONは日程・担当別の下限・着手可否の不足を返し、日程がないときにも着手候補を残す', async () => {
  const data = fixture([
    { number: 1, milestone: true, fields: { estimate: null } },
    { number: 2, milestone: true, fields: { status: null, owner: null } },
    { number: 3, milestone: true, blockers: [4] },
    { number: 4, milestone: true, blockers: [3] },
  ], { dueOn: null });
  const summary = JSON.parse(await ganttSummary(args, { run: fakeRun(data), now: () => now }));
  assert.equal(summary.dueDate, null);
  assert.deepEqual(summary.completionForecast, {
    state: 'incomplete', dependencyFinish: null, minimumWorkdays: 2, overdueWorkdays: null,
  });
  assert.deepEqual(summary.readyIssues, [{ issue: 'qa-local/board#1', title: '#1 作業1', owner: 'Claude' }]);
  assert.equal(summary.criticalPath, null);
  assert.deepEqual(summary.missingInformation, {
    schedule: [
      { target: 'qa-local/board#1', field: 'estimatePoints', code: 'missing-value' },
      { target: 'qa-local/board#3', field: 'blockedBy', code: 'dependency-cycle', issues: ['qa-local/board#3', 'qa-local/board#4'] },
      { target: 'qa-local/board/milestone/1', field: 'dueDate', code: 'missing-value' },
    ],
    workload: [
      { issue: 'qa-local/board#1', reasons: ['remaining-work-unknown'] },
      { issue: 'qa-local/board#2', reasons: ['owner-unknown'] },
    ],
    start: [
      { issue: 'qa-local/board#2', reasons: ['Status未設定'] },
      { issue: 'qa-local/board#3', reasons: ['前提が循環している'] },
      { issue: 'qa-local/board#4', reasons: ['前提が循環している'] },
    ],
  });
});

test('閉じたマイルストーンのJSONに着手候補と将来日程を含めず、指定不足に新しいコマンドの使い方を返す', async () => {
  const data = fixture([{ number: 1, milestone: true }], { milestoneState: 'closed' });
  const summary = JSON.parse(await ganttSummary(args, { run: fakeRun(data), now: () => now }));
  assert.deepEqual(summary.completionForecast, {
    state: 'excluded', dependencyFinish: null, minimumWorkdays: null, overdueWorkdays: null,
  });
  assert.deepEqual(summary.readyIssues, []);
  assert.equal(summary.criticalPath, null);
  assert.deepEqual(summary.missingInformation, { schedule: [], workload: [], start: [] });
  await assert.rejects(ganttSummary([], { run: async () => assert.fail('取得しない') }), /使い方: node scripts\/gantt-summary.mjs/);
});

test('Statusの英字の大小が違っても作業中と開始日待ちを区別する', async () => {
  const data = fixture([
    { number: 1, milestone: true, fields: { status: 'In progress' } },
    { number: 2, milestone: true, fields: { status: 'TODO', start: '2026-10-12' } },
  ]);
  const output = await main(args, { run: fakeRun(data), now: () => now });
  assert.match(output, /## 作業中 1件\n- #1 /);
  assert.match(output, /## 待っている 1件\n- #2 .*開始日: 2026-10-12/);
});
