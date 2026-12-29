import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {TestStore} from '../server/test-store.mjs';
import {planScope} from '../server/test-release-scope.mjs';
import {seedCase,proposal,save} from './support/test-plan-fixture.mjs';
import {candidateResult,indexRuns,recordedVersions,unitKey,unitHref} from '../dist/testing/release-scope-model.mjs';

function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(),'scope-'));
  let store = new TestStore(dir);
  t.after(()=>{ store.close(); rmSync(dir,{recursive:true,force:true}); });
  const draft = save(store,proposal(store,[seedCase(store),seedCase(store,'変更')]));
  const plan = save(store,{...draft,state:'In Progress'});
  return {store,plan,reopen(){store.close(); store=new TestStore(dir); return store;}};
}
const unit = {caseId:'TC-1',envId:'windows'};
const error = code => e=>e.code===code;

test('版4の実績と履歴をそのまま読み、必須未指定、明示した0件、変更後を区別する',t=>{
  const {store,plan,reopen} = fixture(t);
  const recorded = store.recordPass({...unit,planId:plan.id,revision:plan.revision,performer:'李',requestId:'one',build:'b7'});
  store.db.exec('DROP TABLE plan_release_scopes; PRAGMA user_version=4;');
  const migrated = reopen();
  const unset = planScope(migrated.db,1);
  assert.equal(unset.configured,false);
  assert.equal(unset.candidateBuild,null);
  const zero = planScope(migrated.db,1,{...unset,candidateBuild:' b7 ',units:[]});
  assert.equal(zero.configured,true);
  assert.equal(zero.candidateBuild,'b7');
  const {db} = reopen();
  assert.deepEqual(planScope(db,1),zero);
  const saved = planScope(db,1,{...zero,units:[unit],candidateBuild:'b8'});
  assert.equal(saved.revision,2);
  const current = reopen();
  assert.deepEqual(planScope(current.db,1),saved);
  assert.deepEqual(current.loadPlans().plans,[recorded]);
});

test('計画と対象版で分離し、同じ組の重複、存在しない条件、別タブの更新を拒否する',t=>{
  const {store,plan}=fixture(t);
  const current = () => planScope(store.db,1);
  const input = {...current(),candidateBuild:'b7',units:[unit]};
  for (const patch of [{units:[unit,unit]},{units:[{...unit,envId:'none'}]},{units:[{...unit,caseId:'TC-8'}]},
    {candidateBuild:' '},{candidateBuild:'b'.repeat(501)}]) {
    assert.throws(()=>planScope(store.db,1,{...input,...patch}),error('invalid_scope'));
  }
  const saved = planScope(store.db,1,input);
  assert.throws(()=>planScope(store.db,1,{...input,units:[]}),error('scope_conflict'));
  assert.deepEqual(current(),saved);
  const other = save(store,proposal(store,[seedCase(store,'別計画')]));
  assert.equal(planScope(store.db,Number(other.id.slice(3))).configured,false);
  const changed = save(store,{...plan,version:'2.0'});
  assert.equal(current().configured,false);
  assert.throws(()=>planScope(store.db,1,input),error('scope_conflict'));
  save(store,{...changed,version:plan.version});
  assert.deepEqual(current().units,[unit]);
  assert.throws(()=>planScope(store.db,1,saved),error('scope_conflict'));
});

test('訂正は同じ実施のビルドに属し、再テストの指定と解除は判定を変えない',t=>{
  const {store,plan}=fixture(t);
  let p = plan;
  const packet=()=>({...unit,planId:p.id,requestId:crypto.randomUUID(),performer:'青木',revision:p.revision});
  const judge=build=>candidateResult(p.results[0],indexRuns(p).get(unitKey(unit)),build);
  assert.equal(judge('B').reason,'not_run');
  p=store.recordFailure({...packet(),actual:'違う',build:'B'});
  assert.equal(judge('A').reason,'other_build');
  p=store.correctResult({...packet(),corrector:'三浦',status:'Passed'});
  const corrected=judge('B').latest;
  assert.equal(corrected.corrector,'三浦');
  assert.equal(corrected.status,'Passed');
  assert.equal(corrected.entryId,p.history[0].id);
  for(const required of [true,false,true]){
    p=store.setRetest({...packet(),required});
    assert.deepEqual(judge('B').observed,corrected);
  }
  p=store.recordRetest({...packet(),build:'A',status:'Failed',actual:'保存できない'});
  assert.deepEqual(judge('B').latest,corrected);
  assert.equal(judge('B').observed.status,'Failed');
  assert.equal(judge('B').observed.build,'A');
  assert.equal(judge('b').reason,'other_build');
  assert.equal(unitHref(p.id,unit,corrected),'/testing/plans.html?plan=TP-1&case=TC-1&env=windows&entry='+corrected.entryId);
  p=store.setRetest({...packet(),required:true});
  p=store.recordRetest({...packet(),build:'B',status:'Blocked',comment:'停止'});
  assert.equal(judge('B').reason,'blocked');
  assert.notEqual(judge('B').latest.entryId,corrected.entryId);
});

test('ビルド不明、履歴不足、組消失を未実施や候補での合格にしない',t=>{
  const {store,plan}=fixture(t);
  const p=store.recordPass({...unit,performer:'青木',planId:plan.id,revision:plan.revision,requestId:'old'});
  const runs=indexRuns(p).get(unitKey(unit));
  const judgement=candidateResult(p.results[0],runs,'B');
  assert.equal(judgement.reason,'unknown_build');
  assert.equal(judgement.latest,null);
  assert.equal(judgement.observed.build,null);
  assert.equal(candidateResult(p.results[0],undefined,'B').reason,'unknown');
  assert.equal(candidateResult(undefined,undefined,'B').reason,'missing');
});

test('同名ビルドでも対象版を分け、版変更後の訂正は元の実施に属する',t=>{
  const {store,plan,reopen}=fixture(t);
  let p=plan;
  const packet=()=>({...unit,planId:p.id,requestId:crypto.randomUUID(),performer:'青木',revision:p.revision});
  const judge=()=>candidateResult(p.results[0],indexRuns(p).get(unitKey(unit)),'B7');
  p=store.recordPass({...packet(),build:'B7'});
  const first=p.history[0].id;
  assert.equal(judge().latest.entryId,first);
  p=save(store,{...p,version:'2.0'});
  assert.equal(judge().reason,'not_run');
  assert.equal(judge().latest,null);
  p=store.setRetest({...packet(),required:true});
  p=store.recordRetest({...packet(),status:'Failed',actual:'時刻が違う',build:'B7'});
  assert.equal(judge().reason,'failed');
  p=save(store,{...p,version:plan.version});
  assert.equal(judge().latest.entryId,first);
  p=store.correctResult({...packet(),corrector:'岡田',status:'Blocked',comment:'確認中'});
  const corrected=p.history[0].id;
  assert.equal(recordedVersions(p).get(first),plan.version);
  assert.equal(recordedVersions(p).get(corrected),'2.0');
  assert.equal(judge().latest.entryId,first);
  p=save(store,{...p,version:'2.0'});
  p=reopen().loadPlans().plans[0];
  assert.equal(judge().latest.entryId,corrected);
  assert.equal(judge().reason,'blocked');
  const history=p.history;
  p={...p,history:history.filter(h=>h.after?.caseId)};
  assert.equal(judge().latest,null);
  assert.equal(judge().reason,'unknown');
  p={...p,history:history.slice(0,2)};
  assert.equal(judge().latest,null);
});
