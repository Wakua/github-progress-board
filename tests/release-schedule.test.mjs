import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture} from './support/release-schedule-fixture.mjs';

const at = '2027-02-04T17:00';
const patch = ({key,revision},assignee=null,time=at)=>({key,revision,assignee,at:time});
async function setup(t) {
  const f = await fixture(t);
  function send(change,target=f.scope,headers={}) {
    const {planId,version,candidateBuild,revision} = target;
    const url = f.origin+'/api/testing/release-schedule?'+new URLSearchParams({planId,version,candidateBuild,revision});
    return fetch(url,{method:change?'PUT':'GET',body:change?JSON.stringify(change):undefined,
      headers:{'X-Test-Client':'1',Origin:f.origin,'Content-Type':'application/json',...headers}});
  }
  async function items(change,target) {
    const res = await send(change,target);
    assert.equal(res.status,200,await res.clone().text());
    return (await res.json()).items;
  }
  return {...f,send,items};
}

test('共通の修正と提供は各1件、再テストは報告の数に左右されず必須の組ごとに1件',async t=>{
  const {items,ids,select,units,store,bugs} = await setup(t);
  const before = [store.loadPlans(),bugs.db.prepare('SELECT * FROM reports').all()];
  const rows = await items();
  assert.deepEqual(rows.map(r=>r.stage).sort(),['fix','fix','provide','provide','publish','retest','retest','retest']);
  assert.ok(rows.every(r=>!r.assignee && !r.at));
  const [a,b,c] = rows.filter(r=>r.stage==='retest');
  assert.deepEqual([a.reportIds.length,b.reportIds.length,c.reportIds.length],[2,1,0]);
  assert.deepEqual([a.initialRun,b.initialRun,c.initialRun],[false,false,true]);
  const fix = rows.find(r=>r.stage==='fix' && r.reportId===ids[0]);
  await items(patch(rows[0]));
  await items(patch(fix,'開発側',null));
  await items(patch(a,'確認係'));
  const again = await items();
  assert.equal(again[0].at,at);
  assert.equal(again.find(r=>r.key===fix.key).at,null);
  assert.equal(again.find(r=>r.key===fix.key).assignee,'開発側');
  assert.equal(again.find(r=>r.key===a.key).assignee,'確認係');
  assert.ok(again.filter(r=>![a.key,fix.key,rows[0].key].includes(r.key)).every(r=>r.revision===0));
  assert.deepEqual([store.loadPlans(),bugs.db.prepare('SELECT * FROM reports').all()],before);
  const smaller = select('rc1',[units[1]]);
  assert.deepEqual((await items(null,smaller)).filter(r=>r.stage==='retest').map(r=>r.caseId),['TC-2']);
});

test('版、候補、必須の範囲、予定の競合と同じ保存の再送を区別する',async t=>{
  const {items,send,scope,select} = await setup(t);
  const row = (await items())[0];
  const change = patch(row);
  await items(change);
  assert.equal((await items(change))[0].revision,1);
  assert.equal((await send(patch(row,null,null))).status,409);
  assert.equal((await send(change,{...scope,version:'2.0'})).status,409);
  const next = select('rc2');
  assert.equal((await send(change)).status,409);
  assert.equal((await items(null,next))[0].at,null);
  assert.equal((await send(change,next)).status,409);
  const restored = select();
  assert.equal((await send(change)).status,409);
  assert.equal((await items(null,restored))[0].at,at);
});

for (const [reason,sql] of [
  ['関連の部分取得',"UPDATE plan_bug_links SET report_id='missing'"],
  ['報告の取得失敗','ALTER TABLE reports RENAME TO unavailable_reports'],
  ['実施条件の欠落','DELETE FROM plan_units WHERE case_id=3'],
  ['対象の取得失敗','ALTER TABLE plan_release_scopes RENAME TO unavailable_scopes']
]) {
  test(reason+'で既存予定を消さない',async t=>{
    const {store,bugs,items,send} = await setup(t);
    const row = (await items())[0];
    const updated = (await items(patch(row)))[0];
    const db = sql.includes('TABLE reports') ? bugs.db : store.db;
    db.exec(sql);
    assert.equal((await send(patch(updated,null,null))).status,503);
    assert.equal(store.db.prepare('SELECT at FROM release_schedule').get().at,at);
  });
}
test('再発後は以前の見込みを流用しない。無関係な組と公開予定は残る',async t=>{
  const {items,send,ids,bugs} = await setup(t);
  const rows = await items();
  for (const row of rows) await items(patch(row));
  const actor = bugs.sharedActor(), id = ids[0];
  const fields = ()=>({requestId:randomUUID(),revision:bugs.getReport(actor,id).revision,targetVersion:'rc1',developerNote:''});
  for(let i=0;i<3;i++) bugs.updateStatus(actor,id,fields());
  assert.ok(!(await items()).some(r=>r.reportId===id));
  bugs.recordConfirmation(actor,id,{...fields(),result:'unresolved',version:'rc1',note:''});
  const current = await items();
  for (const r of current) assert.equal(r.at,r.reportId===id || r.reportIds?.includes(id) ? null : at);
  const old = rows.find(r=>r.reportId===id);
  assert.equal((await send({...patch(old),revision:1})).status,409);
});

test('異なる接続元、入力範囲外の更新と存在しない日時を拒む',async t=>{
  const {send,items,scope} = await setup(t);
  const row = (await items())[0];
  assert.equal((await send(patch(row),scope,{Origin:'http://invalid.example'})).status,403);
  assert.equal((await send(null,scope,{'X-Test-Client':'0'})).status,403);
  for (const change of [patch(row,'担当'),patch(row,null,'2027-02-29T17:00'),{...patch(row),status:'Passed'}]) {
    assert.equal((await send(change)).status,400);
  }
  assert.equal((await items())[0].revision,0);
});
