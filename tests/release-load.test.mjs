import test from 'node:test';
import assert from 'node:assert/strict';
import {compareLoad} from '../dist/bugs/release-load-model.mjs';
import {fixture} from './support/release-schedule-fixture.mjs';

const at='2027-02-08T15:00';
const person={name:'鈴木',role:'兼任',available:4,other:1.25};
const task=(key,points,stage='fix',assignee='鈴木')=>({key,points,stage,assignee});

test('同じ修正は1回、再テストは組別、休暇控除後の上限から他の割当を一度だけ引く',()=>{
  const tasks=[task('r',1.25),task('r',1.25),task('p',4,'provide'),
    task('a',0.75,'retest'),task('b',1,'retest'),task('c',0,'retest',null)];
  const load=compareLoad(tasks,[person],at);
  assert.deepEqual([load.remaining.total,load.members[0].tasks.length,load.unassigned.length],[3,3,1]);
  assert.deepEqual([load.members[0].capacity,load.members[0].excess,load.over],[2.75,0.25,1]);
});

test('0ptと不明を区別し、分かる量が既に超過している場合に下限を残す',()=>{
  const testOne=(tasks,changes={},end=at)=>compareLoad(tasks,[{...person,...changes}],end).members[0];
  assert.equal(testOne([task('a',0)],{available:0,other:0}).margin,0);
  for (const field of ['available','other','role']) assert.equal(testOne([task('a',0)],{[field]:null}).margin,null);
  assert.equal(testOne([task('a',0)],{},null).capacity,null);
  assert.equal(testOne([task('a',null)]).margin,null);
  const lower=testOne([task('a',3)],{available:1,other:null});
  assert.deepEqual([lower.excess,lower.margin,lower.capacity],[2,null,null]);
  const row=testOne([task('a',3),task('b',null)]);
  assert.deepEqual([row.remaining.missing,row.excess,row.margin],[1,0.25,null]);
  assert.equal(testOne([task('a',1)],{role:'テスト'}).mismatch,true);
  assert.equal(testOne([task('a',0.1),task('b',0.2)],{available:0.3,other:0}).margin,0);
});

test('必須の残りに関係しない修正を除き、対象を戻せば同じ残ptを読める',async t=>{
  const {load,select,scope,units,schedule}=await setup(t);
  await schedule((await schedule()).items[0]);
  const saved=await load(changeFor(await load()));
  Object.assign(scope,select('rc1',[units[2]]));
  assert.deepEqual((await load()).tasks.map(x=>x.caseId),['TC-3']);
  Object.assign(scope,select('rc1',[]));
  assert.equal((await load()).tasks.length,0);
  Object.assign(scope,select());
  assert.deepEqual((await load()).tasks,saved.tasks);
});

async function setup(t) {
  const f=await fixture(t);
  async function send(endpoint,change) {
    const {planId,version,candidateBuild,revision}=f.scope;
    const url=f.origin+'/api/testing/release-'+endpoint+'?'+new URLSearchParams({planId,version,candidateBuild,revision});
    return fetch(url,{method:change?'PUT':'GET',headers:{Origin:f.origin,'X-Test-Client':'1','Content-Type':'application/json'},
      body:change?JSON.stringify(change):undefined});
  }
  async function ok(endpoint,change) {
    const r=await send(endpoint,change);
    assert.equal(r.status,200,await r.clone().text());
    return r.json();
  }
  const schedule=async(row,assignee=null,time=at)=>ok('schedule',row && {key:row.key,revision:row.revision,assignee,at:time});
  const load=change=>ok('load',change);
  return {...f,send,load,schedule};
}
const changeFor=(data,people=[person])=>({revision:data.revision,people,
  tasks:data.tasks.map(({key},i)=>({key,points:i===0?0:i===1?null:1.5}))});

test('候補版の公開予定変更で別期間の上限を使わず、予定・実績・作業ごとの残量を保全する',async t=>{
  const {store,bugs,load,schedule,send,select}=await setup(t);
  const before=await schedule();
  const first=await load();
  assert.equal(first.tasks.length,5);
  assert.equal((await send('load',changeFor(first))).status,400);
  await schedule(before.items[0]);
  await schedule(before.items.find(row=>row.stage==='fix'),person.name);
  assert.equal((await send('load',changeFor(first))).status,409);
  const unchanged=[await schedule(),store.loadPlans(),bugs.db.prepare('SELECT * FROM reports').all()];
  const change=changeFor(await load());
  await load(change);
  const saved=await load();
  assert.deepEqual(saved.people,[person]);
  await schedule(unchanged[0].items[0]);
  assert.deepEqual(await load(),saved);
  assert.deepEqual(saved.tasks.map(x=>x.points),[0,null,1.5,1.5,1.5]);
  assert.deepEqual([await schedule(),store.loadPlans(),bugs.db.prepare('SELECT * FROM reports').all()],unchanged);
  assert.equal((await send('load',change)).status,409);
  await schedule(unchanged[0].items[0],null,'2027-02-09T15:00');
  const next=await load();
  assert.deepEqual(next.people,[]);
  assert.deepEqual(next.tasks,saved.tasks);
  select('rc2');
  assert.equal((await send('load',changeFor(next))).status,409);
});

test('欠落・重複・別の対象や不正なptを一括保存せず、取得失敗後も保存済みの値を読める',async t=>{
  const {load,schedule,send,bugs}=await setup(t);
  await schedule((await schedule()).items[0]);
  const data=await load(changeFor(await load()));
  const valid=changeFor(data);
  for(const change of [
    {...valid,people:[person,person]}, {...valid,people:[{...person,other:-1}]},
    {...valid,people:[{...person,role:'不明'}]}, {...valid,tasks:valid.tasks.slice(1)},
    {...valid,tasks:valid.tasks.map(()=>valid.tasks[0])},
    {...valid,tasks:valid.tasks.map(row=>({...row,key:'unknown'}))},
    {...valid,tasks:valid.tasks.map(row=>({...row,points:'0'}))}
  ]) assert.equal((await send('load',change)).status,400);
  bugs.db.exec('ALTER TABLE reports RENAME TO missing_reports');
  assert.equal((await send('load',valid)).status,503);
  bugs.db.exec('ALTER TABLE missing_reports RENAME TO reports');
  assert.deepEqual(await load(),data);
});

test('不合格の訂正で見込みと残ptを保ち、再テストの実施で別の予定にする',async t=>{
  const {store,units,load,schedule}=await setup(t);
  const unit=units[1];
  const row=async()=> (await load()).tasks.find(task=>task.caseId===unit.caseId);
  await schedule(await row(),'再確認係');
  await load(changeFor(await load(),[]));
  const prior=await row();
  let plan=store.loadPlans().plans[0];
  const input=()=>({planId:plan.id,revision:plan.revision,...unit,requestId:crypto.randomUUID()});
  plan=store.correctResult({...input(),corrector:'訂正係',status:'Failed',actual:'内容を補足'});
  const after=await row();
  assert.equal(after.key,prior.key);
  assert.equal(after.at,at);
  assert.equal(after.assignee,'再確認係');
  assert.equal(after.points,1.5);
  assert.notEqual(after.href,prior.href);
  // 訂正履歴のIDで保存された移行前の予定も読み出せる。
  const old=JSON.parse(prior.key);
  old[6]=plan.history[0].id;
  store.db.prepare('UPDATE release_schedule SET item_key=? WHERE item_key=?').run(JSON.stringify(old),prior.key);
  store.db.prepare('UPDATE release_load SET id=? WHERE id=?').run(JSON.stringify(old),prior.key);
  assert.equal((await row()).points,1.5);
  assert.equal((await row()).assignee,'再確認係');
  plan=store.setRetest({...input(),required:true});
  plan=store.recordRetest({...input(),status:'Failed',performer:'再確認係',actual:'再発',build:'rc1'});
  assert.equal((await row()).points,null);
  assert.equal((await row()).at,null);
});

test('関連付け以前の再発で再テスト予定を消さず、関連付け後の再発だけで区切る',async t=>{
  const {resultBugs}=await import('../server/test-result-bugs.mjs');
  const {store,bugs,ids,units,load,schedule}=await setup(t);
  const unit=units[1], id=ids[1], actor=bugs.sharedActor();
  const repository='example/fiction';
  const fields=()=>({requestId:crypto.randomUUID(),revision:bugs.getReport(actor,id).revision,targetVersion:'rc1',developerNote:''});
  function recur(){
    for(let i=0;i<4 && bugs.getReport(actor,id).status!=='checking';i++)bugs.updateStatus(actor,id,fields());
    bugs.recordConfirmation(actor,id,{...fields(),result:'unresolved',version:'rc1',note:''});
  }
  const plan=store.loadPlans().plans[0],entryId=plan.history[0].id;
  store.db.prepare('DELETE FROM plan_bug_links WHERE history_id=?').run(entryId);
  const row=async()=> (await load()).tasks.find(task=>task.caseId===unit.caseId);
  await schedule(await row(),'再確認係');
  await load(changeFor(await load(),[]));
  const prior=await row();
  recur();
  bugs.db.prepare("UPDATE registration_queue SET state='registered',issue_number=101,repository=? WHERE report_id=?").run(repository,id);
  const link=resultBugs(bugs,{client:{repository}},repository);
  link.link(store.db,{planId:plan.id,revision:plan.revision,...unit,entryId,reportId:id,repository,number:101});
  assert.deepEqual((await row()).reportIds,[id]);
  assert.equal((await row()).key,prior.key);
  assert.equal((await row()).points,prior.points);
  assert.equal((await row()).at,at);
  recur();
  assert.equal((await row()).at,null);
  assert.equal((await row()).points,null);
});

test('負荷は順序を含む更新番号を照合し、長い候補名を全作業に繰り返さずに保存する',async t=>{
  const {load,select,scope,send}=await setup(t);
  Object.assign(scope,select('候'.repeat(500)));
  const data=await load();
  const body={revision:data.revision,taskPoints:data.tasks.map((_,i)=>i+0.25),people:[]};
  const saved=await load(body);
  assert.deepEqual(saved.tasks.map(t=>t.points),body.taskPoints);
  assert.equal((await send('load',body)).status,409);
  assert.equal((await send('load',{...body,revision:saved.revision,taskPoints:[]})).status,400);
  assert.equal((await send('load',{...body,revision:saved.revision,people:['x'.repeat(1500000)]})).status,413);
});
