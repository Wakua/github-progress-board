import test from 'node:test';
import assert from 'node:assert/strict';
import { addGoal, addTask, registerProject, emptyWorkspace, createWorkspaceStore, STORAGE_KEY, validateWorkspace } from '../dist/workspace.mjs';
import { applyManualPlan, listManualPlan } from '../dist/manual-plan.mjs';
import { manualGanttModel } from '../dist/manual-gantt.mjs';
import { axisFor } from '../dist/gantt-axis.mjs';
import { goalSchedule, releaseGoalGroups } from '../dist/gantt-groups.mjs';
import { planWorkspaceMigration } from '../dist/cloud-workspace.mjs';

const first = {op:'milestone.add',goalId:'g',title:'試演',date:'2028-02-29'};
function fixture() {
  const plan = emptyWorkspace();
  for (const id of ['one','two']) {
    const {data} = registerProject(plan,{name:id},()=>id);
    addGoal(data,id,{title:'準備'},()=> 'g');
    addGoal(data,id,{title:'本番'},()=> 'h');
    addTask(data,id,{title:'搬入',goalId:'g',estimatePoints:0},()=> 'a');
    const task = addTask(data,id,{title:'設置',goalId:'g',estimatePoints:1.25},()=> 'b');
    task.deps=['a'];
    task.owner='担当A';
    task.evidence='入力済み';
  }
  const storage = new Map([[STORAGE_KEY,JSON.stringify(plan)]]);
  const open = ()=>createWorkspaceStore({getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)});
  const store = open();
  function save(...ops) {
    let ids;
    store.transact(draft=>{ids=applyManualPlan(draft,'two',ops);});
    return ids;
  }
  return {store,open,save,plan};
}

test('既存計画は節目0件。作業の期限と独立して同日の節目を個別に編集する',async()=>{
  const {store,open,save,plan}=fixture();
  const original=await listManualPlan(plan,'two');
  assert.deepEqual(original.milestones,[]);
  const [a,b]=save(first,{...first,title:'搬出'});
  save({op:'milestone.update',id:b,title:'撤収',date:'2028-03-01'});
  const updated=await listManualPlan(open().snapshot(),'two');
  assert.deepEqual(updated.milestones,[{id:a,title:'試演',goalId:'g',date:first.date},{id:b,title:'撤収',goalId:'g',date:'2028-03-01'}]);
  assert.notEqual(updated.revision,original.revision);
  const copy=store.snapshot();
  delete copy.projects[1].data.milestones;
  assert.deepEqual(copy,plan);
  const [period]=save({op:'period.add',title:'設置',startDate:'2028-02-20',endDate:'2028-02-23'});
  save({op:'task.update',id:'b',iterationId:period},{op:'period.update',id:period,endDate:'2028-02-25'});
  const listed=await listManualPlan(store.snapshot(),'two');
  assert.deepEqual(listed.milestones,updated.milestones);
  assert.equal(listed.tasks[1].deadline,'2028-02-25');
});

test('不正な日付や目標、空の名前、他プロジェクトのIDで一括保存しない',()=>{
  const {store,save,plan}=fixture();
  const [id]=applyManualPlan(plan,'one',[first]);
  const before=store.snapshot();
  for (const op of [{...first,date:'2027-02-29'},{...first,date:null},{...first,date:'2028-2-9'},
    {...first,goalId:'a'},{...first,title:' '},{op:'milestone.update',id,date:first.date},
    {...first,projectId:'one'},{...first,title:'長'.repeat(101)}]) {
    assert.throws(()=>save(first,op));
    assert.deepEqual(store.snapshot(),before);
  }
  const mark=plan.projects[0].data.milestones[0];
  mark.projectId='two';
  assert.throws(()=>validateWorkspace(plan),/別プロジェクト/);
  mark.projectId='one';mark.id='a';
  assert.throws(()=>validateWorkspace(plan),/重複/);
});

test('作業のない目標も節目を表示し、軸を延ばしても作業数や目標の期間を変えない',()=>{
  const {store,save}=fixture();
  save({...first,goalId:'h'}, {...first,title:'遠い日',date:'9999-01-01'});
  const {input,result,milestone}=manualGanttModel(store.snapshot().projects[1].data,'2027-01-01');
  const groups=releaseGoalGroups(milestone,result.tasks,input.issues);
  assert.deepEqual(groups.map(g=>g.key),['local:g','local:h']);
  assert.equal(goalSchedule(groups[1]).total,0);
  assert.equal(goalSchedule(groups[0]).earliestFinish,null);
  assert.equal(milestone.taskKeys.length,2);
  assert.equal(milestone.checkpoints[1].inRange,false);
  for (const scale of ['day','week','month']) {
    const {end}=axisFor(result,milestone,scale);
    assert.ok(+end > Date.parse(first.date) && +end < Date.parse('2029-01-01'));
  }
});

test('先に登録した目標に節目しかなくても、作業のある目標より先に表示する',()=>{
  const {store,save}=fixture();
  save({...first,goalId:'h'});
  const data=store.snapshot().projects[1].data;
  data.goals.reverse();
  const {input,result,milestone}=manualGanttModel(data,'2027-01-01');
  const groups=releaseGoalGroups(milestone,result.tasks,input.issues);
  assert.deepEqual(groups.map(g=>g.key),['local:h','local:g']);
  assert.equal(goalSchedule(groups[0]).total,0);
});

test('中間マイルストーンを含むブラウザ保存の移行は、どの計画も変更する前に止める',()=>{
  const {save,store}=fixture();
  save(first);
  const incoming=store.snapshot(), current=emptyWorkspace(), before=structuredClone(incoming);
  assert.throws(()=>planWorkspaceMigration(current,incoming),/「two」に中間マイルストーン.*1件も移行しません/);
  assert.deepEqual(incoming,before);
  assert.deepEqual(current,emptyWorkspace());
  const existing=planWorkspaceMigration(incoming,incoming);
  assert.deepEqual(existing.skipped,['one','two']);
  assert.deepEqual(existing.added,[]);
  save({op:'outcome.add',goalId:'g',title:'会場設営'});
  assert.throws(()=>planWorkspaceMigration(current,store.snapshot()),/「two」に成果.*「two」に中間マイルストーン/);
  assert.deepEqual(current,emptyWorkspace());
});
