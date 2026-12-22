import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {BugStore,digest} from '../server/bug-store.mjs';

const original={body:'予約一覧が空',reportedVersion:'S-1',requestId:'initial',uploadIds:[]};
const edit={mode:'edit',name:'山田',text:'予約日が空',revision:1,requestId:'edit'};
const append={mode:'append',name:'佐藤',text:'翌日を選ぶと再現',revision:2,requestId:'append'};

function fixture(t) {
  const dir=mkdtempSync(path.join(tmpdir(),'bug-body-'));
  let store=new BugStore(dir,{initialize:true});
  const actor=store.sharedActor();
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  return {actor,get store(){return store;},restart(){store.close();store=new BugStore(dir);}};
}

test('版8の原文、以前の報告者、添付と修正版の確認を残したまま編集・追記し、再起動で各版を読める',t=>{
  const fx=fixture(t),{store,actor}=fx;
  store.createUser('original','受付担当','tester');
  const author=store.actorForKey(store.issueKey('original').secret);
  const file=store.reserveAttachment(author,null,{name:'予約.txt',size:3,type:'text/plain'});
  writeFileSync(store.filePath(file.id),'abc');store.finishAttachment(file.id,digest('abc'),author);
  let report=store.createReport(author,{...original,uploadIds:[file.id]});
  const {id}=report;
  for(const requestId of ['start','fixed','check']) {
    report=store.updateStatus(actor,id,{requestId,revision:report.revision,targetVersion:'S-2',developerNote:'連絡'});
  }
  const before=store.recordConfirmation(actor,id,{revision:report.revision,requestId:'confirm',version:'S-2',result:'resolved',note:'確認済み'}).report;
  store.db.exec('DROP TABLE report_body_changes; PRAGMA user_version=8;');
  fx.restart();
  assert.deepEqual(fx.store.getReport(actor,id),before);
  const first=fx.store.changeBody(actor,id,{...edit,revision:before.revision});
  const last=fx.store.changeBody(actor,id,{...append,revision:first.revision});
  fx.restart();
  assert.deepEqual(fx.store.getReport(actor,id),{...before,title:edit.text,body:'予約日が空\n翌日を選ぶと再現',
    revision:before.revision+2,bodyChangeCount:2,updatedAt:last.updatedAt});
  assert.deepEqual(fx.store.bodyHistory(actor,id),[
    {mode:'initial',name:'受付担当',at:before.createdAt,body:original.body},
    {mode:'edit',name:edit.name,at:first.updatedAt,body:edit.text},
    {mode:'append',name:append.name,at:last.updatedAt,body:last.body}
  ]);
});

test('受付時の同じ要求は変更後も同じ報告を返し、新しい本文への置換は再送と認めない',t=>{
  const {store,actor}=fixture(t),{id}=store.createReport(actor,original);
  const changed=store.changeBody(actor,id,edit);
  assert.deepEqual(store.createReport(actor,original),changed);
  assert.throws(()=>store.createReport(actor,{...original,body:edit.text}),{status:409});
  assert.equal(store.listReports(actor).length,1);
  assert.deepEqual(store.searchReports('予約一覧'),[]);
  assert.deepEqual(store.searchReports('予約日'),[id]);
});

test('入力不備、無変更、追記後に上限を超える場合は本文と履歴を変えない',t=>{
  const {store,actor}=fixture(t),report=store.createReport(actor,{...original,body:'a'});
  for(const invalid of [{name:'　'},{name:2},{name:'x'.repeat(101)},{name:'a\nb'},{name:'\ud800'},
    {mode:'invalid'},{revision:0},{revision:'1'},{requestId:'?'},{text:'a'},{text:' '},{text:null},
    {text:'a\0b'},{text:'\udc00'},{text:'b'.repeat(256001)},{mode:'append',text:' '},
    {mode:'append',text:'b'.repeat(255999)}]) {
    assert.throws(()=>store.changeBody(actor,report.id,{...edit,...invalid}),{status:400});
  }
  assert.deepEqual(store.getReport(actor,report.id),report);
  assert.equal(store.bodyHistory(actor,report.id).length,1);
  const result=store.changeBody(actor,report.id,{...append,revision:1,name:'名'.repeat(100),text:'字'.repeat(255998)});
  assert.equal(result.body.length,256000);
});

test('別画面で対応状況が変わった後は古い本文の保存を拒否する',t=>{
  const {store,actor}=fixture(t),{id}=store.createReport(actor,original);
  const current=store.updateStatus(actor,id,{revision:1,requestId:'start',targetVersion:'',developerNote:''});
  assert.throws(()=>store.changeBody(actor,id,edit),{status:409});
  assert.deepEqual(store.getReport(actor,id),current);
});

test('本文を更新できなければ同じトランザクションの履歴も残らない',t=>{
  const {store,actor}=fixture(t),report=store.createReport(actor,original);
  store.db.exec("CREATE TRIGGER prevent_body BEFORE UPDATE OF body ON reports BEGIN SELECT RAISE(ABORT,'full'); END;");
  assert.throws(()=>store.changeBody(actor,report.id,edit),/full/);
  assert.deepEqual(store.getReport(actor,report.id),report);
});
