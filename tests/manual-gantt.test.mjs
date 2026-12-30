import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyWorkspace, registerProject, addGoal, addTask } from '../dist/workspace.mjs';
import { savePeriod } from '../dist/manual-period.mjs';
import { manualGanttModel } from '../dist/manual-gantt.mjs';
import { goalSchedule, releaseGoalGroups } from '../dist/gantt-groups.mjs';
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

test('重なった期間と共同担当を作業の組ごとにまとめ、完了した作業を除く',()=>{
  for (const [startA,endA,startB,endB,kind] of [
    [1,3,3,5,'同日受渡'], [3,5,1,3,'同日受渡'], [1,3,3,3,'1日重複'],
    [3,3,3,3,'1日重複'], [1,5,3,3,'1日重複'], [1,4,3,5,'複数日'], [1,2,3,4,null],
  ]) {
    const {id,data,a,b} = setup();
    for (const [task,start,end] of [[a,startA,endA],[b,startB,endB]]) {
      task.owner = task===a ? '山田' : '小林';
      task.coOwners = task===a ? ['小林','林'] : ['山田'];
      task.estimatePoints = 0;
      task.iterationId = savePeriod(data,id,{title:task.title,startDate:'2027-01-0'+start,endDate:'2027-01-0'+end});
    }
    const overlaps = ()=>manualGanttModel(data,'2027-01-01').result.overlaps;
    assert.deepEqual(overlaps().map(w=>[w.kind,w.owners]),kind ? [[kind,['小林','山田']]] : []);
    a.status='done';
    assert.deepEqual(overlaps(),[]);
  }
});

test('完了済みの期間も目標に含め、残作業数と期間が分かる件数を分ける',()=>{
  const {id,data,a,b} = setup();
  a.status='done';
  a.iterationId=savePeriod(data,id,{title:'完了分',startDate:'2026-12-01',endDate:'2026-12-05'});
  const range=()=>{
    const {input,result,milestone}=manualGanttModel(data,'2026-12-20');
    const [goal]=releaseGoalGroups(milestone,result.tasks,input.issues);
    return goalSchedule(goal,{includeCompleted:true});
  };
  assert.equal(range().firstUnscheduled,'local:'+b.id);
  b.iterationId=savePeriod(data,id,{title:'残り',startDate:'2026-12-14',endDate:'2026-12-19'});
  assert.deepEqual([range().earliestStart.date,range().earliestFinish.date,range().scheduled,range().remaining],
    ['2026-12-01','2026-12-19',2,1]);
  b.status='done';
  assert.deepEqual([range().scheduled,range().remaining],[2,0]);
});

test('作業進捗率は有効な入力だけを使い、作業中や完了条件から推測しない',()=>{
  const {data,a}=setup();
  a.status='active';
  a.criteria=[{text:'確認',checked:true}];
  for(const value of [undefined,null,-1,'40',1.5,101,0,40,100]){
    a.workProgressPercent=value;
    const {input}=manualGanttModel(data,'2027-01-01');
    const progress=input.issues.find(item=>item.key==='local:'+a.id).planning.workProgressPercent;
    assert.equal(progress.value,[0,40,100].includes(value)?value:null);
  }
});
