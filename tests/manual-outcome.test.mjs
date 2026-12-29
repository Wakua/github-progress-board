import test from 'node:test';
import assert from 'node:assert/strict';
import { addGoal, addTask, createWorkspaceStore, emptyWorkspace, registerProject, STORAGE_KEY } from '../dist/workspace.mjs';
import { applyManualPlan, listManualPlan } from '../dist/manual-plan.mjs';
import { addOutcome, budgetBreakdown, outcomeOwners } from '../dist/manual-outcome.mjs';
import { iterationWork, workloadForTasks } from '../dist/engine.mjs';

function setup() {
  const workspace = emptyWorkspace();
  const other = registerProject(workspace,{name:'別会場'},()=> 'other');
  addGoal(other.data,other.id,{title:'開場準備'},()=> 'g');
  addOutcome(other.data, other.id, {goalId:'g', title:'屋外展示'},()=> 'foreign');
  const {data,id} = registerProject(workspace,{name:'展示会'},()=> 'p');
  addGoal(data,id,{title:'開場準備'},()=> 'g');
  addGoal(data,id,{title:'開場後'},()=> 'h');
  data.iterations.push({id:'period',projectId:id,title:'初日',startDate:'2027-01-01',durationDays:1});
  const task = (key,owner,estimatePoints,deps=[]) => {
    const row = addTask(data,id,{goalId:'g',title:key,status:'todo'},()=>key);
    Object.assign(row,{owner,estimatePoints,deps,iterationId:'period'});
    return row;
  };
  Object.assign(task('budget','担当A',10),{status:'done',criteria:[{text:'確認',checked:true}],evidence:'枠作業の実績'});
  task('shared','担当A',3);
  task('auto','自動処理',2,['shared']);
  task('otherTask','担当B',1,['shared']);
  const saved = new Map([[STORAGE_KEY,JSON.stringify(workspace)]]);
  const storage = {getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v)};
  const store = createWorkspaceStore(storage);
  function save(...ops) {
    let ids;
    store.transact(w=>{ ids=applyManualPlan(w,id,ops); });
    return ids;
  }
  const [a,b] = save({op:'outcome.add',goalId:'g',title:'会場設営'},{op:'outcome.add',goalId:'h',title:'入場案内'});
  save({op:'task.update',id:'budget',parentId:a,estimateRole:'budget'},
    {op:'task.update',id:'shared',parentId:a,estimateRole:'detail'},
    {op:'task.update',id:'auto',parentId:a});
  return {a,b,store,save,storage,workspace,read:()=>listManualPlan(store.snapshot(),id)};
}

test('見積枠の未分解分を残し、完了した枠の実績は明細に配分しない。共用作業は1件だけ数える',async()=>{
  const {read,storage,workspace} = setup();
  const plan = await read();
  const outcome = plan.outcomes[0];
  assert.deepEqual(outcome.owners,[
    {owner:'担当A',budgetId:'budget',budgetPoints:10,detailPoints:3,unallocatedPoints:7,excessPoints:0,totalPoints:10},
    {owner:'自動処理',totalPoints:2}
  ]);
  assert.equal(plan.goals[0].progress.totalPoints,13);
  assert.equal(plan.goals[0].progress.completePoints,0);
  assert.equal(plan.goals[0].progress.total,4);
  assert.equal(plan.tasks[1].evidence,'');
  assert.equal(plan.tasks[0].evidence,'枠作業の実績');
  const reloaded = createWorkspaceStore(storage).snapshot();
  assert.deepEqual(reloaded.projects[0],workspace.projects[0]);
  const {data} = reloaded.projects[1];
  assert.equal(iterationWork(data,'period').remainingPoints,13);
  assert.deepEqual(workloadForTasks(data,data.tasks).map(r=>[r.owner,r.points]),[['担当A',10],['自動処理',2],['担当B',1]]);
  assert.deepEqual(await listManualPlan(reloaded,'p'),plan);
});

test('成果間と目標直下へ移動してもID、期間、実績、前提、担当、優先順を維持する。移動先の枠に自動では含めない',async()=>{
  const {save,read,b} = setup();
  const before = await read();
  save({op:'task.update',id:'auto',parentId:b},{op:'task.update',id:'shared',parentId:b});
  const changed = await read();
  assert.deepEqual(changed.tasks,before.tasks.map(t=>['shared','auto'].includes(t.id)
    ? {...t,parentId:b,goalId:'h',estimateRole:null}:t));
  assert.equal(changed.outcomes[0].owners[0].unallocatedPoints,10);
  save({op:'task.update',id:'shared',parentId:'g'});
  assert.deepEqual((await read()).tasks[1],{...before.tasks[1],parentId:'g',estimateRole:null});
});

test('枠と明細が別の期間でも未分解分だけを枠の期間に残す。未入力なら算出しない',async()=>{
  const {store,save,read} = setup();
  save({op:'task.update',id:'shared',iterationId:null});
  const work=()=>iterationWork(store.snapshot().projects[1].data,'period');
  assert.equal(work().remainingPoints,10);
  save({op:'task.update',id:'shared',estimatePoints:null});
  assert.equal(work().remainingPoints,null);
  assert.equal(work().progress.missingEstimates,1);
  const plan=await read();
  assert.equal(plan.goals[0].progress.missingEstimates,1);
  assert.equal(plan.outcomes[0].owners[0].unallocatedPoints,null);
  assert.equal(plan.outcomes[0].owners[0].totalPoints,null);
  assert.equal(plan.outcomes[0].owners[1].totalPoints,2);
});

test('枠を超えたら明細の合計を採り超過を示す。別担当の枠を同じ成果に設定できる',async()=>{
  const {a,save,read}=setup();
  save({op:'task.update',id:'shared',estimatePoints:10.25},
    {op:'task.update',id:'auto',estimateRole:'budget'},
    {op:'task.add',goalId:'g',parentId:a,title:'案内図の出力',owner:'自動処理',estimateRole:'detail',estimatePoints:0.5});
  const owners=(await read()).outcomes[0].owners;
  assert.deepEqual(owners.map(r=>[r.unallocatedPoints,r.excessPoints,r.totalPoints]),[[0,0.25,10.25],[1.5,0,2]]);
});

test('明細を完了するとその見積だけを完了分に加え、枠の未分解分と独立の作業は残す',async()=>{
  const {save,read}=setup();
  save({op:'task.update',id:'shared',criteria:['確保']},
    {op:'progress.set',id:'shared',status:'active',criterion:0,checked:true},
    {op:'progress.set',id:'shared',status:'review',evidence:'通路の確認'},
    {op:'progress.set',id:'shared',status:'done'});
  const plan=await read();
  assert.equal(plan.outcomes[0].progress.completePoints,3);
  assert.equal(plan.outcomes[0].progress.percent,25);
  assert.equal(plan.outcomes[0].owners[0].unallocatedPoints,7);
  assert.equal(plan.goals[0].progress.percent,23);
});

test('未入力の明細を含む期間は確認できる下限だけで超過を判定する', () => {
  const {a,save,store}=setup();
  const [id]=save({op:'task.add',goalId:'g',parentId:a,title:'受付',owner:'担当A',
    iterationId:'period',status:'todo',estimateRole:'detail'});
  const load=()=>{
    const {data}=store.snapshot().projects[1];
    return workloadForTasks(data,iterationWork(data,'period').tasks,{points:5,days:5,phase:'upcoming'})[0];
  };
  const row=load();
  assert.equal(row.points,null);
  assert.equal(row.missingEstimates,1);
  assert.equal(row.knownPoints,10);
  assert.deepEqual(row.load,{limit:5,days:5,phase:'upcoming',status:'over',excess:5,atLeast:true});
  assert.equal(row.unallocated.points,null);
  save({op:'task.update',id:'shared',estimatePoints:12});
  assert.equal(load().knownPoints,12);
  save({op:'task.update',id:'shared',estimatePoints:3,iterationId:null});
  assert.equal(load().knownPoints,7);
  save({op:'task.update',id:'shared',iterationId:'period'},{op:'task.update',id,iterationId:null});
  assert.equal(load().knownPoints,3);
  assert.equal(load().load.status,'unknown');
  save({op:'task.update',id,iterationId:'period',estimatePoints:0});
  assert.equal(load().points,10);
  assert.equal(load().load.atLeast,false);
});

test('完了した見積枠の未分解分は待ちに含めず、使い切れば残量から外す', () => {
  const {store,save}=setup();
  const load=()=>{
    const {data}=store.snapshot().projects[1];
    return workloadForTasks(data,data.tasks)[0];
  };
  const row=load();
  assert.equal(row.points,10);
  assert.equal(row.unallocated.points,7);
  assert.deepEqual(row.unallocated.tasks.map(t=>t.id),['budget']);
  assert.equal(row.ready.points,3);
  assert.equal(row.waiting.tasks.length,0);
  save({op:'task.update',id:'shared',estimatePoints:10});
  assert.equal(load().unallocated.tasks.length,0);
  assert.equal(load().points,10);
});

test('期間の未完了件数から完了した枠を除き、未分解分は残量にだけ加える', () => {
  const {store}=setup();
  const {data}=store.snapshot().projects[1];
  const period=()=>iterationWork(data,'period','g');
  const [,detail]=data.tasks;
  assert.ok(period().remainingTasks.includes(detail));
  assert.ok(!period().remainingTasks.some(t=>t.status==='done'));
  assert.equal(period().unallocatedCount,1);
  for (const task of data.tasks) task.status='done';
  assert.equal(period().remainingTasks.length,0);
  assert.equal(period().unallocatedCount,1);
  assert.equal(period().remainingPoints,7);
  detail.estimatePoints=10;
  assert.equal(period().unallocatedCount,0);
  assert.equal(period().remainingPoints,0);
});

test('0ptの明細が完了しても未分解分を減らさない',()=>{
  const {store}=setup();
  const {data}=store.snapshot().projects[1];
  const [budget,detail]=data.tasks;
  detail.status='done';
  detail.estimatePoints=0;
  assert.equal(budgetBreakdown(data,budget).unallocatedPoints,10);
  assert.equal(outcomeOwners(data,budget.parentId)[0].totalPoints,10);
});

test('別計画、存在しない親、担当違い、二重の枠、孤立する明細は一括で保存しない',()=>{
  const {save,store,b}=setup();
  const before=store.snapshot();
  for(const op of [
    {op:'outcome.add',goalId:b,title:'入れ子'},
    {op:'task.update',id:'shared',parentId:'foreign'},
    {op:'task.update',id:'shared',parentId:'auto'},
    {op:'task.update',id:'auto',estimateRole:'detail'},
    {op:'task.update',id:'shared',estimateRole:'budget'},
    {op:'task.update',id:'budget',parentId:b},
    {op:'task.update',id:'budget',owner:null},
    {op:'task.add',goalId:'g',parentId:b,title:'目標不一致'},
    {op:'task.update',id:'otherTask',estimateRole:'budget'}
  ]) {
    assert.throws(()=>save({op:'goal.add',title:'取消対象'},op));
    assert.deepEqual(store.snapshot(),before);
  }
});

test('別タブで所属を変更した後に古い計画を保存しない',async()=>{
  const {save,storage,read,b}=setup();
  const old=createWorkspaceStore(storage);
  save({op:'task.update',id:'shared',parentId:b});
  assert.throws(()=>old.transact(w=>applyManualPlan(w,'p',[{op:'task.update',id:'shared',parentId:'g'}])),/別のタブ/);
  assert.deepEqual(await listManualPlan(createWorkspaceStore(storage).snapshot(),'p'),await read());
});

test('保存した枠内の0ptは未分解を変えず、空欄なら担当の合計を不明にする', async () => {
  const {a, b, save, storage} = setup();
  const [id] = save(
    {op:'task.add', goalId:'g', parentId:a, title:'確認', owner:'担当A', status:'todo',
      estimateRole:'detail', estimatePoints:0, criteria:['照合']},
    {op:'task.add', goalId:'h', parentId:b, title:'点検', owner:'自動処理', estimatePoints:0}
  );
  const reload = () => listManualPlan(createWorkspaceStore(storage).snapshot(), 'p');
  save({op:'progress.set', id, status:'active', criterion:0, checked:true},
    {op:'progress.set', id, status:'review', evidence:'照合記録'},
    {op:'progress.set', id, status:'done'});
  const plan = await reload();
  const [mixed, zero] = plan.outcomes;
  assert.equal(mixed.owners[0].unallocatedPoints,7);
  assert.equal(mixed.owners[0].totalPoints,10);
  assert.equal(mixed.progress.completePoints,0);
  assert.equal(mixed.progress.missingEstimates,0);
  assert.equal(zero.progress.total,1);
  assert.equal(zero.progress.totalPoints,0);
  assert.equal(zero.progress.percent,null);
  save({op:'task.update', id, estimatePoints:null});
  const [unknown] = (await reload()).outcomes;
  assert.equal(unknown.progress.missingEstimates,1);
  assert.equal(unknown.owners[0].unallocatedPoints,null);
  assert.equal(unknown.owners[0].totalPoints,null);
  assert.equal(unknown.owners[1].totalPoints,2);
});
