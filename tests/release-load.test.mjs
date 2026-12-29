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
