import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {BugStore} from '../server/bug-store.mjs';

function fixture(t) {
  const dir=mkdtempSync(path.join(tmpdir(),'bug-rank-'));
  let store=new BugStore(dir,{initialize:true});
  const user=id=>{
    store.createUser(id,id,'tester');
    return store.actorForKey(store.issueKey(id).secret);
  };
  const owner=user('owner'),other=user('other'),actor=store.sharedActor();
  const create=requestId=>store.createReport(owner,{body:'予約の日付',reportedVersion:'3.0',uploadIds:[],requestId});
  const first=create('first'),second=create('second');
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  return {actor,first,second,owner,other,get store(){return store;},restart(){store.close();store=new BugStore(dir);}};
}
const input={rank:'A',revision:1,name:' 森 ',requestId:'priority'};
const edit={mode:'append',name:'村田',revision:1,text:'一覧で再現',requestId:'edit'};

test('版9から移行しても旧報告は未設定で、再起動後も履歴と本文が残る',t=>{
  const fx=fixture(t),{actor,first,second}=fx;
  const edited=fx.store.changeBody(actor,first.id,edit);
  fx.store.db.exec('DROP TABLE report_rank_changes; PRAGMA user_version=9;');
  fx.restart();
  assert.deepEqual(fx.store.getReport(actor,first.id),edited);
  assert.equal(edited.rank,null);
  const changes=['A','B','C',null];
  const records=changes.map((rank,i)=>fx.store.changeRank(actor,first.id,{...input,rank,requestId:'change'+i,revision:2+i}));
  assert.deepEqual(records.map(r=>r.rank),changes);
  fx.restart();
  const {rank,history,revision}=fx.store.rankHistory(actor,first.id);
  assert.equal(rank,null);
  assert.equal(revision,6);
  assert.deepEqual(history.map(c=>[c.previousRank,c.rank,c.name,c.at]),changes.map((value,i)=>[changes[i-1]??null,value,'森',records[i].updatedAt]).reverse());
  assert.deepEqual(fx.store.getReport(actor,first.id),{...edited,revision,updatedAt:history[0].at});
  assert.deepEqual(fx.store.getReport(fx.owner,second.id),second);
});

test('編集できる報告だけ変更でき、申告名で他の報告者になり代われない',t=>{
  const {store,owner,other,first}=fixture(t);
  assert.throws(()=>store.changeRank(other,first.id,{...input,name:owner.name}),{status:404});
  assert.equal(store.changeRank(owner,first.id,input).rank,'A');
  assert.equal(store.rankHistory(other,first.id).history.length,1);
  assert.equal(store.listReports(other).find(r=>r.id===first.id).rank,'A');
});

test('同じ受付キーの再送では二重記録せず、後の変更を巻き戻さない',t=>{
  const {store,actor,first:{id}}=fixture(t);
  const a=store.changeRank(actor,id,input);
  assert.deepEqual(store.changeRank(actor,id,input),a);
  const b=store.changeRank(actor,id,{...input,revision:2,requestId:'another',rank:'B'});
  assert.deepEqual(store.changeRank(actor,id,input),b);
  assert.throws(()=>store.changeRank(actor,id,{...input,revision:3}),{status:409});
  assert.equal(store.rankHistory(actor,id).history.length,2);
});

test('ランクと本文は先に保存した更新をどちらの順でも上書きしない',t=>{
  const {store,actor,first,second}=fixture(t);
  const updated=store.changeRank(actor,first.id,input);
  assert.throws(()=>store.changeBody(actor,first.id,edit),{status:409});
  assert.throws(()=>store.changeRank(actor,first.id,{...input,rank:'C',requestId:'late'}),{status:409});
  assert.deepEqual(store.getReport(actor,first.id),updated);
  const edited=store.changeBody(actor,second.id,edit);
  assert.throws(()=>store.changeRank(actor,second.id,input),{status:409});
  assert.deepEqual(store.getReport(actor,second.id),edited);
  assert.deepEqual(store.rankHistory(actor,second.id).history,[]);
});

test('不正なランク、無記名、変更なし、未来の更新番号は保存しない',t=>{
  const {store,actor,first:{id}}=fixture(t);
  for(const patch of [{rank:''},{rank:'D'},{rank:undefined},{rank:null},{name:' '},{name:'山\n川'},{name:'a'.repeat(101)},{name:'a\0b'},{requestId:''},{revision:0}])
    assert.throws(()=>store.changeRank(actor,id,{...input,...patch}),{status:400});
  assert.throws(()=>store.changeRank(actor,id,{...input,revision:2}),{status:409});
  assert.deepEqual(store.rankHistory(actor,id),{rank:null,revision:1,history:[]});
});
