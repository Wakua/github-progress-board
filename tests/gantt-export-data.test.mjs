import assert from 'node:assert/strict';
import test from 'node:test';
import { exportData } from '../dist/gantt-export-data.mjs';
import { filterGanttGroups, UNKNOWN_OWNER } from '../dist/gantt-filter-model.mjs';
import { releaseGanttModel } from '../dist/release-gantt-model.mjs';
import { releasePlanGantt } from '../dist/release-plan-gantt.mjs';
import { releaseGoalGroups } from '../dist/gantt-groups.mjs';
import { githubPlan } from '../dist/github-planning.mjs';
import { ganttSnapshot } from './gantt-fixture.mjs';

test('リリースと計算に必要な前提を渡し、無関係な作業を含めない', () => {
  const snapshot = ganttSnapshot('audio-plan');
  const key = number => snapshot.repositoryUrl + '/issues/' + number;
  const { input, result } = releaseGanttModel(snapshot, {
    selectedProjectId: 'sample-project', baseDate: '2026-11-02',
  });
  const milestone = result.milestones.find(item => item.key.endsWith('/3'));
  const groups = releaseGoalGroups(milestone, result.tasks, input.issues);
  const selected = githubPlan(snapshot).releases.find(release => release.number === 3);
  const tasksByKey = new Map(selected.tasks.map(task => [task.item.url.toLowerCase(), task]));
  const fold = { collapsed: true, parents: new Set([key(300), key(41)]) };

  const exported = exportData(input, result, milestone, { groups, tasksByKey, fold });
  assert.deepEqual(exported.options.fold, { collapsed: true, parents: [key(300)] });
  assert.deepEqual([...fold.parents], [key(300), key(41)]);
  assert.equal(exported.milestone.title, '音源納品');
  const issues = new Map(exported.input.issues.map(issue => [issue.key, issue]));
  for (const number of [11, 21, 23, 31, 32, 35]) assert.ok(issues.has(key(number)));
  assert.equal(issues.get(key(23)).planning.owner.value, 'サウンド担当');
  assert.deepEqual(issues.get(key(23)).projects, []);
  assert.ok(exported.result.edges.some(edge => edge.from === key(23) && edge.to === key(32)));
  assert.equal(issues.has(key(41)), false);
  assert.equal(exported.result.tasks.some(task => task.key === key(41)), false);
});

test('計画全体では、選んだリリースの受け渡しに必要な情報だけを関係に入れる', () => {
  const snapshot = ganttSnapshot('audio-plan');
  const model = releaseGanttModel(snapshot, {
    selectedProjectId: 'sample-project', baseDate: '2026-11-02',
  });
  const plan = releasePlanGantt(snapshot, model, new Set([snapshot.repositoryUrl + '/milestone/3']));
  const tasksByKey = new Map(githubPlan(snapshot).tasks.map(task => [task.item.url.toLowerCase(), task]));
  const exported = exportData(model.input, model.result, plan.milestone, {
    groups: plan.groups, plan, tasksByKey, fold: { parents: new Set() },
  });

  assert.equal(exported.input.issues.some(issue => issue.key.endsWith('/41')), false);
  const relations = exported.options.plan.relations.map(([, relation]) => relation);
  assert.deepEqual(relations.map(relation => relation.receiver), [snapshot.repositoryUrl + '/issues/32']);
  assert.deepEqual(relations[0].from, {
    number: 23,
    url: snapshot.repositoryUrl + '/issues/23',
    title: '採用音源と版を確定する',
  });
});

test('選んだ作業の先にある別リリースの後続を、2段先まで書き出す', () => {
  const snapshot = ganttSnapshot('audio-plan-cross-release');
  const key = number => snapshot.repositoryUrl + '/issues/' + number;
  const { input, result } = releaseGanttModel(snapshot, {
    selectedProjectId: 'sample-project', baseDate: '2026-11-02',
  });
  const milestone = result.milestones.find(item => item.key.endsWith('/4'));
  const groups = releaseGoalGroups(milestone, result.tasks, input.issues);
  const selected = githubPlan(snapshot).releases.find(release => release.number === 4);
  const tasksByKey = new Map(selected.tasks.map(task => [task.item.url.toLowerCase(), task]));
  const exported = exportData(input, result, milestone, {
    groups, tasksByKey, fold: { parents: new Set() },
  });
  assert.deepEqual(exported.milestone.taskKeys, [key(41)]);

  const issues = new Map(exported.input.issues.map(issue => [issue.key, issue]));
  for (const [number, name] of [[31, '出力テスト'], [35, '説明を書く']]) {
    const issue = issues.get(key(number));
    assert.equal(issue.title, '#' + number + ' ' + name);
    assert.equal(issue.planning.owner.value, name);
    assert.equal(issue.key, key(number));
  }
  const edges = exported.result.edges.map(edge => [edge.from, edge.to]);
  assert.ok(edges.some(([from, to]) => from === key(41) && to === key(31)));
  assert.ok(edges.some(([from, to]) => from === key(31) && to === key(35)));
  assert.equal(issues.has(key(32)), false);
});

for (const diagnosticNeedsOtherRelease of [false, true]) {
  const relation = diagnosticNeedsOtherRelease ? '前提' : '後続';
  test('診断から開けない別リリースの' + relation + 'と収録範囲外の親を保存しない', () => {
    const snapshot = ganttSnapshot('collapse');
    const key = number => snapshot.repositoryUrl + '/issues/' + number;
    const schedule = snapshot.planning.schedule.issues;
    const diagnosticKeys = [201, 202, 210, 301].map(key);
    for (const issue of schedule) {
      if (diagnosticKeys.includes(issue.key)) {
        issue.children = { keys: [], totalCount: 0, complete: false, problem: 'failed' };
      }
    }
    if (diagnosticNeedsOtherRelease) {
      const work = snapshot.items.find(issue => issue.number === 401);
      schedule.find(issue => issue.key === key(201)).blockedBy = {
        keys: [key(401)], totalCount: 1, complete: true, problem: null,
      };
      schedule.find(issue => issue.key === key(401)).blockedBy = {
        keys: [], totalCount: 0, complete: true, problem: null,
      };
      snapshot.planning.issues.find(issue => issue.number === 201).blockedBy = [
        { number: work.number, url: work.url, title: work.title, state: work.state, spec: false },
      ];
      snapshot.planning.issues.find(issue => issue.number === 401).blockedBy = [];
    }
    const { input, result } = releaseGanttModel(snapshot, {
      selectedProjectId: 'sample-project', baseDate: '2026-11-02',
    });
    const milestone = result.milestones.find(item => item.key.endsWith('/1'));
    const groups = releaseGoalGroups(milestone, result.tasks, input.issues);
    assert.deepEqual(milestone.taskKeys, []);
    assert.deepEqual(groups, []);
    const [prerequisite, successor] = diagnosticNeedsOtherRelease ? [401, 201] : [201, 401];
    assert.ok(input.issues.find(issue => issue.key === key(successor)).blockedBy.keys.includes(key(prerequisite)));
    assert.equal(input.issues.find(issue => issue.key === key(201)).parent.value, key(200));

    const fold = { collapsed: false, parents: new Set([key(200), key(300)]) };
    const exported = exportData(input, result, milestone, { groups, tasksByKey: new Map(), fold });
    assert.deepEqual(exported.options.fold, { collapsed: false, parents: [] });
    assert.deepEqual([...fold.parents], [key(200), key(300)]);
    assert.deepEqual(exported.input.issues.map(issue => issue.key).sort(), diagnosticKeys);
    assert.deepEqual(exported.result.diagnostics.map(item => item.key).sort(), diagnosticKeys);
    assert.deepEqual(exported.result.tasks, []);
    assert.deepEqual(exported.input.milestones.map(release => release.title), ['リリースA']);
    const payload = JSON.stringify(exported);
    assert.equal(payload.includes(key(401)), false, '別リリースの前提・後続のURLを含めない');
    assert.equal(payload.includes('稼働確認'), false);
    for (const parentNumber of [200, 300]) {
      assert.equal(payload.includes(key(parentNumber)), false, '収録範囲外の親のURLを含めない');
    }
  });
}

const leaf = key => ({ key, task: { key } });
const alpha = leaf('alpha');
const beta = leaf('beta');
const gamma = leaf('gamma');
const groups = [{ key: 'parent', children: [{ key: 'subgroup', children: [alpha, beta] }, gamma] }];
const issues = new Map([
  ['alpha', { title: 'Export HTML', planning: { owner: { value: 'Wakua' } } }],
  ['beta', { title: 'Export 日程', planning: { owner: { value: null } } }],
  ['gamma', { title: '確認', planning: { owner: { value: 'Wakua' } } }],
]);

test('作業名の部分一致で見つかった作業とその親だけを残す', () => {
  assert.deepEqual(filterGanttGroups(groups, issues, '  html  '), [
    { key: 'parent', children: [{ key: 'subgroup', children: [alpha] }] },
  ]);
  assert.equal(groups[0].children[0].children.length, 2);
});

test('作業名と担当を重ね、どちらかが不一致なら作業を除く', () => {
  assert.deepEqual(filterGanttGroups(groups, issues, 'export', 'Wakua'), [
    { key: 'parent', children: [{ key: 'subgroup', children: [alpha] }] },
  ]);
  assert.deepEqual(filterGanttGroups(groups, issues, '日程', 'Wakua'), []);
});

test('担当未定を選んだ場合は取得済みの担当が空欄の作業を残す', () => {
  assert.deepEqual(filterGanttGroups(groups, issues, '', null), [
    { key: 'parent', children: [{ key: 'subgroup', children: [beta] }] },
  ]);
});

test('担当未定と取得できない担当を区別し、未分類の工程を表示できる', () => {
  const rows = [
    ['unassigned', { value:null, problem:null }, { value:'検証', problem:null }],
    ['unfetched', { value:null, problem:'not-fetched' }, { value:null, problem:'forbidden' }],
    ['old', { value:'Codex', problem:null }, undefined],
    ['other', { value:'Codex', problem:null }, { value:'その他', problem:null }],
  ];
  const issues = new Map(rows.map(([key, owner, phase]) => [key, { title:key, planning:{ owner, phase } }]));
  const groups = rows.map(([key]) => ({ key, task:{} }));
  assert.deepEqual(filterGanttGroups(groups, issues, '', null).map(g => g.key), ['unassigned']);
  assert.deepEqual(filterGanttGroups(groups, issues, '', UNKNOWN_OWNER).map(g => g.key), ['unfetched']);
  assert.deepEqual(filterGanttGroups(groups, issues, '', undefined, new Set(['未分類'])).map(g => g.key), ['unfetched','old','other']);
});

test('検索と工程に一致した作業から、担当の異なる前提を循環があっても一度ずつ残す', () => {
  const makeIssue = (title, phase, owner) => ({
    title, planning: { phase: { value: phase, problem: null }, owner: { value: owner, problem: null } },
    children: { keys: [] }, completion: { value: 'not-done' },
  });
  const byKey = new Map([
    ['check', makeIssue('予約フローを検証する', '検証', 'Codex')],
    ['build', makeIssue('予約変更を実装する', '実装', 'Codex')],
    ['design', makeIssue('画面を設計する', '設計', 'Aki')],
    ['external', makeIssue('向こうの仕様を確かめる', '資料', 'Nao')],
    ['other', makeIssue('公開を準備する', '公開準備', 'Codex')],
  ]);
  const tree = [{ key: 'goal', children: ['check', 'build', 'design', 'other'].map(leaf) }];
  const dependencies = { incoming: new Map([
    ['check', new Set(['build'])],
    ['build', new Set(['design'])],
    ['design', new Set(['external'])],
    ['external', new Set(['build', 'unknown'])],
  ]), tasks: new Map() };
  const visible = filterGanttGroups(tree, byKey, ' フロー ', 'Codex', new Set(['検証']), dependencies);
  assert.deepEqual(visible[0].children.map(row => [row.key, !!row.prerequisite]), [
    ['check', false], ['build', true], ['design', true],
  ]);
  assert.deepEqual(visible[1], {
    key: 'external', task: { key: 'external', completion: { value: 'not-done' } }, prerequisite: true,
  });
  assert.deepEqual(filterGanttGroups(tree, byKey, '見つからない', 'Codex', new Set(['検証']), dependencies), []);
});
