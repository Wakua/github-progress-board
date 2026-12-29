import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {createProgressServer} from '../server.mjs';
import {resultBugs} from '../server/test-result-bugs.mjs';
import {BugStore} from '../server/bug-store.mjs';
import {TestStore} from '../server/test-store.mjs';
import {planScope} from '../server/test-release-scope.mjs';
import {proposal,save,seedCase} from './support/test-plan-fixture.mjs';
import {bugFields} from '../dist/testing/result-bug.mjs';

const endpoint='/api/testing/release-readiness';
const query='?planId=TP-1&candidateBuild=R48';
function tables(db) {
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  return rows.map(({name})=>[name,db.prepare('SELECT * FROM "' + name + '"').all()]);
}

async function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(),'readiness-'));
  const testDataDir=path.join(dir,'testing'), dataDir=path.join(dir,'bugs');
  const store=new TestStore(testDataDir);
  const bugs=new BugStore(dataDir,{initialize:true});
  let server;
  t.after(async()=>{
    if(server?.listening){server.close();await server.bugClosed;}
    if(bugs.db.isOpen) bugs.close();
    store.close();
    rmSync(dir,{recursive:true,force:true});
  });
  const repository='qa-fixture/shipping';
  const worker={client:{repository},wake(){}};
  const reports=resultBugs(bugs,worker,repository);
  const cases=['出庫','受領','返送'].map(name=>seedCase(store,name,'倉庫'));
  const draft=save(store,{...proposal(store,cases,[
    {id:'desk',os:'Windows',version:'11',model:'受付'},
    {id:'mobile',os:'Android',version:'15',model:'携帯'}
  ]),name:'出庫チェック',version:'3.4.0',assignees:{'TC-1':'高橋'}});
  let p=save(store,{...draft,state:'In Progress'});
  function apply(method,caseId,envId,extras) {
    p=store[method]({planId:p.id,revision:p.revision,requestId:randomUUID(),
      caseId,envId,performer:'吉田',...extras});
  }
  function report() {
    const entry=p.history[0];
    const fields=Object.fromEntries(bugFields(p,entry).map(([key,,value])=>[key,value]));
    const saved=reports.create(store.db,{planId:p.id,revision:p.revision,repository,
      caseId:entry.after.caseId,envId:entry.after.envId,fields,entryId:entry.id});
    return saved.history[0].reportId;
  }
  function link(reportId,number) {
    const entry=p.history[0];
    reports.link(store.db,{planId:p.id,revision:p.revision,entryId:entry.id,
      caseId:entry.after.caseId,envId:entry.after.envId,repository,reportId,number});
  }
  apply('recordFailure','TC-1','desk',{build:'R48',actual:'出庫数が違う'});
  apply('correctResult','TC-1','desk',{corrector:'岡田',status:'Passed'});
  const entryId=p.history[0].id;
  apply('setRetest','TC-1','desk',{required:true});
  apply('recordRetest','TC-1','desk',{status:'Failed',build:'R50',actual:'更新されない'});
  apply('recordFailure','TC-1','mobile',{build:'R42',actual:'読み込めない'});
  const a=report();
  bugs.db.prepare("UPDATE registration_queue SET repository=?,issue_number=101,state='registered' WHERE report_id=?").run(repository,a);
  apply('setRetest','TC-1','mobile',{required:true});
  apply('recordRetest','TC-1','mobile',{status:'Failed',build:'R48',actual:'欄が空'});
  const b=report();
  const actor=bugs.sharedActor();
  let r=bugs.getReport(actor,b);
  for(let i=0;i<3;i++) r=bugs.updateStatus(actor,b,{requestId:randomUUID(),revision:r.revision,targetVersion:'3.4.0',developerNote:''});
  assert.equal(bugs.recordConfirmation(actor,b,{requestId:randomUUID(),revision:r.revision,version:'3.4.1',result:'resolved',note:''}).report.status,'complete');
  apply('correctResult','TC-1','mobile',{corrector:'岡田',status:'Failed',actual:'金額欄が空'});
  apply('recordFailure','TC-2','mobile',{build:'R42',actual:'読み込めない'});
  link(a,101);
  apply('recordPass','TC-3','desk',{});
  apply('recordOther','TC-3','mobile',{status:'Blocked',build:'R48'});
  const required=p.results.map(({caseId,envId})=>({caseId,envId}));
  const set=units=>planScope(store.db,1,{...planScope(store.db,1),candidateBuild:'R48',units});
  bugs.close();
  server=createProgressServer({repositories:[],dataDir,testDataDir,githubRepository:null,testBugRepository:null});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const get=(suffix='',headers={},method='GET')=>fetch(origin+endpoint+suffix,{method,headers:{'X-Test-Client':'1',...headers}});
  const snapshot=()=>[tables(store.db),tables(server.bugStore.db)];
  return {store,server,origin,get,set,required,a,b,entryId,snapshot};
}

test('選択した計画で作成元と追加の関連を照合し、報告数や確認完了で残件を変えない',async t=>{
  const {get,set,required,a,b,entryId,snapshot}=await fixture(t);
  set(required);
  const before=snapshot();
  const list=await (await get()).json();
  assert.equal(list.scopes[0].candidateBuild,'R48');
  const response=await get(query);
  assert.equal(response.status,200);
  const data=await response.json();
  assert.deepEqual(data.scope,list.scopes[0]);
  assert.deepEqual(data.sources,{scope:'complete',results:'complete',reports:'complete'});
  assert.deepEqual(data.summary,{required:6,passed:1,remaining:5,unknown:1});
  assert.deepEqual(data.units.map(u=>u.reason),['passed','failed','not_run','other_build','unknown_build','blocked']);
  const [desk,mobile,unrun,older]=data.units;
  assert.equal(desk.latest.entryId,entryId);
  assert.equal(desk.latest.corrector,'岡田');
  assert.equal(desk.observed.build,'R50');
  assert.equal(desk.assignee,'高橋');
  assert.equal(mobile.assignee,'高橋');
  assert.equal(unrun.assignee,null);
  assert.equal(desk.href,'/testing/plans.html?plan=TP-1&case=TC-1&env=desk&entry='+entryId);
  assert.deepEqual(new Set(mobile.reportIds),new Set([a,b]));
  assert.equal(mobile.latest.status,'Failed');
  assert.deepEqual(unrun.reportIds,[]);
  assert.equal(older.observed.build,'R42');
  assert.equal(older.latest,null);
  assert.deepEqual(data.reports.find(r=>r.reportId===a).units,
    [mobile,older].map(({planId,caseId,envId})=>({planId,caseId,envId})));
  assert.equal(data.reports.find(r=>r.reportId===b).units.length,1);
  assert.deepEqual(snapshot(),before);
});

test('未指定・必須0件・必須外の関連を分け、選択と異なるビルドへ置き換えない',async t=>{
  const {get,set,required}=await fixture(t);
  const unset=await (await get('?planId=TP-1')).json();
  assert.equal(unset.scope.configured,false);
  assert.equal(unset.summary.remaining,null);
  set([]);
  const zero=await (await get(query)).json();
  assert.deepEqual(zero.summary,{required:0,passed:0,remaining:0,unknown:0});
  assert.ok(zero.units.every(u=>!u.required));
  set([required[1]]);
  const one=await (await get(query)).json();
  assert.equal(one.summary.remaining,1);
  assert.equal(one.units.filter(u=>u.required).length,1);
  assert.equal(one.units.filter(u=>!u.required).length,1);
  assert.equal((await get('?planId=TP-1&candidateBuild=R50')).status,409);
  assert.equal((await get('?planId=TP-2')).status,404);
  assert.equal((await get(query+'&extra=1')).status,400);
  assert.equal((await get(query+'&planId=TP-1')).status,400);
  assert.equal((await get(query,{'X-Test-Client':'0'})).status,403);
  assert.equal((await get(query,{origin:'http://invalid.test'})).status,403);
  assert.equal((await get('',{},'POST')).status,403);
});

test('追加関連の報告が読めないときは部分取得を明示し、確認できた報告だけを返す',async t=>{
  const {store,get,required,set,snapshot,a,b}=await fixture(t);
  set(required);
  store.db.prepare('UPDATE plan_bug_links SET report_id=? WHERE report_id=?').run('missing-report',a);
  const before=snapshot();
  const result=await (await get(query)).json();
  assert.equal(result.sources.reports,'partial');
  assert.deepEqual(result.summary,{required:6,passed:1,remaining:5,unknown:1});
  assert.deepEqual(result.reports.map(r=>r.reportId).sort(),[a,b].sort());
  assert.deepEqual(result.units[3].reportIds,[]);
  assert.deepEqual(snapshot(),before);
});

test('必須の未実施の組が後から計画を外れても合格や未実施のままにしない',async t=>{
  const {store,required,get,set}=await fixture(t);
  set([required[2]]);
  store.db.exec("DELETE FROM plan_units WHERE plan_id=1 AND case_id=2 AND condition_id='desk'");
  const result=await (await get(query)).json();
  assert.equal(result.sources.results,'partial');
  assert.equal(result.units[0].reason,'missing');
  assert.equal(result.units[0].href,null);
  assert.deepEqual(result.summary,{required:1,passed:0,remaining:1,unknown:1});
});

test('読取失敗と明示0件を区別し、取得済みの範囲を保つ',async t=>{
  const {server,store,get,required,set}=await fixture(t);
  set(required);
  server.bugStore.db.exec('ALTER TABLE reports RENAME TO unavailable_reports');
  const noReports=await (await get(query)).json();
  assert.equal(noReports.sources.reports,'failed');
  assert.equal(noReports.summary.remaining,5);
  store.db.exec('ALTER TABLE plan_history RENAME TO unavailable_history');
  const noResults=await (await get(query)).json();
  assert.equal(noResults.sources.results,'failed');
  assert.deepEqual(noResults.summary,{required:6,passed:null,remaining:null,unknown:null});
  store.db.exec('ALTER TABLE plan_release_scopes RENAME TO unavailable_scope');
  const unavailable=await get(query);
  assert.equal(unavailable.status,503);
  const failure=await unavailable.json();
  assert.equal(failure.sources.scope,'failed');
  assert.deepEqual(failure.summary,{required:null,passed:null,remaining:null,unknown:null});
  assert.equal((await get()).status,503);
});

test('追加の関連だけを読めないときも候補の集計、履歴、作成元の報告を保つ',async t=>{
  const {store,get,set,required,snapshot,a,b}=await fixture(t);
  set(required);
  const valid=await (await get(query)).json();
  store.db.exec('ALTER TABLE plan_bug_links RENAME TO unavailable_links');
  const before=snapshot();
  const response=await get(query);
  assert.equal(response.status,200);
  const result=await response.json();
  assert.deepEqual(result.sources,{scope:'complete',results:'complete',reports:'partial'});
  assert.deepEqual(result.summary,valid.summary);
  assert.deepEqual(result.units.map(u=>[u.latest,u.href]),valid.units.map(u=>[u.latest,u.href]));
  assert.deepEqual(result.units[1].reportIds.sort(),[a,b].sort());
  assert.deepEqual(result.units[3].reportIds,[]);
  assert.deepEqual(snapshot(),before);
});

test('原本を読めなくても実施時の名前を使い、名前が不足する組だけを空欄にする',async t=>{
  const {store,get,set,required,snapshot}=await fixture(t);
  set(required);
  const valid=await (await get(query)).json();
  store.db.exec('ALTER TABLE cases RENAME TO unavailable_cases');
  const before=snapshot();
  const response=await get(query);
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),valid);
  assert.deepEqual(snapshot(),before);
  store.db.exec('DELETE FROM plan_case_snapshots WHERE case_id=2');
  const partial=await (await get(query)).json();
  assert.deepEqual(partial.sources,{scope:'complete',results:'partial',reports:'complete'});
  assert.deepEqual(partial.summary,valid.summary);
  assert.deepEqual(partial.reports,valid.reports);
  assert.deepEqual(partial.units,valid.units.map(u=>u.caseId==='TC-2'?{...u,caseTitle:null}:u));
});

test('対象版が違う同名の候補で旧合格を数えず、元の版に戻すと元の履歴を開く',async t=>{
  const {store,get,set,required,entryId}=await fixture(t);
  set(required);
  let plan=store.loadPlans().plans[0];
  const old=plan.version;
  plan=save(store,{...plan,version:'3.5.0'});
  set(required);
  const other=await (await get(query)).json();
  assert.equal(other.summary.passed,0);
  assert.equal(other.units[0].latest,null);
  assert.equal(other.units[0].reason,'not_run');
  assert.doesNotMatch(other.units[0].href,/entry=/);
  save(store,{...plan,version:old});
  const returned=await (await get(query)).json();
  assert.equal(returned.summary.passed,1);
  assert.equal(returned.units[0].latest.entryId,entryId);
  assert.ok(returned.units[0].href.endsWith('entry='+entryId));
});
