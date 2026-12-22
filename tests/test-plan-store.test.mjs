import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {TestStore} from '../server/test-store.mjs';
import {emptyPlan,planValues,planResultSummary,resultRates,formatResultRate,counts} from '../dist/testing/plan-model.mjs';
import {caseValues} from '../dist/testing/case-editor.mjs';
import {seedCase,proposal,save,recordFixture} from './support/test-plan-fixture.mjs';
function fixture(t){const dir=mkdtempSync(path.join(tmpdir(),'plans-')),stores=[];const open=()=>{const s=new TestStore(dir,{timeout:10});stores.push(s);return s;};t.after(()=>{for(const s of stores)try{s.close();}catch{}rmSync(dir,{recursive:true,force:true});});return {dir,open,store:open()};}
const code=expected=>e=>e.code===expected;
const dropImportSchema='DROP TABLE test_case_import_receipts; DROP TABLE test_case_import_members; DROP TABLE test_case_imports;';
const env={id:'ios',os:'iOS',version:'18',model:'iPhone'};

test('全ケースの結果は条件ID順ではなく入力順で、記録と履歴は再起動後も同じ組に残る', t => {
 const {store,open} = fixture(t);
 const cases = [seedCase(store,'予約一覧'),seedCase(store,'変更履歴')];
 const conditions = [
  {id:'z-win',os:'Windows',version:'11',model:'窓口PC'},
  {...env,id:'a-ios'},
  {id:'m-mac',os:'macOS',version:'15',model:'検証Mac'},
 ];
 const draft = save(store,proposal(store,cases,conditions));
 const pairs = cases.flatMap(c=>conditions.map(e=>[c.id,e.id]));
 const order = plan => plan.results.map(r=>[r.caseId,r.envId]);
 assert.deepEqual(order(draft),pairs);
 const plan = save(store,{...draft,state:'In Progress'});
 const failed = store.recordFailure({planId:plan.id,caseId:cases[1].id,envId:'a-ios',
  caseRevision:cases[1].revision,revision:plan.revision,requestId:'fail-ios',performer:'佐藤',actual:'履歴が空'});
 assert.deepEqual(order(failed),pairs);
 assert.deepEqual(failed.results.map(r=>r.status),['Not Run','Not Run','Not Run','Not Run','Failed','Not Run']);
 assert.equal(failed.results[4].actual,'履歴が空');
 assert.equal(failed.history[0].after.envId,'a-ios');
 store.close();
 assert.deepEqual(open().loadPlans().plans,[failed]);
});

test('計画の内訳は保存された組と判定がそろったときだけ示す', t => {
 const {store} = fixture(t);
 const plan = proposal(store, [seedCase(store)]);
 plan.conditions.push(env);
 const saved = save(store, plan);
 const [a,b] = saved.results;
 assert.deepEqual(planResultSummary(saved), {breakdown:'1ケース × 2条件',total:2,remaining:2});
 const finished = recordFixture(store,saved,['Passed','Failed']);
 assert.equal(planResultSummary(finished).remaining, 0);
 for (const results of [undefined, [], [a], [a,a], [a,null], [a,{...b,envId:'unknown'}],
     [a,{...b,caseId:'TC-99'}], [a,{...b,status:'unknown'}]]) {
  assert.equal(planResultSummary({...saved,results}), null);
 }
 assert.equal(planResultSummary({...saved,conditions:[null,env]}), null);
 assert.equal(planResultSummary(emptyPlan('TP-2')), null);
});

test('plan creates each case-condition pair once with no invented execution data; all fields survive restart',t=>{
 const {store,open}=fixture(t),cases=[seedCase(store),seedCase(store)],p=proposal(store,cases);p.conditions.push(env);Object.assign(p,{build:'build1',owner:'Wakua',purpose:'予約の受入',start:'2026-11-14',end:'2026-11-15',issue:'https://example.com/1',assignees:{[cases[0].id]:'担当A'}});
 const saved=save(store,p);assert.equal(saved.results.length,4);for(const r of saved.results)assert.deepEqual([r.status,r.performer,r.date,r.recordedAt,r.retest],['Not Run',null,null,null,false]);
 store.close();const other=open();assert.deepEqual(other.loadPlans().plans,[saved]);assert.equal(other.newPlan().id,'TP-2');assert.equal(other.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
});
test('初回の6項目を計画ごとに保持し、別条件では編集済みの原本を使わない', t => {
 const {store,open} = fixture(t);
 const item = seedCase(store);
 const start = () => save(store,{...save(store,proposal(store,[item],[env,{...env,id:'tablet',model:'iPad'}])),state:'In Progress'});
 const plan = start(), other = start();
 const fields = {title:'変更前',purpose:'目的',preconditions:'前提',steps:'旧手順',expected:'旧結果',cleanup:'後処理'};
 const first = store.save({values:{...caseValues(item),...fields},revision:item.revision,requestId:'edit-first'});
 const packet = {planId:plan.id,caseId:item.id,envId:'ios',revision:plan.revision,performer:'担当',requestId:'pass-one'};
 assert.throws(()=>store.recordPass({...packet,caseRevision:item.revision}),code('case_changed'));
 const saved = store.recordPass({...packet,caseRevision:first.revision});
 assert.deepEqual(saved.caseSnapshots[item.id],fields);
 const edited = store.save({values:{...caseValues(first),title:'別計画のタイトル',steps:'新手順'},revision:first.revision,requestId:'edit-second'});
 const separate = store.recordPass({...packet,planId:other.id,caseRevision:edited.revision,requestId:'different'});
 assert.equal(separate.caseSnapshots[item.id].steps,'新手順');
 store.save({values:{...caseValues(edited),status:'Draft',steps:'',expected:''},revision:edited.revision,requestId:'edit-draft'});
 store.close();
 const db = open();
 const again = db.recordPass({...packet,envId:'tablet',revision:saved.revision,requestId:'pass-two'});
 assert.deepEqual(again.caseSnapshots[item.id],fields);
 assert.deepEqual(db.loadPlans().plans.find(p=>p.id===plan.id).caseSnapshots[item.id],fields);
});

test('初回保存前に実施できなくなったケースは履歴もコピーも残さない', t => {
 const {store} = fixture(t);
 const item = seedCase(store);
 const plan = save(store,{...save(store,proposal(store,[item])),state:'In Progress'});
 const input = {planId:plan.id,caseId:item.id,envId:'windows',revision:plan.revision,performer:'担当',requestId:'invalid'};
 const draft = store.save({values:{...caseValues(item),status:'Draft',steps:'',expected:''},revision:item.revision,requestId:'draft'});
 assert.throws(()=>store.recordPass(input),code('case_incomplete'));
 store.save({values:{...caseValues(item),status:'Draft'},revision:draft.revision,requestId:'draft-with-steps'});
 assert.throws(()=>store.recordPass(input),code('case_not_active'));
 assert.deepEqual(store.loadPlans().plans[0],plan);
});

test('初回内容のない旧記録に現在のケースを遡って割り当てない',t=>{
 const {store}=fixture(t);
 const tc=seedCase(store);
 const draft=save(store,proposal(store,[tc],[env,{...env,id:'tablet',model:'iPad'}]));
 const active=save(store,{...draft,state:'In Progress'});
 store.db.prepare("UPDATE plan_units SET status='Passed',performed_by='QA',performed_at='2026-11-14',recorded_at='2026-11-14' WHERE condition_id='ios'").run();
 const input={planId:active.id,caseId:tc.id,envId:'tablet',performer:'QA',revision:active.revision,requestId:'legacy'};
 assert.throws(()=>store.recordPass(input),code('case_snapshot_missing'));
 assert.deepEqual(store.loadPlans().plans[0].caseSnapshots,{});
});

test('one pass survives restart, a retry and competing writes without altering another condition', t => {
 const {store,open} = fixture(t);
 const cases = [seedCase(store),seedCase(store)];
 const setup = proposal(store,cases);
 setup.conditions.push(env);
 const draft = save(store,setup);
 const packet = {planId:draft.id,caseId:cases[0].id,envId:'windows',performer:'担当A',revision:draft.revision,requestId:'first-pass'};
 assert.throws(() => store.recordPass(packet), code('plan_closed'));
 const active = save(store,{...draft,state:'In Progress'});
 packet.revision = active.revision;
 assert.throws(() => store.recordPass({...packet,performer:' '}), code('invalid_plan'));
 const saved = store.recordPass(packet);
 assert.equal(saved.history[0].before.status,'Not Run');
 assert.equal(saved.history[0].after.status,'Passed');
 const other = open();
 assert.throws(() => other.recordPass({...packet,requestId:'another',performer:'担当B'}),code('plan_conflict'));
 assert.throws(() => other.recordPass({...packet,performer:'担当B'}),code('request_reused'));
 assert.deepEqual(other.recordPass(packet),saved);
 assert.equal(saved.results.filter(r => r.status === 'Not Run').length,3);
 assert.equal(saved.results.find(r => r.status === 'Passed').performer,'担当A');
 store.close();
 assert.deepEqual(open().loadPlans().plans,[saved]);
});
test('failed result requires the observed outcome and keeps it with its condition after restart', t => {
 const {store,open} = fixture(t);
 const tc = seedCase(store);
 const draft = save(store,proposal(store,[tc],[env,{...env,id:'ios2',model:'iPad'}]));
 const plan = save(store,{...draft,state:'In Progress'});
 const input = {planId:plan.id,caseId:tc.id,envId:'ios',performer:'担当A',revision:plan.revision,requestId:'failure-1'};
 for (const actual of [undefined,'','  ']) assert.throws(() => store.recordFailure({...input,actual}),code('invalid_plan'));
 assert.deepEqual(store.loadPlans().plans[0],plan);
 const saved = store.recordFailure({...input,actual:'一覧に反映されない'});
 assert.deepEqual(store.recordFailure({...input,actual:'一覧に反映されない'}),saved);
 assert.throws(() => store.recordFailure({...input,actual:'異なる結果'}),code('request_reused'));
 assert.equal(saved.results[0].comment,'');
 assert.equal(saved.results[1].status,'Not Run');
 const final = store.recordFailure({...input,envId:'ios2',actual:'二重に表示',comment:'再読込後も同一',requestId:'failure-2',revision:saved.revision});
 store.close();
 const restored = open().loadPlans().plans[0];
 assert.deepEqual(restored,final);
 assert.equal(restored.results[1].actual,'二重に表示');
 assert.equal(restored.results[1].comment,'再読込後も同一');
 assert.equal(restored.history[0].after.actual,restored.results[1].actual);
});
test('a name-only draft survives restart and can be filled before it starts',t=>{
 const {store,open}=fixture(t),item=seedCase(store);
 const blank=emptyPlan(store.newPlan().id);
 assert.throws(()=>save(store,{...blank,name:' '}),code('invalid_plan'));
 const draft=save(store,{...blank,name:'予約アプリの確認'});
 assert.deepEqual([draft.state,draft.version,draft.conditions,draft.caseIds,draft.results],['Draft','',[],[],[]]);
 assert.deepEqual(draft.history.map(entry=>entry.text),['計画を作成']);
 store.close();
 const reopened=open();
 assert.deepEqual(reopened.loadPlans().plans,[draft]);

 const configured={...draft,version:'1.4.0',conditions:[env],caseIds:[item.id]};
 for(const missing of [{version:''},{conditions:[]},{caseIds:[]}]){
  assert.throws(()=>save(reopened,{...configured,...missing,state:'In Progress'}),code('invalid_plan'));
  assert.throws(()=>save(reopened,{...configured,...missing,state:'Completed'}),code('invalid_plan'));
 }
 assert.deepEqual(reopened.loadPlans().plans,[draft]);

 const withCase=save(reopened,{...draft,caseIds:[item.id]});
 assert.deepEqual(withCase.results,[]);
 const withCondition=save(reopened,{...withCase,conditions:[env]});
 assert.deepEqual(withCondition.results.map(result=>[result.caseId,result.envId,result.status]),[[item.id,env.id,'Not Run']]);
 const started=save(reopened,{...withCondition,version:configured.version,state:'In Progress'});
 assert.equal(started.state,'In Progress');
 assert.deepEqual(started.results,withCondition.results);
 assert.ok(started.history.some(entry=>entry.text==='対象バージョンを設定：1.4.0'));
 const updated=save(reopened,{...started,version:'1.4.1'});
 assert.ok(updated.history.some(entry=>entry.text==='対象バージョンを変更：1.4.0 → 1.4.1'));
});

test('an assigned case with missing instructions blocks starting a plan',t=>{
 const {store}=fixture(t), item=seedCase(store);
 const draft=save(store,proposal(store,[item]));
 const incomplete=store.save({values:{...caseValues(item),status:'Draft',steps:' '},revision:item.revision,requestId:'incomplete-assigned-case'});
 assert.throws(()=>save(store,{...draft,state:'In Progress'}),code('case_incomplete'));
 assert.deepEqual(store.loadPlans().plans,[draft]);
 store.save({values:{...caseValues(incomplete),steps:item.steps},revision:incomplete.revision,requestId:'restore-case-instructions'});
 assert.equal(save(store,{...draft,state:'In Progress'}).state,'In Progress');
});

test('version 1 migration preserves every existing case and receipt',t=>{
 const {store,open}=fixture(t),c=seedCase(store);const rows=store.db.prepare('SELECT * FROM cases').all(),receipts=store.db.prepare('SELECT * FROM case_receipts').all();
 store.db.exec(dropImportSchema+'DROP TABLE plan_receipts; DROP TABLE plan_history; DROP TABLE plan_units; DROP TABLE test_plans; DROP TABLE plan_ids; PRAGMA user_version=1;');store.close();const migrated=open();
 assert.deepEqual(migrated.db.prepare('SELECT * FROM cases').all(),rows);assert.deepEqual(migrated.db.prepare('SELECT * FROM case_receipts').all(),receipts);assert.equal(migrated.db.prepare('PRAGMA user_version').get().user_version,4);assert.equal(save(migrated,proposal(migrated,[c])).results.length,1);
});
test('version 2 migration preserves the plan, its recorded result and its revisions',t=>{
 const {store,open}=fixture(t),c=seedCase(store),before=recordFixture(store,save(store,proposal(store,[c])));
 store.db.exec(dropImportSchema+'PRAGMA user_version=2;');
 store.close();
 const migrated=open();
 assert.equal(migrated.db.prepare('PRAGMA user_version').get().user_version,4);
 assert.deepEqual(migrated.loadPlans().plans,[before]);
 assert.deepEqual(migrated.listCaseImports(),{imports:[]});
});
test('版3の不合格と履歴を保ったまま版4の関連表を追加する',t=>{
 const {store,open}=fixture(t);
 const draft=save(store,proposal(store,[seedCase(store)]));
 const active=save(store,{...draft,state:'In Progress'});
 const failed=store.recordFailure({planId:active.id,caseId:active.caseIds[0],envId:'windows',
  performer:'佐藤',actual:'空欄',comment:'確認',revision:active.revision,requestId:'old-result'});
 store.db.exec('DROP TABLE plan_bug_links; PRAGMA user_version=3;');
 store.close();
 const migrated=open();
 assert.equal(migrated.db.prepare('PRAGMA user_version').get().user_version,4);
 assert.deepEqual(migrated.db.prepare('SELECT * FROM plan_bug_links').all(),[]);
 assert.deepEqual(migrated.loadPlans().plans,[failed]);
});
test('failed additive migration rolls back schema and retains version 1 data',t=>{
 const {store,dir}=fixture(t);seedCase(store);const rows=store.db.prepare('SELECT * FROM cases').all();store.db.exec(dropImportSchema+'DROP TABLE plan_receipts; DROP TABLE plan_history; DROP TABLE plan_units; DROP TABLE test_plans; DROP TABLE plan_ids; CREATE TABLE plan_history(conflicting INTEGER); PRAGMA user_version=1;');store.close();
 assert.throws(()=>new TestStore(dir));const db=new DatabaseSync(path.join(dir,'tests.sqlite'));try{assert.equal(db.prepare('PRAGMA user_version').get().user_version,1);assert.deepEqual(db.prepare('SELECT * FROM cases').all(),rows);assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='test_plans'").get(),undefined);}finally{db.close();}
});
test('only Active cases can be added; later deprecation keeps existing membership and current definition',t=>{
 const {store}=fixture(t),active=seedCase(store),draft=seedCase(store,'下書き','','Draft'),p=save(store,proposal(store,[active]));
 assert.throws(()=>save(store,{...p,caseIds:[...p.caseIds,draft.id]}),code('case_not_active'));
 store.save({values:{...caseValues(active),status:'Deprecated',title:'最新のタイトル'},revision:1,requestId:'deprecated'});
 assert.equal(save(store,{...p,name:'名前を変更'}).caseIds[0],active.id);assert.equal(store.load().cases[0].title,'最新のタイトル');
});
test('invalid fields, dates, duplicates and result injection leave DB unchanged',t=>{
 const {store}=fixture(t),p=save(store,proposal(store,[seedCase(store)]));
 for(const change of [{start:'2026-99-99'},{start:'2026-02-30'},{conditions:[{...env,os:''}]},{conditions:[env,env]},{conditions:[env,{...env,id:'other'}]},{assignees:{'TC-999':'X'}},{name:' '},{state:'Unknown'}])assert.throws(()=>save(store,{...p,...change}),code('invalid_plan'));
 // planValues drops non-writable result fields: the public packet still rejects injected fields.
 assert.throws(()=>store.savePlan({values:{...planValues(p),results:[]},revision:1,requestId:'inject',action:'save',acknowledgeWarnings:false}),code('invalid_plan'));
 assert.deepEqual(store.loadPlans().plans,[p]);
});
test('adding and excluding unrecorded targets creates Not Run and preserves prior selection in history',t=>{
 const {store}=fixture(t),a=seedCase(store),b=seedCase(store),p=save(store,proposal(store,[a]));
 const added=save(store,{...p,caseIds:[a.id,b.id],conditions:[...p.conditions,env],assignees:{[b.id]:'担当B'}});assert.equal(added.results.length,4);
 const removed=save(store,{...added,caseIds:[b.id],assignees:{[b.id]:'担当B'},conditions:[env]});assert.equal(removed.results.length,1);assert.ok(removed.history.some(h=>h.before?.caseIds.includes(a.id)&&!h.after.caseIds.includes(a.id)));assert.equal(store.load().cases.length,2);
});
test('recorded targets cannot be removed, renamed or replaced while unrecorded pairs can be excluded',t=>{
 const {store}=fixture(t),a=seedCase(store),b=seedCase(store),p=save(store,proposal(store,[a,b]));
 store.db.prepare("UPDATE plan_units SET status='Failed',performed_by='A',performed_at='time',recorded_at='time' WHERE case_id=?").run(Number(a.id.slice(3)));
 const before=store.loadPlans().plans[0];
 for(const next of [{...before,caseIds:[b.id]},{...before,conditions:[env]},{...before,conditions:before.conditions.map(e=>({...e,version:'12'}))}])assert.throws(()=>save(store,next),code('recorded_target'));
 const kept=save(store,{...before,caseIds:[a.id]});assert.deepEqual(kept.results,before.results.filter(r=>r.caseId===a.id));
});
test('completion blocks Not Run and requires acknowledgement for unresolved results; reopen retains all results',t=>{
 const {store}=fixture(t),p=save(store,proposal(store,Array.from({length:5},()=>seedCase(store))));
 assert.throws(()=>save(store,{...p,state:'Completed'},{acknowledgeWarnings:true}),code('not_run_remaining'));assert.deepEqual(store.loadPlans().plans,[p]);
 const recorded=recordFixture(store,p,['Passed','Failed','Blocked','Skipped','Not Applicable']);
 assert.throws(()=>save(store,{...recorded,state:'Completed'}),code('completion_warning'));
 const done=save(store,{...recorded,state:'Completed'},{acknowledgeWarnings:true});assert.ok(done.history.some(h=>h.text==='計画を完了'));
 assert.throws(()=>save(store,{...done,conditions:[...done.conditions,env]}),code('plan_closed'));
 const reopened=save(store,{...done,state:'In Progress'});assert.deepEqual(reopened.results,recorded.results);assert.ok(reopened.history.some(h=>h.text==='計画を再開'));
 assert.throws(()=>save(store,{...reopened,state:'Draft'}),code('invalid_transition'));
});
test('result-free Draft deletion retains case definitions, units and audit history and cannot reuse ID',t=>{
 const {store,open}=fixture(t),p=save(store,proposal(store,[seedCase(store)])),request={action:'delete',acknowledgeWarnings:false,requestId:'delete-once',revision:p.revision,values:planValues(p)};
 const result=store.savePlan(request);assert.deepEqual(store.loadPlans().plans,[]);assert.equal(store.load().cases.length,1);assert.equal(store.db.prepare('SELECT count(*) n FROM plan_units').get().n,1);assert.ok(store.db.prepare("SELECT event FROM plan_history WHERE event LIKE '%削除'").get());
 store.close();const other=open();assert.deepEqual(other.savePlan(request),result);assert.equal(other.newPlan().id,'TP-2');assert.throws(()=>save(other,p),code('plan_deleted'));
});
test('recorded Draft and active plan cannot be deleted',t=>{
 const {store}=fixture(t),p=save(store,proposal(store,[seedCase(store)]));recordFixture(store,p);
 assert.throws(()=>save(store,p,{action:'delete'}),code('plan_delete_forbidden'));
 const started=save(store,{...p,state:'In Progress'});assert.throws(()=>save(store,started,{action:'delete'}),code('plan_delete_forbidden'));
});
test('stale concurrent update provides current plan without losing pending input',t=>{
 const {store,open}=fixture(t),p=save(store,proposal(store,[seedCase(store)])),other=open(),next=save(store,{...p,name:'先に保存'}),pending={...p,name:'後の入力'};
 assert.throws(()=>save(other,pending),e=>e.code==='plan_conflict'&&e.current.name==='先に保存');assert.equal(pending.name,'後の入力');assert.deepEqual(other.loadPlans().plans,[next]);
});
test('lost response replay survives restart and does not roll back a newer edit or duplicate history',t=>{
 const {store,open}=fixture(t),p=proposal(store,[seedCase(store)]),request={values:planValues(p),revision:null,requestId:'once',action:'save',acknowledgeWarnings:false};const first=store.savePlan(request),next=save(store,{...first,name:'最新'});store.close();const other=open();assert.deepEqual(other.savePlan(request),first);assert.deepEqual(other.loadPlans().plans,[next]);assert.throws(()=>other.savePlan({...request,values:{...request.values,name:'different'}}),code('request_reused'));
});
test('failure before receipt commits rolls back plan, units and history; same operation retries after repair',t=>{
 const {store}=fixture(t),p=save(store,proposal(store,[seedCase(store)]));store.db.exec("CREATE TRIGGER fail_plan BEFORE INSERT ON plan_receipts BEGIN SELECT RAISE(ABORT,'failure'); END;");assert.throws(()=>save(store,{...p,conditions:[...p.conditions,env]}));assert.deepEqual(store.loadPlans().plans,[p]);store.db.exec('DROP TRIGGER fail_plan');assert.equal(save(store,{...p,conditions:[...p.conditions,env]}).results.length,2);
});
test('SQLite writer lock does not lose data; save succeeds when the lock is released',t=>{
 const {store,open}=fixture(t),p=save(store,proposal(store,[seedCase(store)])),other=open();other.db.exec('BEGIN IMMEDIATE');try{assert.throws(()=>save(store,{...p,name:'retry'}));assert.deepEqual(store.loadPlans().plans,[p]);}finally{other.db.exec('ROLLBACK');}assert.equal(save(store,{...p,name:'retry'}).name,'retry');
});

test('execution fields cannot invent a performerless recorded result or an execution date for Not Run',t=>{
 const {store}=fixture(t);save(store,proposal(store,[seedCase(store)]));
 assert.throws(()=>store.db.exec("UPDATE plan_units SET status='Passed',performed_at='now',recorded_at='now'"));
 assert.throws(()=>store.db.exec("UPDATE plan_units SET performed_at='now'"));
});
test('completed plan can be archived without changing results; archived is not reopened implicitly',t=>{
 const {store}=fixture(t),p=save(store,proposal(store,[seedCase(store)])),recorded=recordFixture(store,p);
 const done=save(store,{...recorded,state:'Completed'},{acknowledgeWarnings:true}),archived=save(store,{...done,state:'Archived'});
 assert.deepEqual(archived.results,done.results);assert.throws(()=>save(store,{...archived,state:'In Progress'}),code('invalid_transition'));
});

test('3ケース × 2条件の現在の結果だけを数え、訂正後も元の不合格を残す',t=>{
 const {store,open}=fixture(t);
 const cases=[seedCase(store),seedCase(store),seedCase(store)];
 const draft=proposal(store,cases);
 draft.conditions.push(env);
 let plan=save(store,{...save(store,draft),state:'In Progress'});
 const packet=(i,envId='windows')=>({planId:plan.id,caseId:cases[i].id,envId,performer:'佐藤',requestId:crypto.randomUUID(),revision:plan.revision});
 assert.equal(resultRates(plan).pass.percent,null);
 plan=store.recordFailure({...packet(0),actual:'取消後も残った',comment:'A-101'});
 const skip={...packet(1),status:'Skipped',comment:'今回は見送り'};
 plan=store.recordOther(skip);
 assert.deepEqual(store.recordOther(skip),plan);
 assert.throws(()=>store.recordOther({...skip,status:'Blocked'}),code('request_reused'));
 plan=store.recordPass(packet(2));
 plan=store.recordOther({...packet(0,'ios'),status:'Not Applicable'});
 plan=store.recordOther({...packet(1,'ios'),status:'Blocked',comment:'端末待ち'});
 assert.deepEqual(resultRates(plan),{progress:{value:2,total:5,percent:40},pass:{value:1,total:2,percent:50}});
 assert.deepEqual(counts(plan),{Passed:1,Failed:1,Blocked:1,Skipped:1,'Not Run':1,'Not Applicable':1,retest:0,total:6});
 const failure=plan.results.find(r=>r.status==='Failed');
 const fix={...packet(0),corrector:'田中',status:'Passed'};
 assert.throws(()=>store.correctResult({...fix,corrector:' '}),code('invalid_plan'));
 assert.throws(()=>store.correctResult({...fix,status:'Not Run'}),code('invalid_plan'));
 assert.throws(()=>store.correctResult({...fix,caseId:cases[2].id,envId:'ios'}),code('plan_conflict'));
 const saved=store.correctResult(fix);
 assert.deepEqual(store.correctResult(fix),saved);
 assert.throws(()=>store.correctResult({...fix,status:'Blocked'}),code('request_reused'));
 assert.throws(()=>store.correctResult({...fix,requestId:'stale'}),code('plan_conflict'));
 assert.deepEqual(saved.history[0].before,failure);
 assert.equal(saved.history[0].corrector,'田中');
 assert.equal(saved.history[0].after.date,failure.date);
 assert.equal(saved.history[0].after.performer,'佐藤');
 assert.equal(saved.history[0].after.status,'Passed');
 assert.equal(saved.results.some(r=>r.actual),false);
 assert.equal(saved.history.length,plan.history.length+1);
 assert.deepEqual(resultRates(saved),{progress:{value:2,total:5,percent:40},pass:{value:2,total:2,percent:100}});
 assert.deepEqual(saved.caseSnapshots,plan.caseSnapshots);
 store.close();
 assert.deepEqual(open().loadPlans().plans[0],saved);
});

test('対象外のみなら両率を算出せず、訂正で不合格へ変える時も実際の結果が必要',t=>{
 const {store}=fixture(t);
 const draft=save(store,proposal(store,[seedCase(store)]));
 const plan=save(store,{...draft,state:'In Progress'});
 const data={planId:plan.id,caseId:plan.caseIds[0],envId:'windows',performer:'佐藤',requestId:'initial',revision:plan.revision};
 for(const status of ['Passed','Not Run','invalid'])assert.throws(()=>store.recordOther({...data,status}),code('invalid_plan'));
 const initial=store.recordOther({...data,status:'Not Applicable',comment:'iOS専用'});
 assert.equal(resultRates(initial).progress.percent,null);
 assert.equal(resultRates(initial).pass.percent,null);
 assert.equal(resultRates({...plan,results:[]}),null);
 const fix={...data,revision:initial.revision,requestId:'correct',corrector:'田中',status:'Failed'};
 assert.throws(()=>store.correctResult({...fix,actual:'  '}),code('invalid_plan'));
 assert.throws(()=>store.correctResult({...fix,status:'Not Applicable',comment:'iOS専用'}),code('unchanged_result'));
 const updated=store.correctResult({...fix,actual:'一覧に残った'});
 assert.equal(updated.history[0].before.comment,'iOS専用');
 assert.equal(updated.results[0].actual,'一覧に残った');
 assert.equal(resultRates(updated).pass.percent,0);
 const second=store.correctResult({...fix,revision:updated.revision,requestId:'again',actual:'再読込後も残った'});
 assert.equal(second.history[0].before.actual,'一覧に残った');
 assert.equal(second.history[0].after.actual,'再読込後も残った');
 const closed=save(store,{...second,state:'Completed'},{acknowledgeWarnings:true});
 assert.throws(()=>store.correctResult({...fix,status:'Passed',revision:closed.revision,requestId:'closed'}),code('plan_closed'));
});

test('初回内容のない旧記録では訂正と別条件への追加を拒否し、再テスト対象の数を保つ',t=>{
 const {store}=fixture(t);
 const draft=proposal(store,[seedCase(store)]);
 draft.conditions.push(env);
 const plan=save(store,{...save(store,draft),state:'In Progress'});
 store.db.exec("UPDATE plan_units SET status='Failed',performed_by='QA',performed_at='2026-12-01',recorded_at='2026-12-01',retest_required=1 WHERE condition_id='windows'");
 const original=store.loadPlans().plans[0];
 const input={planId:plan.id,caseId:plan.caseIds[0],envId:'windows',revision:plan.revision,requestId:'old',corrector:'佐藤',status:'Passed'};
 assert.throws(()=>store.correctResult(input),code('case_snapshot_missing'));
 assert.throws(()=>store.recordOther({...input,envId:'ios',performer:'田中',status:'Blocked'}),code('case_snapshot_missing'));
 assert.equal(counts(original).retest,1);
 assert.deepEqual(store.loadPlans().plans[0],original);
});

test('500ケース×5条件の率は、端数があるときに0%や100%に見せない',()=>{
 const caseIds=Array.from({length:500},(_,i)=>'TC-'+(i+1));
 const conditions=Array.from({length:5},(_,i)=>({id:'env-'+i}));
 const results=caseIds.flatMap(caseId=>conditions.map(({id:envId})=>({caseId,envId,status:'Passed'})));
 const rates=()=>{const {progress,pass}=resultRates({caseIds,conditions,results});return [progress,pass].map(formatResultRate);};
 assert.deepEqual(rates(),['100%','100%']);
 results[0].status='Not Run';
 results[1].status='Failed';
 assert.deepEqual(rates(),['99.96%','99.96%']);
 for(const row of results)row.status='Failed';
 assert.deepEqual(rates(),['100%','0%']);
 results[0].status='Passed';
 assert.deepEqual(rates(),['100%','0.04%']);
 for(const row of results.slice(1))row.status='Not Run';
 assert.deepEqual(rates(),['0.04%','100%']);
 results[0].status='Not Run';
 assert.deepEqual(rates(),['0%','—']);
 for(const row of results)row.status='Not Applicable';
 assert.deepEqual(rates(),['—','—']);
});
