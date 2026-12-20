import assert from 'node:assert/strict';
import test from 'node:test';
import { ganttSnapshot, repositoryUrl } from './gantt-fixture.mjs';
import { releaseGanttModel } from '../dist/release-gantt-model.mjs';
import { releasePlanGantt } from '../dist/release-plan-gantt.mjs';
import { issuePlanRelations } from '../dist/release-plan-relations.mjs';
import { validateSnapshot } from '../dist/github-snapshot.mjs';

test('Issue本文の計画上の関係だけを読み、例・引用・重複・自己参照を除く', () => {
  const body = [
    '## 作業', '- 受け渡し｜#99｜同名', '',
    '```markdown', '## 計画上の関係', '- 受け渡し｜#99｜例', '```', '',
    '## 計画上の関係', '', '> - 再利用｜#99｜引用', '<!--', '- 再利用｜#99｜コメント', '-->',
    '- 受け渡し｜#11｜採用した演奏', '- 受け渡し｜#11｜採用した演奏', '- 再利用｜#21｜自分自身',
    '- 再利用｜#10｜伴奏編集・保存機能', '- 受け渡し｜#9007199254740992｜不正な番号',
    '## 進行', '- 受け渡し｜#99｜別の節',
  ].join('\r\n');
  assert.deepEqual(issuePlanRelations(body,21), [
    {kind:'handoff',sourceNumber:11,name:'採用した演奏'},
    {kind:'reuse',sourceNumber:10,name:'伴奏編集・保存機能'},
  ]);
});

test('複数リリースの日程と関係を表示し、再利用は日程計算に入れない', () => {
  const snapshot = ganttSnapshot('audio-plan');
  const options = { selectedProjectId:'sample-project', baseDate:'2026-11-02' };
  const model = releaseGanttModel(snapshot, options);
  const key = number => repositoryUrl + '/issues/' + number;
  const task = number => model.result.tasks.find(item => item.key === key(number));
  assert.equal(task(31).earliestStart.date, '2026-11-02');
  assert.equal(task(32).earliestStart.date, '2026-11-10');
  assert.equal(task(41).earliestStart.date, '2026-11-02');
  const all = releasePlanGantt(snapshot, model, new Set(model.input.milestones.map(item => item.key)));
  assert.ok(all.groups.some(goal => goal.key === key(350)), '関係のない目標も表示する');
  for (const release of model.result.milestones) {
    for (const target of release.targetTaskKeys) {
      const ownTiming = release.tasks.find(task => task.key === target);
      assert.deepEqual(all.milestone.tasks.find(task => task.key === target), ownTiming);
    }
  }
  assert.deepEqual([...all.relations.values()].map(({kind,sourceNumber,receiver,name}) => [kind,sourceNumber,receiver,name]), [
    ['handoff',11,key(21),'採用した演奏'], ['handoff',23,key(32),'採用音源と版'], ['reuse',10,key(41),'伴奏編集・保存機能'],
  ]);
  assert.deepEqual(all.byRow.get(key(300)), [[...all.relations.keys()][1]]);
  const onlyDelivery = releasePlanGantt(snapshot, model, new Set([repositoryUrl + '/milestone/3']));
  assert.deepEqual(onlyDelivery.milestone.targetTaskKeys,[key(31),key(32),key(35)]);
  assert.equal([...onlyDelivery.relations.values()][0].from.url,key(23));
  snapshot.planning.issues.find(issue=>issue.number===41).planRelations = [];
  assert.deepEqual(releaseGanttModel(snapshot,options).result,model.result);
  delete snapshot.planning.issues.find(issue=>issue.number===41).planRelations;
  validateSnapshot(snapshot);
  assert.equal(releasePlanGantt(snapshot,model,new Set([repositoryUrl + '/milestone/4'])).unobserved,1);
});

test('終了リリースの未完了作業には表示中の後続が必要とする日程だけを残す', () => {
  const snapshot = ganttSnapshot('audio-plan-closed');
  const model = releaseGanttModel(snapshot, {selectedProjectId:'sample-project',baseDate:'2026-11-02'});
  const composition = repositoryUrl+'/milestone/2';
  const delivery = repositoryUrl+'/milestone/3';
  const audio = repositoryUrl+'/issues/23';
  const audioTask = plan => plan.groups.find(goal => goal.key === repositoryUrl+'/issues/200')
    .children.find(goal => goal.key === repositoryUrl+'/issues/220')
    .children.find(child => child.key === audio).task;
  const onlyClosed = releasePlanGantt(snapshot,model,new Set([composition]));
  assert.ok(onlyClosed.closedWithoutSchedule.has(audio));
  assert.equal(audioTask(onlyClosed).earliestStart,undefined);

  const withSuccessor = releasePlanGantt(snapshot,model,new Set([composition,delivery]));
  assert.ok(!withSuccessor.closedWithoutSchedule.has(audio));
  assert.equal(audioTask(withSuccessor).earliestFinish.date,'2026-11-09');
  assert.ok(withSuccessor.milestone.taskKeys.includes(audio));
  assert.ok(!withSuccessor.milestone.tasks.some(task=>task.key===audio),'終了リリースの余裕は他のリリースから引かない');
});

test('参照先を取れない関係はIssue番号を残し、自己参照と未対応の種類は取り込まない', () => {
  const snapshot = ganttSnapshot('audio-plan');
  const item = snapshot.planning.issues.find(issue=>issue.number===41);
  item.planRelations[0].sourceNumber = 999;
  const model = releaseGanttModel(snapshot,{selectedProjectId:'sample-project',baseDate:'2026-11-02'});
  const overview = releasePlanGantt(snapshot,model,new Set([repositoryUrl+'/milestone/4']));
  assert.equal([...overview.relations.values()][0].from,undefined);
  item.planRelations[0].sourceNumber = item.number;
  assert.throws(()=>validateSnapshot(snapshot));
  item.planRelations[0].sourceNumber = 10;
  item.planRelations[0].kind = 'other';
  assert.throws(()=>validateSnapshot(snapshot));
});

test('選択外の終了リリースに属する再利用元は、日程なしの詳細からたどれる', () => {
  const snapshot = ganttSnapshot('audio-plan-closed');
  const model = releaseGanttModel(snapshot,{selectedProjectId:'sample-project',baseDate:'2026-11-02'});
  const overview = releasePlanGantt(snapshot,model,new Set([repositoryUrl+'/milestone/4']));
  const source = repositoryUrl+'/issues/10';
  assert.equal([...overview.relations.values()][0].from.url,source);
  assert.ok(!overview.milestone.targetTaskKeys.includes(source));
  assert.ok(overview.closedWithoutSchedule.has(source));
});
