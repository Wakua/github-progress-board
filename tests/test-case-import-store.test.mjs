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

test('[CI-11-2] 実施条件のある下書きにActiveだけを追加し、履歴と未実施の組を作る',t=>{
  const {store}=fixture(t), original=seedCase(store), plan=save(store,proposal(store,[original]));
  assert.throws(()=>store.actOnCaseImport(importRequest([active('正常'),{...active('不正'),expected:''}],plan.id)),code('invalid_case'));
  assert.deepEqual(store.listCaseImports(),{imports:[]});
  assert.deepEqual(store.load().cases,[original]);
  const request=importRequest([active('WindowsとChrome'),{title:'macOSとSafari',status:'Draft'}],plan.id);
  const done=store.actOnCaseImport(request);
  assert.deepEqual(done,{id:1,count:2,active:1,added:1});
  const updated = currentPlan(store, plan.id);
  assert.deepEqual(updated.caseIds, [original.id, 'TC-2']);
  assert.equal(updated.results.length, 2);
  const pairs = updated.results.map(({ caseId, envId, status }) => [caseId, envId, status]);
  pairs.sort(([first], [second]) => first.localeCompare(second));
  assert.deepEqual(pairs, [[original.id, 'windows', 'Not Run'], ['TC-2', 'windows', 'Not Run']]);
  const registered = store.load().cases.slice(1);
  assert.deepEqual(registered.map(item => [item.title, item.status]), [['WindowsとChrome', 'Active'], ['macOSとSafari', 'Draft']]);
  assert.equal(registered[1].steps, '');
  const history = store.listCaseImports().imports;
  assert.equal(history.length, 1);
  assert.equal(history[0].id, done.id);
});

test('[CI-17-1][CI-17-4][CI-18-1] 0件の計画を開き直し、同じケースの復元と元計画への明示追加を確かめる',t=>{
  const db=fixture(t),store=db.store;
  const result=store.actOnCaseImport(importRequest([active('既定ブラウザー')]));
  const value=store.load().cases[0];
  const plan=save(store,{...proposal(store,[value]),name:'予約の受入',version:'2.0',build:'1',assignees:{[value.id]:'担当者'}});
  assert.equal(store.actOnCaseImport({action:'add',id:result.id,planId:plan.id,requestId:'link'}).added,0);
  const preview=store.previewCaseImportUndo(result.id);
  assert.deepEqual([preview.count,preview.planCount,preview.kept],[1,1,0]);
  const request={action:'undo',id:result.id,token:preview.token,requestId:'undo'};
  const undone=store.actOnCaseImport(request);
  const beforeRestart = currentPlan(store, plan.id);
  const after=db.restart(), empty=currentPlan(after,plan.id);
  assert.deepEqual(empty, beforeRestart);
  assert.deepEqual(empty.history.slice(-plan.history.length), plan.history);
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
  assert.deepEqual(after.load().cases.map(caseBody), [caseBody(value)]);
  const stillEmpty=currentPlan(after,plan.id);
  assert.deepEqual(stillEmpty.caseIds,[]);
  assert.equal(stillEmpty.name,'取り消し後に編集');
  assert.equal(stillEmpty.version, empty.version);
  assert.deepEqual(stillEmpty.conditions, empty.conditions);
  assert.deepEqual(stillEmpty.history.slice(-empty.history.length), empty.history);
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

test('[CI-15-2] 実施条件のない下書きでケースを外して隠し、計画を残す',t=>{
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

function emptyActivePlan(store) {
  const plan = save(store, proposal(store, []));
  const { id } = store.actOnCaseImport(importRequest([active('取り消す前に実施開始')], plan.id));
  save(store, { ...currentPlan(store, plan.id), state: 'In Progress' });
  undo(store, id, store.previewCaseImportUndo(id), 'undo-active-plan');
  return { plan, retained: currentPlan(store, plan.id) };
}

test('[CI-17-2] 取消で0件になった実施中の計画を残し、完了を拒否する',t=>{
  const { store } = fixture(t);
  const { plan, retained } = emptyActivePlan(store);
  assert.equal(retained.state,'In Progress');
  assert.deepEqual(retained.caseIds,[]);
  assert.throws(()=>save(store,{...retained,state:'Completed'}),code('invalid_plan'));
  const after = currentPlan(store, plan.id);
  assert.deepEqual(after, retained);
  assert.equal(after.name, plan.name);
  assert.equal(after.version, plan.version);
  assert.deepEqual(after.conditions, plan.conditions);
  assert.ok(after.history.some(item => item.text.includes('ケースを除外')));
  assert.deepEqual(after.history.slice(-plan.history.length), plan.history);
});

test('取消で0件になった実施中の計画も名前を変更して保存できる', t => {
  const db = fixture(t);
  const { retained } = emptyActivePlan(db.store);
  const saved = save(db.store, { ...retained, name: '実施中の計画を保持' });
  assert.equal(saved.name, '実施中の計画を保持');
  const reopened = currentPlan(db.restart(), retained.id);
  assert.equal(reopened.name, saved.name);
  assert.deepEqual(reopened.caseIds, []);
  assert.equal(reopened.state, 'In Progress');
});

test('[CI-18-4] 削除済みの元計画から別の計画にケースを追加する',t=>{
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

test('[CI-18-2] 完了した元計画を変えず、別の計画へケースを追加する',t=>{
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

test('[CI-12-3] 保存途中の失敗から再送し、取込とケースを1回分だけ残す',t=>{
  const {store}=fixture(t),base=seedCase(store), plan=save(store,proposal(store,[base]));
  const request=importRequest([active('再試行')],plan.id);
  store.db.exec("CREATE TRIGGER trip_receipt BEFORE INSERT ON test_case_import_receipts BEGIN SELECT RAISE(ABORT,'fixture'); END;");
  assert.throws(()=>store.actOnCaseImport(request));
  assert.deepEqual(store.load().cases,[base]);
  assert.deepEqual(store.listCaseImports().imports,[]);
  assert.deepEqual(currentPlan(store,plan.id),plan);
  store.db.exec('DROP TRIGGER trip_receipt');
  assert.equal(store.actOnCaseImport(request).added,1);
  assert.equal(store.listCaseImports().imports.length, 1);
  assert.deepEqual(store.load().cases.map(item => item.id), [base.id, 'TC-2']);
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

// Each decision-table column must exercise its own stated precondition.
const draftRow = title => ({ title, status: 'Draft' });
const mixedRows = () => [active('実施できる'), draftRow('手順と期待結果が空欄')];
const counts = preview => [preview.count, preview.planCount, preview.kept];

function undo(store, id, preview, requestId = 'undo') {
  return store.actOnCaseImport({ action: 'undo', id, token: preview.token, requestId });
}

function checkMixedImport(store, plan) {
  const beforeHistory = store.listCaseImports().imports;
  const beforeCases = store.load().cases;
  const beforePlans = store.loadPlans();
  const receipt = store.actOnCaseImport(importRequest(mixedRows(), plan?.id ?? null));
  const registered = store.load().cases.slice(beforeCases.length);
  assert.equal(registered.length, 2);
  assert.deepEqual(registered.map(({ title, status }) => [title, status]), [
    ['実施できる', 'Active'], ['手順と期待結果が空欄', 'Draft'],
  ]);
  const history = store.listCaseImports().imports;
  assert.equal(history.length, beforeHistory.length + 1);
  assert.equal(history[0].id, receipt.id);
  if (plan) {
    const current = currentPlan(store, plan.id);
    assert.deepEqual(current.caseIds, [...plan.caseIds, registered[0].id]);
    assert.deepEqual(current.results.filter(row => row.caseId === registered[0].id)
      .map(row => [row.envId, row.status]), plan.conditions.map(condition => [condition.id, 'Not Run']));
  } else {
    assert.deepEqual(store.loadPlans(), beforePlans);
    assert.equal(receipt.added, 0);
  }
}

test('[CI-11-1] 追加先を指定せずActiveとDraftを登録し、履歴だけを増やす', t => {
  const { store } = fixture(t);
  save(store, proposal(store, []));
  checkMixedImport(store);
});

test('[CI-11-3] 実施中の計画へActiveだけを追加し、未実施の組と取込履歴を作る', t => {
  const { store } = fixture(t);
  const plan = save(store, proposal(store, [seedCase(store)]));
  checkMixedImport(store, save(store, { ...plan, state: 'In Progress' }));
});

test('[CI-11-4] 実施条件のない下書きにActiveだけを追加し、取込履歴を作る', t => {
  const { store } = fixture(t);
  checkMixedImport(store, save(store, proposal(store, [], [])));
});

test('[CI-12-1][CI-12-2][CI-12-4] 受付キーの再送では保存を一回分に保つ', t => {
  const db = fixture(t);
  const plan = save(db.store, proposal(db.store, []));
  const request = importRequest([active('同じ受付キー')], plan.id);
  const receipt = db.store.actOnCaseImport(request);
  const snapshot = store => [store.listCaseImports(), store.load(), store.loadPlans()];
  const saved = snapshot(db.store);
  assert.equal(saved[0].imports.length, 1);
  assert.equal(saved[1].cases.length, 1);
  assert.deepEqual(saved[2].plans[0].caseIds, [saved[1].cases[0].id]);
  assert.deepEqual(db.store.actOnCaseImport(structuredClone(request)), receipt);
  assert.deepEqual(snapshot(db.store), saved);
  assert.throws(() => db.store.actOnCaseImport({ ...request, cases: [active('異なる内容')] }), code('request_reused'));
  assert.deepEqual(snapshot(db.store), saved);
  const reopened = db.restart();
  assert.deepEqual(reopened.actOnCaseImport(structuredClone(request)), receipt);
  assert.deepEqual(snapshot(reopened), saved);
});

function importedTarget(store) {
  const plan = save(store, proposal(store, []));
  const { id } = store.actOnCaseImport(importRequest([active('今回の取込')], plan.id));
  const [item] = store.load().cases;
  return { plan: currentPlan(store, plan.id), id, item };
}

function recordFailed(store, plan, item) {
  return store.recordFailure({
    planId: plan.id, caseId: item.id, envId: plan.conditions[0].id,
    performer: '架空の担当者', actual: '架空の不合格',
    caseRevision: item.revision, revision: plan.revision, requestId: 'first-result',
  });
}

test('[CI-14-1][CI-16-1] 下書きだけで使う未実施ケースを確認の件数どおり取り消す', t => {
  const { store } = fixture(t);
  const { plan, id } = importedTarget(store);
  const preview = store.previewCaseImportUndo(id);
  assert.deepEqual(counts(preview), [1, 1, 0]);
  assert.deepEqual(undo(store, id, preview), { id, count: 1, planCount: 1, kept: 0 });
  assert.deepEqual(store.load().cases, []);
  assert.deepEqual(currentPlan(store, plan.id).caseIds, []);
});

for (const { testId, label, result, reuse } of [
  { testId: 'CI-14-2', label: '別計画での利用だけ', result: false, reuse: true },
  { testId: 'CI-14-3', label: '結果の記録だけ', result: true, reuse: false },
  { testId: 'CI-14-4', label: '結果の記録と別計画での利用', result: true, reuse: true },
]) {
  test('[' + testId + '] ' + label + 'があるケースを残す', t => {
    const { store } = fixture(t);
    const { plan, id, item } = importedTarget(store);
    const other = reuse ? save(store, proposal(store, [item], [])) : null;
    const before = result
      ? recordFailed(store, save(store, { ...plan, state: 'In Progress' }), item)
      : plan;
    assert.equal(before.state, result ? 'In Progress' : 'Draft');
    assert.equal(before.results.filter(row => row.recordedAt !== null).length, result ? 1 : 0);
    assert.equal(store.loadPlans().plans.length, reuse ? 2 : 1);
    const preview = store.previewCaseImportUndo(id);
    assert.deepEqual(counts(preview), [0, 0, 1]);
    // Use the store boundary for zero eligible cases. The screen's action is undecided (Q-12).
    undo(store, id, preview);
    assert.deepEqual(store.load().cases, [item]);
    assert.deepEqual(currentPlan(store, plan.id), before);
    if (other) assert.deepEqual(currentPlan(store, other.id), other);
  });
}

for (const [id, deleted] of [['CI-15-1', false], ['CI-15-3', true]]) {
  test('[' + id + '] ' + (deleted ? '削除済みの追加先' : '追加先なし') + 'の取込を隠す', t => {
    const { store } = fixture(t);
    const plan = deleted ? save(store, proposal(store, [])) : null;
    const batch = store.actOnCaseImport(importRequest([active('結果と別計画の利用なし')], plan?.id ?? null));
    if (plan) {
      save(store, currentPlan(store, plan.id), { action: 'delete' });
      assert.equal(currentPlan(store, plan.id), undefined);
    }
    assert.equal(store.load().cases.length, 1);
    const preview = store.previewCaseImportUndo(batch.id);
    assert.deepEqual(counts(preview), [1, 0, 0]);
    assert.deepEqual(undo(store, batch.id, preview), { id: batch.id, count: 1, planCount: 0, kept: 0 });
    assert.deepEqual(store.load().cases, []);
  });
}

for (const [testId, record] of [['CI-16-2', true], ['CI-16-3', false]]) {
  test('[' + testId + '] 確認後に' + (record ? '結果だけを記録' : '別計画での利用だけを追加') + 'したら再確認を求める', t => {
    const { store } = fixture(t);
    const { plan, id, item } = importedTarget(store);
    const target = record ? save(store, { ...plan, state: 'In Progress' }) : plan;
    const preview = store.previewCaseImportUndo(id);
    assert.deepEqual(counts(preview), [1, 1, 0]);
    const changed = record ? recordFailed(store, target, item) : save(store, proposal(store, [item], []));
    const afterChange = store.loadPlans();
    assert.equal(afterChange.plans.length, record ? 1 : 2);
    assert.equal(afterChange.plans.flatMap(p => p.results).filter(row => row.recordedAt !== null).length, record ? 1 : 0);
    assert.throws(() => undo(store, id, preview), code('case_import_preview_changed'));
    assert.deepEqual(store.load().cases, [item]);
    assert.deepEqual(store.loadPlans(), afterChange);
    assert.deepEqual(currentPlan(store, changed.id), changed);
    assert.deepEqual(counts(store.previewCaseImportUndo(id)), [0, 0, 1]);
  });
}

function caseBody(item) {
  return [item.id, item.title, item.purpose, item.preconditions, item.steps, item.expected, item.cleanup];
}

function emptyAfterUndo(store, rows = [active('取り消すActive')]) {
  const plan = save(store, proposal(store, []));
  const { id } = store.actOnCaseImport(importRequest(rows, plan.id));
  const cases = store.load().cases;
  assert.deepEqual(currentPlan(store, plan.id).caseIds, cases.filter(item => item.status === 'Active').map(item => item.id));
  const preview = store.previewCaseImportUndo(id);
  undo(store, id, preview);
  assert.deepEqual(store.load().cases, []);
  const empty = currentPlan(store, plan.id);
  assert.deepEqual(empty.caseIds, []);
  return { id, cases, empty };
}

function checkRetainedPlan(before, after) {
  assert.equal(after.id, before.id);
  assert.equal(after.name, before.name);
  assert.equal(after.version, before.version);
  assert.deepEqual(after.conditions, before.conditions);
  assert.ok(before.history.some(entry => entry.text.includes('ケースを除外')));
  assert.ok(after.history.length >= before.history.length);
  assert.deepEqual(after.history.slice(-before.history.length), before.history);
}

test('[CI-17-3] 0件になった計画に別のActiveを追加し、同じ計画の実施を開始する', t => {
  const { store } = fixture(t);
  const { empty } = emptyAfterUndo(store);
  const replacement = seedCase(store, '別の有効なケース');
  const prepared = save(store, { ...empty, caseIds: [replacement.id] });
  const started = save(store, { ...prepared, state: 'In Progress' });
  checkRetainedPlan(empty, started);
  assert.equal(started.state, 'In Progress');
  assert.deepEqual(started.caseIds, [replacement.id]);
});

test('[CI-17-5] 空欄のDraftを同じIDと本文で復元し、0件の計画へ自動追加しない', t => {
  const { store } = fixture(t);
  const { id, cases, empty } = emptyAfterUndo(store, mixedRows());
  const [draft] = cases.filter(item => item.status === 'Draft');
  assert.equal(draft.steps, '');
  assert.equal(draft.expected, '');
  assert.equal(store.actOnCaseImport({ action: 'restore', id, requestId: 'restore' }).count, 2);
  const restored = store.load().cases.find(item => item.id === draft.id);
  assert.deepEqual(caseBody(restored), caseBody(draft));
  assert.deepEqual(currentPlan(store, empty.id).caseIds, []);
});

test('[CI-17-6] 復元した取込を再び取り消しても0件の計画と履歴を保持する', t => {
  const { store } = fixture(t);
  const { id, empty } = emptyAfterUndo(store);
  assert.equal(store.actOnCaseImport({ action: 'restore', id, requestId: 'restore' }).count, 1);
  const preview = store.previewCaseImportUndo(id);
  assert.deepEqual(counts(preview), [1, 0, 0]);
  assert.equal(undo(store, id, preview, 'undo-again').count, 1);
  assert.deepEqual(store.load().cases, []);
  const after = currentPlan(store, empty.id);
  checkRetainedPlan(empty, after);
  assert.deepEqual(after.caseIds, []);
});

test('[CI-18-3] 保管した元計画の内容と結果を変えず別の計画に追加する', t => {
  const { store } = fixture(t);
  const { id, plan, item } = importedTarget(store);
  const started = save(store, { ...plan, state: 'In Progress' });
  const recorded = recordFailed(store, started, item);
  const completed = save(store, { ...recorded, state: 'Completed' }, { acknowledgeWarnings: true });
  const archived = save(store, { ...completed, state: 'Archived' });
  assert.equal(archived.state, 'Archived');
  const other = save(store, proposal(store, []));
  assert.equal(store.actOnCaseImport({ action: 'add', id, planId: other.id, requestId: 'added-to-other' }).added, 1);
  assert.deepEqual(currentPlan(store, other.id).caseIds, [item.id]);
  assert.deepEqual(currentPlan(store, archived.id), archived);
});
