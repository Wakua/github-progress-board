import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {createProgressServer} from '../server.mjs';
import {GitHubWorker} from '../server/bug-github-worker.mjs';
import {resultBugs} from '../server/test-result-bugs.mjs';
import {BugStore} from '../server/bug-store.mjs';
import {TestStore} from '../server/test-store.mjs';
import {proposal,save,seedCase} from './support/test-plan-fixture.mjs';
import {counts,resultRates} from '../dist/testing/plan-model.mjs';
import {bugFields,resultEntries} from '../dist/testing/result-bug.mjs';
import {createPlanRepository} from '../dist/testing/plan-repository.mjs';

function setup(t) {
 const dir=mkdtempSync(path.join(tmpdir(),'test-result-'));
 const testDataDir=path.join(dir,'testing'),dataDir=path.join(dir,'bugs');
 const store=new TestStore(testDataDir);
 t.after(()=>{store.close();rmSync(dir,{force:true,recursive:true});});
 const sample=seedCase(store);
 const draft=save(store,{...proposal(store,[sample,seedCase(store,'取消')]),build:'予定'});
 const plan=save(store,{...draft,state:'In Progress'});
 const packet=(p,extra={})=>({planId:p.id,caseId:sample.id,envId:'windows',requestId:randomUUID(),revision:p.revision,...extra});
 const failed=store.recordFailure(packet(plan,{performer:'佐藤',actual:'一覧が空',comment:'午前',build:'実測'}));
 return {testDataDir,dataDir,store,packet,failed};
}

test('初回の本文がない旧記録は再テストの指定も追加もできず元の判定が残る',t=>{
 const {store,packet,failed}=setup(t);
 store.db.exec('DELETE FROM plan_case_snapshots');
 const legacy=store.loadPlans().plans[0];
 assert.throws(()=>store.setRetest(packet(failed,{required:true})),{code:'case_snapshot_missing'});
 assert.deepEqual(store.loadPlans().plans[0],legacy);
 store.db.exec("UPDATE plan_units SET retest_required=1 WHERE status='Failed'");
 const marked=store.loadPlans().plans[0];
 assert.throws(()=>store.recordRetest(packet(marked,{status:'Passed',performer:'田中'})),{code:'case_snapshot_missing'});
 assert.deepEqual(store.loadPlans().plans[0],marked);
});

test('再テストの追加と訂正は別操作。保留後に再度実施しても最新の組だけを数える',t=>{
 const {store,packet,failed}=setup(t);
 const first=failed.results[0];
 const input={performer:'田中',status:'Blocked',comment:'点検中'};
 assert.throws(()=>store.recordRetest(packet(failed,input)),{code:'plan_conflict'});
 assert.throws(()=>store.setRetest(packet(failed,{caseId:'TC-2',required:true})),{code:'plan_conflict'});
 const required=packet(failed,{required:true});
 const marked=store.setRetest(required);
 assert.deepEqual(store.setRetest(required),marked);
 assert.equal(counts(marked).retest,1);
 assert.deepEqual(resultRates(marked),resultRates(failed));
 assert.throws(()=>store.setRetest({...required,required:false}),{code:'request_reused'});
 const blockedPacket=packet(marked,input);
 const blocked=store.recordRetest(blockedPacket);
 assert.deepEqual(store.recordRetest(blockedPacket),blocked);
 assert.equal(blocked.history[0].after.retestOf,failed.history[0].id);
 assert.equal(blocked.history[0].before.retestState,'Completed');
 assert.equal(blocked.history[0].after.retestState,'Not Required');
 assert.equal(counts(blocked).retest,0);
 const again=store.setRetest(packet(blocked,{required:true}));
 const revised=store.correctResult(packet(again,{status:'Blocked',corrector:'鈴木',comment:'整備中'}));
 assert.equal(counts(revised).retest,1);
 assert.equal(revised.results[0].date,blocked.results[0].date);
 const passed=store.recordRetest(packet(revised,{performer:'山田',status:'Passed'}));
 assert.deepEqual(counts(passed),{total:2,Passed:1,Failed:0,Skipped:0,'Not Applicable':0,'Not Run':1,Blocked:0,retest:0});
 assert.deepEqual(passed.results[1],failed.results[1]);
 assert.deepEqual(store.loadPlans().plans[0],passed);
 const entries=resultEntries(passed,first);
 assert.deepEqual(entries.map(h=>h.after.status),['Passed','Blocked','Blocked','Failed']);
 assert.equal(entries[0].after.retestOf,revised.history[0].id);
 assert.deepEqual(entries.at(-1).after,failed.history[0].after);
 assert.equal(entries.at(-1).after.performer,'佐藤');
 assert.equal(entries.at(-1).after.actual,'一覧が空');
 assert.throws(()=>store.setRetest(packet(again,{required:false})),{code:'plan_conflict'});
 const next=store.setRetest(packet(passed,{required:true}));
 assert.equal(counts(store.setRetest(packet(next,{required:false}))).retest,0);
});

test('許可したリポジトリだけをURLと短縮形の両方で照合する',t=>{
 const {dataDir}=setup(t);
 const bugs=new BugStore(dataDir,{initialize:true});
 const repo='qa-fixture/review',url='https://github.com/'+repo;
 try {
  for(const allowed of [repo,url,'other/review','https://example.com/'+repo,undefined,null,'']){
   const plan={};
   const bridge=resultBugs(bugs,{client:{repository:repo}},allowed);
   bridge.annotate([plan]);
   if(allowed===repo||allowed===url)assert.equal(plan.bugRepository,repo);
   else {
    assert.equal(plan.bugRepository,undefined);
    assert.throws(()=>bridge.create(null,{repository:repo}),{code:'bug_destination'});
   }
  }
 }finally{bugs.close();}
});

test('通常報告で使える受付キーは従来どおり新規登録・再送でき、テストへのリンクは付かない',async t=>{
 const {dataDir,testDataDir}=setup(t);
 const old={body:'通常の報告',reportedVersion:'1',uploadIds:[],requestId:'test-result-123'};
 const bugs=new BugStore(dataDir,{initialize:true});
 const prior=bugs.createReport(bugs.sharedActor(),old);
 bugs.close();
 const server=createProgressServer({repositories:[],testDataDir,dataDir,githubRepository:null});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 try {
  const origin='http://127.0.0.1:'+server.address().port;
  const worker=new GitHubWorker(server.bugStore,{repository:'qa-fixture/review'});
  const send=requestId=>fetch(origin+'/api/bugs/reports',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({...old,requestId,fromTest:true})});
  for(const key of [old.requestId,'test-result-456','test-result-'+'a'.repeat(64)]){
   const first=await send(key);
   assert.equal(first.status,201);
   const {report}=await first.json();
   if(key===old.requestId)assert.equal(report.id,prior.id);
   assert.equal(report.fromTest,undefined);
   assert.doesNotMatch(worker.payload(report.id).body,/元のテスト結果/);
   const repeat=await send(key);
   assert.equal(repeat.status,201);
   assert.deepEqual((await repeat.json()).report,report);
  }
  assert.equal((await send('test-result:'+'a'.repeat(64))).status,400);
  assert.equal(server.bugStore.listReports(server.bugStore.sharedActor()).length,3);
 }finally{server.close();await server.bugClosed;}
});

test('送信先を指定した不合格のみ受け付ける。模擬GitHubの応答不明後に同じ結果を送っても報告を増やさない',async t=>{
 const {testDataDir,dataDir,store,packet,failed}=setup(t);
 const entry=failed.history[0];
 const fields=Object.fromEntries(bugFields(failed,entry).map(([k,,v])=>[k,v]));
 assert.equal(fields.build,'実測');
 const repository='qa-fixture/reading';
 const request={...packet(failed),fields,entryId:entry.id,repository};
 new BugStore(dataDir,{initialize:true}).close();
 const sent=[];
 const githubClient={repository,async findIssues(){return [];},async createIssue(title,body){sent.push({title,body});throw new Error('no response');}};
 const server=createProgressServer({repositories:[],testDataDir,dataDir,githubClient,githubRepository:repository,testBugRepository:repository});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 try {
  const origin='http://127.0.0.1:'+server.address().port;
  const api=createPlanRepository({fetchImpl:(url,options)=>fetch(origin+url,{...options,headers:{...options.headers,origin}})});
  const bugs=server.bugStore, actor=bugs.sharedActor();
  assert.equal(bugs.listReports(actor).length,0);
  await assert.rejects(api.reportBug({...request,repository:'other/example'}),{code:'bug_destination'});
  await assert.rejects(api.reportBug({...request,caseId:'TC-2'}),{code:'plan_conflict'});
  const saved=await api.reportBug(request);
  const id=saved.history[0].reportId;
  await server.bugWorker.processOne();
  assert.equal(bugs.registration(id).state,'unknown');
  assert.ok(sent[0].body.includes(origin+'/testing/plans.html?report='+id));
  // バグ管理で本文を訂正した後も、同じテスト結果の再送は元の報告と関連付けを保つ。
  const initial=bugs.getReport(actor,id);
  bugs.changeBody(actor,id,{revision:initial.revision,mode:'edit',name:'山田',text:'修正した題名',requestId:'edit'});
  assert.equal((await api.reportBug(request)).history[0].reportId,id);
  assert.equal(bugs.getReport(actor,id).body,'修正した題名');
  assert.equal(bugs.bodyHistory(actor,id)[0].body,initial.body);
  await assert.rejects(api.reportBug({...request,fields:{...fields,title:'別の内容'}}),{code:'report_exists'});
  await server.bugWorker.processOne();
  assert.equal(sent.length,1);
  assert.equal(bugs.listReports(actor).length,1);
  assert.equal(bugs.getReport(actor,id).fromTest,true);
  assert.deepEqual(store.loadPlans().plans[0],failed);
  const required=await api.setRetest(packet(failed,{required:true}));
  const passed=await api.recordRetest(packet(required,{status:'Passed',performer:'田中'}));
  assert.equal(passed.history[0].reportId,undefined);
  assert.equal(passed.history.find(h=>h.id===entry.id).reportId,id);
  assert.deepEqual((await api.load()).plans[0],passed);
 } finally {
  server.close();await server.bugClosed;
 }
});

test('登録先と番号が一致した既存の不具合だけを複数の実施に関連付け、再起動しても元の報告を保つ',async t=>{
 const {testDataDir,dataDir,store,packet,failed}=setup(t);
 const repository='qa-fixture/reading',other='qa-fixture/another';
 const bugs=new BugStore(dataDir,{initialize:true});
 const actor=bugs.sharedActor(),entry=failed.history[0];
 const fields=Object.fromEntries(bugFields(failed,entry).map(([k,,v])=>[k,v]));
 const request={...packet(failed),fields,entryId:entry.id,repository};
 const original=resultBugs(bugs,{client:{repository},wake(){}},repository).create(store.db,request);
 const reportId=original.history[0].reportId;
 const register=(id,repo,number)=>bugs.db.prepare("UPDATE registration_queue SET repository=?,issue_number=?,state='registered' WHERE report_id=?").run(repo,number,id);
 register(reportId,repository,101);
 function add(kind='bug'){
  return bugs.createReport(actor,{body:fields.title,reportedVersion:'1',requestId:randomUUID(),uploadIds:[],kind}).id;
 }
 const different=add(),sameTitle=add();
 register(different,other,101);register(sameTitle,repository,103);register(add('request'),repository,104);
 const pending=add();
 bugs.db.prepare("UPDATE registration_queue SET state='failed' WHERE report_id=?").run(pending);
 const oldReport=bugs.getReport(actor,reportId);
 bugs.close();
 const second=store.recordFailure(packet(failed,{caseId:'TC-2',performer:'青木',actual:'一覧が空'}));
 const thirdDraft=save(store,proposal(store,[seedCase(store,'別の端末')]));
 const running=save(store,{...thirdDraft,state:'In Progress'});
 const third=store.recordFailure(packet(running,{caseId:running.caseIds[0],performer:'木村',actual:'空'}));
 const link=p=>({...packet(p),caseId:p.history[0].after.caseId,entryId:p.history[0].id,repository,reportId,number:101});
 let creates=0;
 const githubClient={repository,async createIssue(){creates++;throw Error('unexpected')},async findIssues(){return []}};
 async function session(check){
  const server=createProgressServer({repositories:[],testDataDir,dataDir,githubClient,githubRepository:repository,testBugRepository:repository});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try{
   const origin='http://127.0.0.1:'+server.address().port;
   const api=createPlanRepository({fetchImpl:(url,opt)=>fetch(origin+url,{...opt,headers:{...opt.headers,origin}})});
   await check(api);
   assert.equal(server.bugStore.listReports(actor).length,5);
   assert.deepEqual(server.bugStore.getReport(actor,reportId),oldReport);
  }finally{server.close();await server.bugClosed;}
 }
 await session(async api=>{
  assert.deepEqual((await api.existingBugs()).map(r=>r.number),[103,101]);
  const target=link(second);
  await assert.rejects(api.linkBug({...target,repository:other}),{code:'bug_destination'});
  await assert.rejects(api.linkBug({...target,reportId:different}),{code:'bug_unavailable'});
  await assert.rejects(api.linkBug({...target,number:103}),{code:'bug_unavailable'});
  await assert.rejects(api.linkBug({...target,entryId:entry.id}),{code:'plan_conflict'});
  await assert.rejects(api.linkBug({...request,revision:second.revision,reportId,number:101}),{code:'report_exists'});
  const saved=await api.linkBug(target);
  assert.deepEqual(saved.results,second.results);
  assert.equal(saved.history[0].linkedBug.reportId,reportId);
  assert.equal(saved.history.find(h=>h.id===entry.id).reportId,reportId);
  assert.deepEqual(await api.linkBug(target),saved);
  await assert.rejects(api.linkBug({...target,reportId:sameTitle,number:103}),{code:'report_exists'});
  await assert.rejects(api.reportBug({...target,fields}),{code:'report_exists'});
  await api.linkBug(link(third));
 });
 await session(async api=>{
  const reloaded=await api.linkBug(link(second));
  assert.equal(reloaded.history[0].linkedBug.reportId,reportId);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM plan_bug_links').get().n,2);
  const required=await api.setRetest(packet(reloaded,{caseId:'TC-2',required:true}));
  const passed=await api.recordRetest(packet(required,{caseId:'TC-2',performer:'田中',status:'Passed'}));
  assert.equal(passed.history[0].after.retestOf,second.history[0].id);
  assert.equal(passed.history.find(h=>h.id===second.history[0].id).linkedBug.reportId,reportId);
  assert.equal(passed.history[0].linkedBug,undefined);
  assert.deepEqual((await api.load()).plans.find(p=>p.id===third.id).results,third.results);
 });
 assert.equal(creates,0);
});
