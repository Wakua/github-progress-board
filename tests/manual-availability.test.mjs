import test from 'node:test';
import assert from 'node:assert/strict';
import { registerProject, addGoal, emptyWorkspace, createWorkspaceStore, STORAGE_KEY, validateWorkspace } from '../dist/workspace.mjs';
import { checkManualReply } from '../dist/manual-session.mjs';
import { applyManualPlan, listManualPlan } from '../dist/manual-plan.mjs';
import { availability, assignmentWarnings } from '../dist/manual-availability.mjs';
import { manualGanttModel } from '../dist/manual-gantt.mjs';
import { planWorkspaceMigration } from '../dist/cloud-workspace.mjs';
import { iterationWork, todayInTokyo, myWork } from '../dist/engine.mjs';

function fixture() {
  const initial=emptyWorkspace();
  for (const id of ['p','elsewhere']) {
    const project=registerProject(initial,{name:id},()=>id);
    addGoal(project.data,id,{title:'開場'},()=> 'g');
  }
  const saved=new Map([[STORAGE_KEY,JSON.stringify(initial)]]);
  const open=()=>createWorkspaceStore({getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v)});
  const store=open();
  function save(...ops) {
    let ids;
    store.transact(w=>{ ids=applyManualPlan(w,'p',ops); });
    return ids;
  }
  const [first,last]=save(
    {op:'period.add',title:'前半',startDate:'2027-01-01',endDate:'2027-01-05'},
    {op:'period.add',title:'後半',startDate:'2027-01-05',endDate:'2027-01-09'});
  const [a,b]=save(
    {op:'task.add',title:'搬入',owner:'甲',status:'todo',goalId:'g',estimatePoints:3,iterationId:first},
    {op:'task.add',title:'配信',owner:'乙',status:'todo',goalId:'g',estimatePoints:0,iterationId:last});
  const read=()=>listManualPlan(open().snapshot(),'p');
  return {a,b,first,last,initial,open,store,save,read,saved,data:()=>store.snapshot().projects[0].data};
}
const activity=(owner,state,taskId)=>({op:'activity.set',owner,state,taskId});

test('旧計画の稼働は不明。共同担当に同じ作業を示し、件数・0pt・実績・見積を維持する',async()=>{
  const {a,b,save,read,initial,store,data}=fixture();
  const old=await read();
  assert.deepEqual(old.availability.map(p=>p.state),['unknown','unknown']);
  save({op:'task.update',id:a,coOwners:[' 乙 ','丙']},activity('甲','working',a),activity('乙','working',a),activity('丙','waiting',a));
  const updated=await read();
  assert.deepEqual(updated.goals,old.goals);
  assert.equal(updated.tasks[1].estimatePoints,0);
  assert.deepEqual(updated.availability.map(p=>[p.state,p.taskIds]),[['working',[a]],['working',[a]],['waiting',[a]]]);
  assert.deepEqual(store.snapshot().projects[1],initial.projects[1]);
  assert.deepEqual(updated.assignmentWarnings,[{owner:'乙',taskIds:[a,b],reason:'overlap',start:'2027-01-05',end:'2027-01-05'}]);
  assert.equal(manualGanttModel(data(),todayInTokyo()).result.tasks.length,2);
  assert.ok(myWork(data(),'丙','2027-01-02').sections.some(s=>s.tasks.some(x=>x.task.id===a)));
  save({op:'task.update',id:a,coOwners:[]});
  assert.deepEqual((await read()).availability.map(p=>p.owner),['甲','乙']);
  assert.equal((await read()).availability[1].state,'unknown');
  assert.deepEqual(assignmentWarnings(data()),[]);
});

test('空きは明示入力のみ。日をまたぐ場合、割当や期間の変更で以前の空きを使わない',async()=>{
  const {a,save,read,data,first}=fixture();
  save(activity('甲','free'));
  assert.equal((await read()).availability[0].state,'free');
  assert.equal(availability(data(),'2040-01-01')[0].state,'unknown');
  save({op:'period.update',id:first,endDate:'2027-01-04'});
  assert.equal((await read()).availability[0].state,'unknown');
  save(activity('甲','free'),{op:'task.update',id:a,coOwners:['乙']});
  assert.equal((await read()).availability[1].state,'unknown');
  assert.deepEqual(assignmentWarnings(data()),[]);
  save({op:'progress.set',id:a,status:'active'});
  assert.deepEqual((await read()).availability.map(p=>p.state),['working','working']);
  assert.throws(()=>save(activity('乙','free')),/状態/);
  save(activity('乙','unknown'));
  assert.equal((await read()).availability[1].state,'unknown');
});

test('見積枠10ptと明細3ptの未分解は7pt。共同担当と共用作業を加算しない',async()=>{
  const {a,first,read,save,data}=fixture();
  const [outcome]=save({op:'outcome.add',goalId:'g',title:'搬入'});
  save({op:'task.add',title:'見積枠',owner:'甲',goalId:'g',parentId:outcome,estimateRole:'budget',estimatePoints:10,iterationId:first},
    {op:'task.update',id:a,parentId:outcome,estimateRole:'detail',coOwners:['乙']});
  const plan=await read();
  assert.equal(plan.goals[0].progress.totalPoints,10);
  assert.equal(plan.outcomes[0].owners.length,1);
  assert.equal(plan.outcomes[0].owners[0].unallocatedPoints,7);
  assert.equal(iterationWork(data(),first).remainingPoints,10);
});

test('共同担当の重複や持ち場違いは一括で拒否。不正な保存を読み込まない',()=>{
  const {a,b,save,store}=fixture();
  const before=store.snapshot();
  for (const op of [
    ...[['甲'],['乙','乙 '],[''],[null],['a\nb'],'乙',null].map(coOwners=>({op:'task.update',id:a,coOwners})),
    {op:'task.update',id:a,owner:null,coOwners:['乙']},
    activity('甲','working',b),activity('甲','free',a),activity('甲','bad'),activity('丁','free')
  ]) {
    assert.throws(()=>save({op:'task.update',id:b,title:'更新'},op));
    assert.deepEqual(store.snapshot(),before);
  }
  const bad=structuredClone(before);
  bad.projects[0].data.tasks[0].coOwners=['甲'];
  assert.throws(()=>validateWorkspace(bad));
});

test('期間が欠けた共同作業は両者とも重複未確認として返す。クラウド移行は全件を保つ',async()=>{
  const {save,read,store,data}=fixture();
  const [id]=save({op:'task.add',goalId:'g',title:'片付け',owner:'乙',coOwners:['甲']});
  assert.deepEqual((await read()).assignmentWarnings,['乙','甲'].map(owner=>({owner,taskIds:[id],reason:'undated'})));
  assert.deepEqual(manualGanttModel(data(),todayInTokyo()).result.overlapUnchecked,
    [{key:'local:'+id,reasons:['schedule-unknown']}]);
  const local=store.snapshot(),copy=structuredClone(local);
  assert.throws(()=>planWorkspaceMigration(emptyWorkspace(),local),/共同担当.*1件も移行しません/);
  assert.deepEqual(local,copy);
});

test('一括更新でも割当を変えた時点で当日の記録が消え、割当後の記録は残る',async()=>{
  const {a,b,save,read}=fixture();
  save(activity('甲','free'),{op:'task.add',goalId:'g',owner:'甲',title:'追加'});
  assert.equal((await read()).availability[0].recordedAt,null);
  save({op:'task.update',id:b,coOwners:['甲']},activity('甲','working',a));
  assert.equal((await read()).availability[0].state,'working');
  assert.throws(()=>save({op:'task.update',id:b,owner:null}),/主担当/);
  save({op:'task.update',id:b,owner:null,coOwners:[]});
  assert.equal((await read()).availability[0].state,'unknown');
});

test('旧版が作業だけ更新した場合、保存原文はそのままで矛盾する稼働だけを除く',()=>{
  const {save,open,saved,store}=fixture();
  save(activity('甲','free'),activity('乙','unknown'));
  const stale=store.snapshot();
  stale.projects[0].data.tasks[0].status='active';
  assert.throws(()=>validateWorkspace(stale),/作業中/);
  const raw=JSON.stringify(stale);
  saved.set(STORAGE_KEY,raw);
  const restored=open();
  assert.equal(restored.status().readOnly,false);
  assert.deepEqual(availability(restored.snapshot().projects[0].data).map(a=>a.state),['working','unknown']);
  assert.equal(saved.get(STORAGE_KEY),raw);
  stale.projects[0].data.activities[0].state='bad';
  saved.set(STORAGE_KEY,JSON.stringify(stale));
  assert.equal(open().status().readOnly,true);
});

test('同期間100件の重複警告を返し、中継できない大きさは保存前に検出する',()=>{
  const {data}=fixture(),plan=data();
  plan.tasks=Array.from({length:100},(_,i)=>({...plan.tasks[0],id:String(i)}));
  const warnings=assignmentWarnings(plan);
  assert.equal(checkManualReply({assignmentWarnings:warnings}).assignmentWarnings.length,4950);
  assert.throws(()=>checkManualReply({text:'あ'.repeat(5600000)}),/大きすぎます/);
});

const intake=(owner,state)=>({op:'intake.set',owner,state});

test('新規依頼の可否を稼働と別に保存し、主担当も共同担当も作業の選択を求めない',async()=>{
  const {a,save,read,data}=fixture();
  save({op:'task.update',id:a,coOwners:['乙']},activity('乙','waiting',a),activity('甲','working',a));
  const before=data();
  save(intake('乙','yes'),intake('甲','no'));
  const {intake:answers,...rest}=data();
  assert.deepEqual(rest,before);
  assert.equal(answers.length,2);
  assert.deepEqual((await read()).availability.map(p=>[p.owner,p.state,p.intake.state,p.taskIds]),
    [['甲','working','no',[a]],['乙','waiting','yes',[a]]]);
  save(activity('乙','unknown'));
  assert.deepEqual(data().intake,answers);
  save(intake('乙','check'));
  const after=await read();
  assert.equal(after.availability[1].intake.state,'check');
  assert.ok(after.availability[1].intake.recordedAt);
});

test('未記録と日替わりは要確認。空きから依頼可を推測しない',async()=>{
  const {save,read,data}=fixture();
  save(activity('甲','free'));
  assert.deepEqual((await read()).availability[0].intake,{state:'check',recordedAt:null});
  save(intake('甲','yes'));
  const plan=data();
  plan.intake[0].recordedAt='2027-01-04T14:59:59Z';
  assert.equal(availability(plan,'2027-01-04')[0].intake.state,'yes');
  assert.deepEqual(availability(plan,'2027-01-05')[0].intake,{state:'check',recordedAt:null});
});

test('期間・作業状態・担当変更では該当する人の回答だけを失効させる',async()=>{
  const {a,b,save,first,read}=fixture();
  const states=async()=>Object.fromEntries((await read()).availability.map(p=>[p.owner,p.intake.state]));
  save(intake('甲','yes'),intake('乙','no'),{op:'period.update',id:first,endDate:'2027-01-04'});
  assert.deepEqual(await states(),{甲:'check',乙:'no'});
  save(intake('甲','yes'),{op:'progress.set',id:a,status:'active'});
  assert.deepEqual(await states(),{甲:'check',乙:'no'});
  save(intake('甲','yes'),{op:'task.update',id:b,coOwners:['甲']},{op:'task.update',id:b,coOwners:[]});
  assert.deepEqual(await states(),{甲:'check',乙:'no'});
  save({op:'task.update',id:a,coOwners:['乙']},intake('乙','yes'),intake('甲','no'));
  assert.deepEqual(await states(),{甲:'no',乙:'yes'});
  save({op:'task.update',id:a,owner:'乙',coOwners:['甲']});
  assert.deepEqual(await states(),{甲:'check',乙:'check'});
});

test('古いタブで変更された割当を読み込んでも以前の依頼可は使わない',()=>{
  const {save,store,saved,open}=fixture();
  save(intake('甲','yes'));
  const stale=store.snapshot();
  assert.throws(()=>planWorkspaceMigration(emptyWorkspace(),stale),/新規依頼.*1件も移行しません/);
  stale.projects[0].data.tasks[0].status='active';
  const raw=JSON.stringify(stale);
  saved.set(STORAGE_KEY,raw);
  const loaded=open();
  assert.equal(loaded.status().readOnly,false);
  assert.equal(availability(loaded.snapshot().projects[0].data)[0].intake.state,'check');
  assert.equal(saved.get(STORAGE_KEY),raw);
});

test('新規依頼に作業ID、未登録の担当、不正値を含む一括更新は保存しない',()=>{
  const {a,save,store}=fixture();
  const before=store.snapshot();
  for(const op of [{...intake('甲','yes'),taskId:a},intake('丙','yes'),intake('甲','working'),intake('乙',null)]) {
    assert.throws(()=>save(intake('乙','yes'),op));
    assert.deepEqual(store.snapshot(),before);
  }
});
