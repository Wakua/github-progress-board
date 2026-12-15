import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TestStore } from '../server/test-store.mjs';
import { caseValues } from '../dist/testing/case-editor.mjs';
import { seedCase, proposal, save, recordFixture } from './support/test-plan-fixture.mjs';

function fixture(t) {
  const dir=mkdtempSync(path.join(tmpdir(),'case-imports-'));
  let store=new TestStore(dir);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  return {get store(){return store;},restart(){store.close();store=new TestStore(dir);return store;}};
}

const active=title=>({title,steps:'顧客の予約を開く',expected:'予約が表示される',status:'Active'});
const code=expected=>error=>error.code===expected;
const importRequest=(cases,planId=null, requestId='import-once')=>({action:'import',source:'PICT',cases,planId,requestId});

function currentPlan(store,id) { return store.loadPlans().plans.find(plan=>plan.id===id); }

test('import validates every case and appends only Active cases in the same transaction',t=>{
  const {store}=fixture(t), original=seedCase(store), plan=save(store,proposal(store,[original]));
  assert.throws(()=>store.actOnCaseImport(importRequest([active('正常'),{...active('不正'),expected:''}],plan.id)),code('invalid_case'));
  assert.deepEqual(store.listCaseImports(),{imports:[]});
  assert.deepEqual(store.load().cases,[original]);
  const request=importRequest([active('WindowsとChrome'),{title:'macOSとSafari',status:'Draft'}],plan.id);
  const done=store.actOnCaseImport(request);
  assert.deepEqual(done,{id:1,count:2,active:1,added:1});
  assert.deepEqual(currentPlan(store,plan.id).caseIds,[original.id,'TC-2']);
  assert.equal(currentPlan(store,plan.id).results[1].status,'Not Run');
  assert.equal(store.load().cases.at(-1).steps,'');
  assert.deepEqual(store.actOnCaseImport(structuredClone(request)),done);
  assert.throws(()=>store.actOnCaseImport({...request,cases:[active('別データ')]}),code('request_reused'));
});

test('undo keeps an empty saved plan editable, restore recovers cases without resetting the plan',t=>{
  const db=fixture(t),store=db.store;
  const result=store.actOnCaseImport(importRequest([active('既定ブラウザー')]));
  const value=store.load().cases[0];
  const plan=save(store,{...proposal(store,[value]),name:'予約の受入',version:'2.0',build:'1',assignees:{[value.id]:'担当者'}});
  assert.equal(store.actOnCaseImport({action:'add',id:result.id,planId:plan.id,requestId:'link'}).added,0);
  const preview=store.previewCaseImportUndo(result.id);
  assert.deepEqual([preview.count,preview.planCount,preview.kept],[1,1,0]);
  const request={action:'undo',id:result.id,token:preview.token,requestId:'undo'};
  const undone=store.actOnCaseImport(request);
  const after=db.restart(), empty=currentPlan(after,plan.id);
  assert.deepEqual(after.actOnCaseImport(request),undone);
  assert.deepEqual(after.load().cases,[]);
  assert.deepEqual(empty.caseIds,[]);
  assert.deepEqual(empty.assignees,{});
  assert.deepEqual(empty.results,[]);
  assert.equal(empty.name,plan.name);
  assert.equal(empty.version,plan.version);
  assert.equal(empty.build,plan.build);
  assert.deepEqual(empty.conditions,plan.conditions);
  assert.ok(empty.history.some(entry=>entry.text.includes('ケースを除外')));
  assert.throws(()=>save(after,{...empty,state:'Completed'}),code('invalid_plan'));
  assert.equal(save(after,{...empty,name:'取り消し後に編集'}).name,'取り消し後に編集');
  assert.throws(()=>save(after,{...currentPlan(after,plan.id),caseIds:[value.id]}),code('case_missing'));
  assert.throws(()=>after.save({values:caseValues(value),revision:value.revision,requestId:'stale-edit'}),code('case_hidden'));
  const restore={action:'restore',id:result.id,requestId:'restore'};
  assert.equal(after.actOnCaseImport(restore).count,1);
  assert.equal(after.actOnCaseImport(restore).count,1);
  assert.deepEqual(after.load().cases,[value]);
  const stillEmpty=currentPlan(after,plan.id);
  assert.deepEqual(stillEmpty.caseIds,[]);
  assert.equal(stillEmpty.name,'取り消し後に編集');
  assert.equal(after.actOnCaseImport({action:'add',id:result.id,planId:plan.id,requestId:'relink'}).added,1);
  assert.deepEqual(currentPlan(after,plan.id).caseIds,[value.id]);
});

test('result and reuse protection are rechecked after the undo preview',t=>{
  const {store}=fixture(t),base=seedCase(store), target=save(store,proposal(store,[base]));
  const result=store.actOnCaseImport(importRequest([active('実施した'),active('再利用'),active('未実施')],target.id));
  const [recorded,reused,unused]=store.load().cases.slice(1);
  const before=store.previewCaseImportUndo(result.id);
  const other=save(store,proposal(store,[reused],[]));
  assert.deepEqual(other.results,[]);
  store.db.prepare("UPDATE plan_units SET status='Failed',performed_by='架空の担当者',performed_at='2026-11-30',recorded_at='2026-11-30' WHERE plan_id=? AND case_id=?")
    .run(Number(target.id.slice(3)),Number(recorded.id.slice(3)));
  assert.throws(()=>store.actOnCaseImport({action:'undo',id:result.id,token:before.token,requestId:'stale'}),code('case_import_preview_changed'));
  const after=store.previewCaseImportUndo(result.id);
  assert.deepEqual([after.count,after.planCount,after.kept],[1,1,2]);
  store.actOnCaseImport({action:'undo',id:result.id,token:after.token,requestId:'undo'});
  const updated=currentPlan(store,target.id);
  assert.deepEqual(updated.caseIds,[base.id,recorded.id,reused.id]);
  assert.equal(updated.results.find(row=>row.caseId===recorded.id).status,'Failed');
  assert.deepEqual(currentPlan(store,other.id),other);
  assert.ok(!store.load().cases.some(row=>row.id===unused.id));
});

test('a draft with no conditions still owns its imported cases and can remove them',t=>{
  const {store}=fixture(t), plan=save(store,proposal(store,[],[]));
  const {id}=store.actOnCaseImport(importRequest([active('後で条件を決める')],plan.id));
  assert.equal(store.listCaseImports().imports[0].available,0);
  assert.deepEqual(currentPlan(store,plan.id).results,[]);
  const preview=store.previewCaseImportUndo(id);
  assert.deepEqual([preview.count,preview.planCount,preview.kept],[1,1,0]);
  store.actOnCaseImport({action:'undo',id,token:preview.token,requestId:'undo-empty-conditions'});
  assert.deepEqual(currentPlan(store,plan.id).caseIds,[]);
  assert.deepEqual(store.load().cases,[]);
});

test('an active plan emptied by undo retains its state but cannot complete without cases',t=>{
  const {store}=fixture(t), plan=save(store,proposal(store,[]));
  const {id}=store.actOnCaseImport(importRequest([active('取り消す前に実施開始')],plan.id));
  save(store,{...currentPlan(store,plan.id),state:'In Progress'});
  const preview=store.previewCaseImportUndo(id);
  store.actOnCaseImport({action:'undo',id,token:preview.token,requestId:'undo-active-plan'});
  const retained=currentPlan(store,plan.id);
  assert.equal(retained.state,'In Progress');
  assert.deepEqual(retained.caseIds,[]);
  assert.throws(()=>save(store,{...retained,state:'Completed'}),code('invalid_plan'));
  assert.equal(save(store,{...retained,name:'実施中の計画を保持'}).name,'実施中の計画を保持');
});

test('a deleted target neither protects imported cases from undo nor prevents adding them to a different plan',t=>{
  const {store}=fixture(t), deleted=save(store,proposal(store,[])), other=save(store,proposal(store,[]));
  const {id}=store.actOnCaseImport(importRequest([active('削除した計画に追加したケース')],deleted.id));
  const [item]=store.load().cases;
  save(store,currentPlan(store,deleted.id),{action:'delete'});
  assert.equal(currentPlan(store,deleted.id),undefined);
  const before=store.previewCaseImportUndo(id);
  assert.deepEqual([before.count,before.planCount,before.kept],[1,0,0]);
  assert.equal(store.listCaseImports().imports[0].available,1);
  assert.equal(store.actOnCaseImport({action:'add',id,planId:other.id,requestId:'add-to-other-plan'}).added,1);
  assert.deepEqual(currentPlan(store,other.id).caseIds,[item.id]);
});

test('a completed target keeps its recorded result while imported cases can be added to a different plan',t=>{
  const {store}=fixture(t), target=save(store,proposal(store,[])), other=save(store,proposal(store,[]));
  const {id}=store.actOnCaseImport(importRequest([active('実施済みのケース')],target.id));
  const recorded=recordFixture(store,currentPlan(store,target.id));
  const completed=save(store,{...recorded,state:'Completed'},{acknowledgeWarnings:true});
  const [history]=store.listCaseImports().imports;
  assert.equal(history.plan.available,false);
  assert.equal(history.available,1);
  assert.equal(store.actOnCaseImport({action:'add',id,planId:other.id,requestId:'continue-on-other-plan'}).added,1);
  assert.deepEqual(currentPlan(store,other.id).caseIds,completed.caseIds);
  assert.deepEqual(currentPlan(store,target.id),completed);
  const preview=store.previewCaseImportUndo(id);
  assert.deepEqual([preview.count,preview.planCount,preview.kept],[0,0,1]);
});

test('commit failure rolls back both import and plan; retry creates each case only once',t=>{
  const {store}=fixture(t),base=seedCase(store), plan=save(store,proposal(store,[base]));
  const request=importRequest([active('再試行')],plan.id);
  store.db.exec("CREATE TRIGGER trip_receipt BEFORE INSERT ON test_case_import_receipts BEGIN SELECT RAISE(ABORT,'fixture'); END;");
  assert.throws(()=>store.actOnCaseImport(request));
  assert.deepEqual(store.load().cases,[base]);
  assert.deepEqual(store.listCaseImports().imports,[]);
  assert.deepEqual(currentPlan(store,plan.id),plan);
  store.db.exec('DROP TRIGGER trip_receipt');
  assert.equal(store.actOnCaseImport(request).added,1);
  assert.equal(store.actOnCaseImport(request).added,1);
  assert.deepEqual(currentPlan(store,plan.id).caseIds,[base.id,'TC-2']);
});

test('同じ取込を取り消して再起動しても実施済みの訂正前後・訂正者・時刻を保持する',t=>{
 const f=fixture(t),store=f.store;
 const draft=save(store,proposal(store,[]));
 const {id}=store.actOnCaseImport(importRequest([active('取消を確認'),active('未実施の確認')],draft.id));
 const plan=save(store,{...currentPlan(store,draft.id),state:'In Progress'});
 const input={planId:plan.id,caseId:plan.caseIds[0],envId:'windows',revision:plan.revision,performer:'佐藤',requestId:'first'};
 const failed=store.recordFailure({...input,actual:'予約が残った',comment:'A-101'});
 const fixed=store.correctResult({...input,revision:failed.revision,corrector:'田中',status:'Passed',requestId:'correction'});
 const preview=store.previewCaseImportUndo(id);
 assert.equal(preview.kept,1);
 assert.equal(preview.count,1);
 store.actOnCaseImport({action:'undo',id,token:preview.token,requestId:'undo'});
 const restored=currentPlan(f.restart(),plan.id);
 assert.deepEqual(restored.caseIds,[input.caseId]);
 assert.deepEqual(restored.results,[fixed.results[0]]);
 assert.deepEqual(restored.caseSnapshots,fixed.caseSnapshots);
 const history=p=>p.history.filter(h=>h.after?.caseId===input.caseId && h.after.envId===input.envId);
 assert.equal(history(fixed).length,2);
 assert.deepEqual(history(restored),history(fixed));
 assert.equal(history(restored)[0].corrector,'田中');
 assert.equal(history(restored)[0].before.actual,'予約が残った');
});
