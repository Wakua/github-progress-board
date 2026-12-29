import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyWorkspace, registerProject, addGoal, addTask } from '../dist/workspace.mjs';
import { savePeriod } from '../dist/manual-period.mjs';
import { manualGanttModel } from '../dist/manual-gantt.mjs';
import { releaseGoalGroups } from '../dist/gantt-groups.mjs';
import { releaseDependencies } from '../dist/gantt-dependencies.mjs';
import { exportData } from '../dist/gantt-export-data.mjs';
import { calendarPosition } from '../dist/gantt-axis.mjs';

function setup() {
  const workspace = emptyWorkspace();
  registerProject(workspace, {name:'城跡公園の開園'});
  const {id,data} = workspace.projects[0];
  const goal = addGoal(data,id,{title:'開園準備'});
  const a = addTask(data,id,{title:'園内を点検する',goalId:goal.id});
  const b = addTask(data,id,{title:'開門する',goalId:goal.id});
  b.deps.push(a.id);
  return {id,data,a,b};
}

test('手動の作業はIssue番号・見積・割当期間がなくても目標の下に残り、前提をたどれる',()=>{
  const {data,a,b} = setup();
  const before = structuredClone(data);
  const {input,result,milestone} = manualGanttModel(data,'2027-04-01');
  const groups = releaseGoalGroups(milestone,result.tasks,input.issues);
  assert.equal(groups.length,1);
  const [first,last] = groups[0].children;
  assert.deepEqual([first.key,last.key],['local:'+a.id,'local:'+b.id]);
  const {edges} = releaseDependencies(input,result,milestone,groups);
  assert.deepEqual(edges.map(e=>[e.from,e.to]), [[first.key,last.key]]);
  assert.equal(first.task.earliestStart,null);
  assert.equal(first.task.period,'未割当');
  assert.equal(input.issues.find(i=>i.key===last.key).planning.workProgressPercent.value,null);
  assert.deepEqual(data,before);
});

test('作業の割当期間は両端を含む。日程を編集すると新しい期限を使い、未設定なら日程を作らない',()=>{
  const {id,data,a,b} = setup();
  const date = '2028-02-29';
  const period = savePeriod(data,id,{title:'現地',startDate:date,endDate:date},a.id);
  data.iterations.push({projectId:id,id:'blank',title:'仮',startDate:null,durationDays:null});
  b.iterationId='blank';
  const [first,second] = manualGanttModel(data,date).result.tasks;
  assert.equal(calendarPosition(first.earliestFinish)-calendarPosition(first.earliestStart),86400000);
  assert.equal(second.earliestFinish,null);
  assert.equal(second.period,'期間未設定');
  savePeriod(data,id,{id:period,title:'現地',startDate:date,endDate:'2028-03-01'});
  assert.equal(manualGanttModel(data,date).result.tasks[0].earliestFinish.date,'2028-03-01');
});

test('手動ガントのHTML用データに作業の証拠や履歴を含めない',()=>{
  const {data,a} = setup();
  a.evidence='証拠の原文';
  data.history.push({text:'過去の入力'});
  const {input,result,milestone} = manualGanttModel(data,'2027-03-01');
  const groups = releaseGoalGroups(milestone,result.tasks,input.issues);
  const output = exportData(input,result,milestone,{groups,tasksByKey:new Map(),fold:{parents:new Set()}});
  assert.equal(output.input.issues.length,3);
  assert.equal(output.milestone.manual,true);
  assert.doesNotMatch(JSON.stringify(output),/証拠の原文|過去の入力/);
});
