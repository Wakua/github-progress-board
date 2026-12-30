import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { addDecision, addGoal, addTask, createWorkspaceStore, emptyWorkspace, registerProject, STORAGE_KEY, updateProject } from '../dist/workspace.mjs';
import { applyManualPlan, listManualPlan } from '../dist/manual-plan.mjs';
import { availableTasks, resolveDecision } from '../dist/engine.mjs';
import { createManualRelay } from '../server/manual-relay.mjs';

function fixture() {
  const initial = emptyWorkspace();
  for (const id of ['one','two']) {
    const {data} = registerProject(initial, {name:id}, () => id);
    addGoal(data, id, {title:'会場の準備'}, () => 'g');
    addTask(data, id, {title:'搬入', goalId:'g', status:'todo'}, () => 't');
  }
  const saved = new Map([[STORAGE_KEY, JSON.stringify(initial)]]);
  const storage = {getItem:k => saved.get(k) ?? null, setItem:(k,v) => saved.set(k,v)};
  const store = createWorkspaceStore(storage);
  const list = () => listManualPlan(store.snapshot(), 'two');
  const save = (...ops) => {
    let ids;
    store.transact(draft => { ids = applyManualPlan(draft, 'two', ops); });
    return ids;
  };
  return {initial, store, storage, save, list};
}

const range = {op:'period.add', title:'準備', startDate:'2028-02-28', endDate:'2028-03-01'};

test('枠のない明細の操作番号と項目だけを示し、他の作業・稼働・新規依頼の可否も保存しない', () => {
  const {save,store}=fixture();
  const [parentId]=save({op:'outcome.add',goalId:'g',title:'開場'});
  const task={op:'task.add',title:'準備',goalId:'g',owner:'甲'};
  const raw=store.raw();
  assert.throws(()=>save(task,{...task,owner:'乙'},
    {op:'activity.set',owner:'甲',state:'free'},
    {...task,parentId,estimateRole:'detail',coOwners:['乙']},
    {op:'intake.set',owner:'甲',state:'yes'},{...task,owner:'丙'}),
    {message:/^[^0-9]*4件目：estimateRole：同じ成果・担当者の見積枠が必要/});
  assert.deepEqual(store.raw(),raw);
  save({...task,parentId,estimateRole:'detail'},{...task,parentId,estimateRole:'budget'});
});

test('見積枠の移動・重複・担当解除を引き起こした操作を示し、同じ作業の別の更新は含めない', () => {
  const {save,store}=fixture();
  const [parentId]=save({op:'outcome.add',goalId:'g',title:'開場'});
  const task={op:'task.add',goalId:'g',parentId,owner:'甲',title:'準備',estimateRole:'budget'};
  const [id,other]=save(task,{...task,owner:'乙'},{...task,estimateRole:'detail'});
  const raw=store.raw();
  for (const [change,expected] of [
    [{parentId:'g'},/^[^0-9]*2件目：parentId：同じ成果・担当者の見積枠が必要/],
    [{owner:'乙'},/^[^0-9]*2件目：owner：同じ成果に同じ担当者の見積枠/],
    [{owner:null},/^[^0-9]*2件目：owner：見積枠と明細には担当者/],
    [{owner:'丙'},/^[^0-9]*2件目：owner：同じ成果・担当者の見積枠が必要/]
  ]) {
    assert.throws(()=>save({op:'task.update',id:'t',owner:'甲'},
      {op:'task.update',id,...change},{op:'task.update',id,title:'変更'},
      {op:'task.update',id:other,owner:'乙'}),{message:expected});
    assert.deepEqual(store.raw(),raw);
  }
});

test('主担当と共同担当が重なる変更を特定し、失敗前の稼働と新規依頼の可否を保つ', () => {
  const {save,store}=fixture();
  save({op:'task.update',id:'t',owner:'甲',coOwners:['乙']},
    {op:'activity.set',owner:'甲',state:'free'},{op:'intake.set',owner:'甲',state:'yes'});
  const raw=store.raw();
  const change={op:'task.update',id:'t',owner:'乙'};
  assert.throws(()=>save({op:'task.add',goalId:'g',title:'準備',owner:'丙'},change,
    {op:'intake.set',owner:'丙',state:'no'},{...change,title:'変更'}),
    {message:/^[^0-9]*2件目：owner：同じ担当者が複数回/});
  assert.deepEqual(store.raw(),raw);
  save(change,{op:'task.update',id:'t',coOwners:['甲']});
});

test('期間の開始日だけを変更して終了日を過ぎた場合、変更した日付を示す', () => {
  const {save,store}=fixture();
  const [id]=save(range);
  const raw=store.raw();
  assert.throws(()=>save({op:'period.update',id,startDate:'2028-03-02'}),
    {message:/^[^0-9]*1件目：startDate：終了日は開始日以降/});
  assert.deepEqual(store.raw(),raw);
});

test('目標名を更新し、目標IDまたは名前に誤りがあれば一括で取り消す', async () => {
  const {save,store,list}=fixture();
  const op={op:'goal.update',id:'g',title:' 設営 '};
  assert.deepEqual(save(op),['g']);
  assert.equal((await list()).goals[0].title,'設営');
  const raw=store.raw();
  assert.throws(()=>save(range,{...op,id:'missing'}),/2件目：id/);
  assert.throws(()=>save(range,{...op,title:' '}),/2件目：title/);
  assert.deepEqual(store.raw(),raw);
});

test('うるう日を含む期間、同日への変更、未割当への変更を作業期限に反映する', async () => {
  const {initial,store,save,list} = fixture();
  const [id] = save(range);
  assert.equal(store.snapshot().projects[1].data.iterations[0].durationDays,3);
  save({op:'task.update',id:'t',iterationId:id,owner:'担当A',estimatePoints:1.5});
  const assigned = await list();
  assert.equal(assigned.tasks[0].deadline,range.endDate);
  save({op:'period.update',id,endDate:range.startDate});
  const edited = await list();
  assert.notEqual(edited.revision,assigned.revision);
  assert.deepEqual(edited.tasks[0],{...assigned.tasks[0], deadline:range.startDate});
  assert.match(store.snapshot().projects[1].data.history[0].text,/2028-03-01 → 2028-02-28/);
  save({op:'task.update',id:'t',iterationId:null,owner:null});
  assert.equal((await list()).tasks[0].deadline,null);
  assert.deepEqual(store.snapshot().projects[0],initial.projects[0]);
});

test('0ptの作業中も1件に数え、保存後の見積合計と完了分を維持する', async () => {
  const {save,list,store,storage,initial} = fixture();
  const [iterationId] = save(range);
  const task = {op:'task.add',goalId:'g',iterationId,status:'todo'};
  save({op:'task.update',id:'t',estimatePoints:0.25,iterationId,criteria:['確認']},
    {op:'progress.set',id:'t',status:'active'},
    {op:'progress.set',id:'t',criterion:0,checked:true,status:'review'},
    {op:'progress.set',id:'t',status:'done'},
    ...[1,1,1,1,1,1,1.75].map((estimatePoints,i)=>({...task,title:'展示 '+i,estimatePoints})));
  const before = (await list()).goals[0].progress;
  assert.equal(before.total,8);
  const [id] = save({...task,title:'配置の自動点検',owner:'Codex',estimatePoints:0,criteria:['配置を確認']});
  store.transact(workspace=>updateProject(workspace,'two',data=>{
    data.tasks.find(t=>t.id===id).deps=['t'];
  }));
  save({op:'progress.set',id,status:'active'});
  const reload = () => createWorkspaceStore(storage).snapshot();
  const saved = reload();
  const entry = await listManualPlan(saved,'two');
  assert.deepEqual(entry.goals[0].progress,{...before,total:9});
  assert.deepEqual(entry.goals[0].progress,{total:9,complete:1,missingEstimates:0,totalPoints:8,completePoints:0.25,percent:3});
  const zero = entry.tasks.find(t=>t.id===id);
  assert.deepEqual([zero.estimatePoints,zero.status,zero.owner,zero.deadline],[0,'active','Codex',range.endDate]);
  const original = saved.projects[1].data.tasks.find(t=>t.id===id);
  assert.deepEqual(original.deps,['t']);
  assert.deepEqual(original.criteria,[{text:'配置を確認',checked:false}]);
  save({op:'task.update',id,estimatePoints:null});
  assert.deepEqual(reload().projects[1].data.tasks.find(t=>t.id===id),{...original,estimatePoints:null});
  assert.equal((await list()).goals[0].progress.missingEstimates,1);
  save({op:'task.update',id,estimatePoints:0});
  assert.deepEqual(reload().projects[1].data.tasks.find(t=>t.id===id),original);
  assert.deepEqual(reload().projects[0],initial.projects[0]);
});

test('全件0ptなら完了件数を残し、未入力にも100%にもならない', async () => {
  const {save,list} = fixture();
  save({op:'task.update',id:'t',estimatePoints:0,criteria:['確認']});
  const progress = async () => (await list()).goals[0].progress;
  const expected = {total:1,complete:0,missingEstimates:0,totalPoints:0,completePoints:0,percent:null};
  assert.deepEqual(await progress(),expected);
  save({op:'progress.set',id:'t',status:'active'},
    {op:'progress.set',id:'t',criterion:0,checked:true,status:'review'},
    {op:'progress.set',id:'t',status:'done'});
  assert.deepEqual(await progress(),{...expected,complete:1});
  save({op:'task.update',id:'t',estimatePoints:0.5},
    {op:'task.add',goalId:'g',title:'確認待ちの作業',estimatePoints:0});
  assert.equal((await progress()).percent,99);
});

test('前提作業は同じプロジェクトの作業IDで指定し、更新時の省略で維持、空配列で解除する', async () => {
  const {save,list,storage,store,initial}=fixture();
  const [goalId,iterationId]=save({op:'goal.add',title:'開場'},range);
  const [a,b]=save({op:'task.add',goalId,title:'受付',deps:['t'],iterationId},
    {op:'task.add',goalId,title:'案内',estimatePoints:0});
  const task=async id=>(await list()).tasks.find(t=>t.id===id);
  assert.deepEqual((await task(a)).deps,['t']);
  assert.deepEqual((await task(b)).deps,[]);
  save({op:'task.update',id:a,deps:['t',b]},{op:'task.update',id:a,owner:'担当A'});
  const copy=createWorkspaceStore(storage).snapshot();
  const saved=(await listManualPlan(copy,'two')).tasks.find(t=>t.id===a);
  assert.deepEqual(saved.deps,['t',b]);
  assert.equal(saved.deadline,range.endDate);
  assert.deepEqual(copy.projects[0],initial.projects[0]);
  save({op:'task.update',id:a,deps:[b]});
  assert.deepEqual((await task(a)).deps,[b]);
  save({op:'task.update',id:a,deps:[]});
  assert.deepEqual(await task(a),{...saved,deps:[]});
  assert.equal(store.snapshot().projects[1].data.history[0].text,'受付：前提作業を更新');
});

test('前提作業が未登録、重複、自分自身、循環なら操作番号とdepsを示して全件取り消す', async()=>{
  const {save,list,store,storage}=fixture();
  const [a]=save({op:'task.add',goalId:'g',title:'組み立て',deps:['t']});
  const [b]=save({op:'task.add',goalId:'g',title:'点検',deps:[a]});
  store.transact(w=>updateProject(w,'one',data=>addTask(data,'one',{goalId:'g',title:'別件'},()=>'other')));
  const before=await list();
  const raw=store.raw();
  for (const deps of [['other'],['g'],['t'],[null],[a,a],[b],'t',null]) {
    assert.throws(()=>save(range,{op:'task.update',id:'t',deps}),/2件目.*deps/);
    assert.deepEqual(store.raw(),raw);
    assert.deepEqual(await listManualPlan(createWorkspaceStore(storage).snapshot(),'two'),before);
  }
  assert.throws(()=>save({op:'task.add',goalId:'g',title:'撤収',deps:['other']}),/1件目.*deps/);
});

test('操作上限の100件は保存し、101件目があれば1件目から保存しない',()=>{
  const {save,store}=fixture();
  const ops=Array.from({length:100},(_,i)=>({op:'task.update',id:'t',title:'設営'+i}));
  assert.equal(save(...ops).length,100);
  const raw=store.raw();
  assert.throws(()=>save(...ops,range),/101件目.*100操作/);
  assert.deepEqual(store.raw(),raw);
});

test('未対応の操作と項目を区別し、無効な入力は操作番号と項目を示して一括で取り消す', () => {
  const {initial,store,save} = fixture();
  for (const [op,expected] of [
    [{...range,startDate:'2027-02-29'},/startDate/], [{...range,endDate:'2028-02-27'},/endDate/],
    [{...range,endDate:''},/endDate/], [{...range,title:' '},/title/],
    [{...range,op:'period.update',id:'missing'},/id/],
    [{op:'task.add',title:'設置',goalId:'g',estimatePoints:-0.1},/estimatePoints/],
    [{op:'task.add',title:'設置',goalId:'missing'},/goalId/],
    [{op:'task.update',id:'t',projectId:'one'},/projectId.*未対応の項目/],
    [{op:'task.update',id:'t',estimatePoints:-1},/estimatePoints/],
    [{op:'progress.set',id:'t',status:'done'},/status/],
    [{op:'task.update',id:'t'},/変更する項目/], [{op:'period.update',id:'i'},/変更する項目/],
    [{op:'project.update'},/op.*未対応の操作/], [{op:'constructor'},/op.*未対応の操作/],
    [null,/op.*未対応の操作/]
  ]) {
    assert.throws(() => save({op:'goal.add',title:'追加されない'},op),new RegExp('2件目.*'+expected.source));
    assert.deepEqual(store.snapshot(),initial);
  }
});

test('作業は状態の省略時に未確認とし、未着手と明示した作業だけを着手候補にする', async () => {
  const {save,list,store} = fixture();
  const task = {op:'task.add',goalId:'g',title:'会場案内'};
  const ids = save(task,{...task,status:'unknown'},{...task,status:'todo'});
  const tasks = (await list()).tasks.filter(t=>ids.includes(t.id));
  assert.deepEqual(tasks.map(t=>t.status),['unknown','unknown','todo']);
  const available = availableTasks(store.snapshot().projects[1].data).map(t=>t.id);
  assert.deepEqual(available.filter(id=>ids.includes(id)),[ids[2]]);
  assert.throws(() => save({...task,status:'active'}),/登録時の状態/);
  assert.throws(() => save({op:'progress.set',id:ids[0],status:'active'}));
  save({op:'progress.set',id:ids[0],status:'todo'});
  assert.equal((await list()).tasks.find(t=>t.id===ids[0]).status,'todo');
});

test('判断作業の条件と進捗をCLIで上書きせず、画面での判断によってだけ元の待ちが解ける', async () => {
  const {save,list,store} = fixture();
  const edit = action => store.transact(draft => updateProject(draft,'two',action));
  edit(data => addDecision(data,'two','t',{title:'会場を決める',options:['東館','西館']}));
  const {id,decisionId} = (await list()).tasks.find(t=>t.decisionId);
  const [parentId] = save({op:'outcome.add',goalId:'g',title:'会場の決定'});
  save({op:'task.update',id,parentId,owner:'担当A',estimateRole:'budget',estimatePoints:0});
  const decision = (await list()).tasks.find(t=>t.id===id);
  assert.equal(decision.parentId,parentId);
  assert.equal(decision.estimateRole,'budget');
  assert.equal(decision.decisionId,decisionId);
  const original = store.snapshot();
  for (const attempt of [
    {op:'task.update',id,criteria:[]}, {op:'task.update',id,title:'別の判断'},
    {op:'task.update',id,deps:[]}, {op:'task.update',id:'t',deps:[]},
    {op:'progress.set',id,criterion:0,checked:true}, {op:'progress.set',id,status:'active'},
    {op:'progress.set',id,evidence:'仮'}
  ]) {
    assert.throws(()=>save({op:'task.update',id,owner:'担当A'},attempt),/判断作業/);
    assert.deepEqual(store.snapshot(),original);
  }
  assert.throws(()=>save({op:'progress.set',id:'t',status:'active'}),/前提/);
  edit(data=>resolveDecision(data,decisionId,'東館','搬入口が近い'));
  assert.throws(()=>save({op:'progress.set',id,status:'todo'}),/判断作業/);
  save({op:'progress.set',id:'t',status:'active'});
  assert.equal((await list()).tasks.find(t=>t.id===id).status,'done');
});

test('完了条件と確認待ちを経て完了し、再開時に確認を戻す', async () => {
  const {save,list} = fixture();
  const status = status => ({op:'progress.set',id:'t',status});
  save(status('active'));
  assert.throws(() => save(status('review')),/完了条件/);
  save({op:'task.update',id:'t',criteria:['搬入確認','片付け']});
  save({op:'progress.set',id:'t',criterion:0,checked:true});
  assert.equal((await list()).tasks[0].progress.percent,50);
  assert.throws(() => save(status('review')),/完了条件/);
  save({...status('review'),criterion:1,checked:true},status('done'));
  assert.equal((await list()).tasks[0].status,'done');
  assert.throws(() => save(status('active')), /1件目：status：完了済み/);
  assert.throws(() => save({op:'progress.set',id:'t',evidence:'確認済み'}), /1件目：evidence：完了済み/);
  save(status('todo'));
  assert.equal((await list()).tasks[0].progress.achieved,0);
});

test('別タブが保存したらCLIの変更を保存せず、再読込まで停止する', async () => {
  const {store,storage,save} = fixture();
  const other = createWorkspaceStore(storage);
  other.transact(draft => applyManualPlan(draft,'two',[range]));
  assert.throws(() => save({op:'goal.add',title:'競合'}),/別のタブ/);
  assert.equal(store.status().readOnly,true);
  assert.deepEqual(createWorkspaceStore(storage).snapshot(),other.snapshot());
});

test('接続許可以前、別のキー、別の送信元からの操作を拒否する', async t => {
  const relay = createManualRelay();
  const server = createServer((req,res) => relay(req,res,req.url,origin));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:'+server.address().port;
  const send = async (path,headers={},body='{}') => {
    const response = await fetch(origin+'/api/manual-plan/'+path,{method:'POST',body,
      headers:{'Content-Type':'application/json','X-Manual-Session':'a'.repeat(64),...headers}});
    await response.text();
    return response.status;
  };
  assert.equal(await send('command'),409);
  assert.equal(await send('command',{origin}),403);
  assert.equal(await send('command',{'X-Manual-Session':'invalid'}),403);
  assert.equal(await send('poll',{origin:'http://example.invalid'}),403);
  assert.equal(await send('result',{origin}),404);
  assert.equal(await send('command',{},'x'.repeat(131073)),413);
});
