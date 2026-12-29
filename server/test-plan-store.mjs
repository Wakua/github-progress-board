import { createHash, randomUUID } from 'node:crypto';
import { TestStoreError } from './test-errors.mjs';
import { statusNames, RESULT_STATES, PLAN_FIELDS,PLAN_STATES,validatePlan,counts,planValues,caseHasInstructions } from '../dist/testing/plan-model.mjs';
const fail=(code='invalid_plan',status=400,current)=>{throw new TestStoreError(status,code,current);};
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const text=(v,max=500)=>typeof v==='string'&&v.length<=max&&!v.includes('\0');
const token=v=>text(v,80)&&/^[A-Za-z0-9_-]+$/.test(v);
const number=id=>Number(id.slice(3));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export function createPlanSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS plan_ids(id INTEGER PRIMARY KEY AUTOINCREMENT);
    CREATE TABLE IF NOT EXISTS test_plans(
      id INTEGER PRIMARY KEY REFERENCES plan_ids(id), values_json TEXT NOT NULL CHECK(json_valid(values_json)),
      revision INTEGER NOT NULL CHECK(revision>0), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
    CREATE TABLE IF NOT EXISTS plan_units(
      plan_id INTEGER NOT NULL REFERENCES test_plans(id), case_id INTEGER NOT NULL REFERENCES cases(id), condition_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Not Run' CHECK(status IN ('Not Run','Passed','Failed','Blocked','Skipped','Not Applicable')),
      retest_required INTEGER NOT NULL DEFAULT 0 CHECK(retest_required IN (0,1)),
      performed_by TEXT, performed_at TEXT, recorded_at TEXT,
      PRIMARY KEY(plan_id,case_id,condition_id),
      CHECK((status='Not Run' AND performed_by IS NULL AND performed_at IS NULL AND recorded_at IS NULL AND retest_required=0)
        OR (status<>'Not Run' AND performed_by IS NOT NULL AND length(trim(performed_by))>0 AND performed_at IS NOT NULL AND recorded_at IS NOT NULL)));
    CREATE TABLE IF NOT EXISTS plan_failure_details(
      plan_id INTEGER NOT NULL, case_id INTEGER NOT NULL, condition_id TEXT NOT NULL,
      actual TEXT NOT NULL CHECK(length(trim(actual))>0), comment TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(plan_id,case_id,condition_id),
      FOREIGN KEY(plan_id,case_id,condition_id) REFERENCES plan_units(plan_id,case_id,condition_id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS plan_result_notes(
      plan_id INTEGER NOT NULL, case_id INTEGER NOT NULL, condition_id TEXT NOT NULL, comment TEXT NOT NULL,
      PRIMARY KEY(plan_id,case_id,condition_id),
      FOREIGN KEY(plan_id,case_id,condition_id) REFERENCES plan_units(plan_id,case_id,condition_id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS plan_case_snapshots(
      plan_id INTEGER NOT NULL REFERENCES test_plans(id), case_id INTEGER NOT NULL REFERENCES cases(id),
      content_json TEXT NOT NULL CHECK(json_valid(content_json)), PRIMARY KEY(plan_id,case_id));
    CREATE TABLE IF NOT EXISTS plan_history(
      id INTEGER PRIMARY KEY AUTOINCREMENT, plan_id INTEGER NOT NULL REFERENCES test_plans(id),
      at TEXT NOT NULL, event TEXT NOT NULL, before_json TEXT CHECK(before_json IS NULL OR json_valid(before_json)),
      after_json TEXT CHECK(after_json IS NULL OR json_valid(after_json)));
    CREATE TABLE IF NOT EXISTS plan_corrections(
      history_id INTEGER PRIMARY KEY REFERENCES plan_history(id), corrected_by TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS plan_bug_links(
      history_id INTEGER PRIMARY KEY REFERENCES plan_history(id),
      report_id TEXT NOT NULL, repository TEXT NOT NULL, issue_number INTEGER NOT NULL CHECK(issue_number>0)) STRICT;
    CREATE INDEX IF NOT EXISTS plan_history_plan ON plan_history(plan_id,id);
    CREATE TABLE IF NOT EXISTS plan_receipts(request_id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,response_json TEXT NOT NULL CHECK(json_valid(response_json)));`);
}
function values(input) {
  if(!object(input)||Object.keys(input).length!==PLAN_FIELDS.length||Object.keys(input).some(k=>!PLAN_FIELDS.includes(k)))fail();
  for(const key of ['id','name','version','build','owner','purpose','start','end','issue','state'])if(!text(input[key],key==='purpose'?20000:key==='issue'?2000:500))fail();
  if(!/^TP-[1-9]\d{0,9}$/.test(input.id)||!PLAN_STATES.includes(input.state))fail();
  for(const key of ['start','end'])if(input[key]){
    const date=new Date(input[key]);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(input[key])||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==input[key])fail();
  }
  if(!Array.isArray(input.conditions)||input.conditions.length>20)fail();
  for(const e of input.conditions)if(!object(e)||Object.keys(e).sort().join()!=='id,model,os,version'||!token(e.id)||!['os','version','model'].every(k=>text(e[k],200)))fail();
  if(new Set(input.conditions.map(e=>e.id)).size!==input.conditions.length)fail();
  if(!Array.isArray(input.caseIds)||input.caseIds.length>500||input.caseIds.some(id=>typeof id!=='string'||!/^TC-[1-9]\d{0,9}$/.test(id))||new Set(input.caseIds).size!==input.caseIds.length)fail();
  if(!object(input.assignees)||Object.entries(input.assignees).some(([id,v])=>!input.caseIds.includes(id)||!text(v,200)))fail();
  const next=Object.fromEntries(PLAN_FIELDS.map(k=>[k,structuredClone(input[k])]));
  for(const key of ['name','version','build','owner','issue'])next[key]=next[key].trim();
  next.conditions=next.conditions.map(e=>({id:e.id,os:e.os.trim(),version:e.version.trim(),model:e.model.trim()}));
  next.assignees=Object.fromEntries(Object.entries(next.assignees).sort().map(([id,v])=>[id,v.trim()]));
  if(validatePlan(next,{allowEmptyCases:true}))fail();return next;
}
function packet(input) {
  if(!object(input)||Object.keys(input).sort().join()!=='acknowledgeWarnings,action,requestId,revision,values'||!['save','delete'].includes(input.action)||typeof input.acknowledgeWarnings!=='boolean'||!token(input.requestId))fail();
  if(input.revision!==null&&(!Number.isSafeInteger(input.revision)||input.revision<1))fail();
  return {...input,values:values(input.values)};
}
export function loadPlan(db,id,{includeDeleted=false,includeHistory=true,includeLinks=true}={}) {
  const row=db.prepare('SELECT * FROM test_plans WHERE id=?').get(id);
  if(!row||row.deleted_at&&!includeDeleted)return null;
  const plan={...JSON.parse(row.values_json),revision:row.revision};
  const conditionOrder = new Map(plan.conditions.map((condition,index)=>[condition.id,index]));
  plan.results=db.prepare('SELECT u.*,d.actual,coalesce(d.comment,n.comment) AS comment FROM plan_units u LEFT JOIN plan_failure_details d USING(plan_id,case_id,condition_id) LEFT JOIN plan_result_notes n USING(plan_id,case_id,condition_id) WHERE u.plan_id=?').all(id)
    .sort((a,b)=>a.case_id-b.case_id || conditionOrder.get(a.condition_id)-conditionOrder.get(b.condition_id))
    .map(r=>({caseId:`TC-${r.case_id}`,envId:r.condition_id,status:r.status,retest:!!r.retest_required,performer:r.performed_by,date:r.performed_at,recordedAt:r.recorded_at,...(r.actual==null?(r.comment?{comment:r.comment}:{}):{actual:r.actual,comment:r.comment})}));
  const snapshots = db.prepare('SELECT case_id,content_json FROM plan_case_snapshots WHERE plan_id=?').all(id);
  plan.caseSnapshots = Object.fromEntries(snapshots.map(row => ['TC-'+row.case_id, JSON.parse(row.content_json)]));
  if (includeHistory) plan.history=db.prepare(`SELECT id,at,event,before_json,after_json,corrected_by
    ${includeLinks ? ',report_id,repository,issue_number' : ''}
    FROM plan_history LEFT JOIN plan_corrections ON plan_corrections.history_id=id
    ${includeLinks ? 'LEFT JOIN plan_bug_links ON plan_bug_links.history_id=id' : ''}
    WHERE plan_id=? ORDER BY id DESC`).all(id).map(r=>({id:r.id,at:r.at,text:r.event,
    ...(r.report_id?{linkedBug:{reportId:r.report_id,repository:r.repository,number:r.issue_number}}:{}),
    ...(r.corrected_by?{corrector:r.corrected_by}:{}),before:r.before_json?JSON.parse(r.before_json):null,after:r.after_json?JSON.parse(r.after_json):null}));
  return plan;
}
export function readPlans(db, { includeHistory = true } = {}) {
  return { plans: db.prepare('SELECT id FROM test_plans WHERE deleted_at IS NULL ORDER BY id DESC')
    .all().map(row => loadPlan(db, row.id, { includeHistory })) };
}
export function loadPlans(db) {
  db.exec('BEGIN');
  try { const result = readPlans(db); db.exec('COMMIT'); return result; }
  catch(error){db.exec('ROLLBACK');throw error;}
}
export function newPlan(db) { return {id:`TP-${db.prepare('INSERT INTO plan_ids DEFAULT VALUES').run().lastInsertRowid}`}; }
function events(before,next) {
  if(!before){
    const created=['計画を作成'];
    if(next.caseIds.length)created.push(`ケースを追加：${next.caseIds.join('、')}`);
    if(next.conditions.length)created.push(`実施条件を設定：${next.conditions.map(e=>`${e.os} ${e.version} / ${e.model}`).join('、')}`);
    return created;
  }
  const out=[],added=next.caseIds.filter(id=>!before.caseIds.includes(id)),removed=before.caseIds.filter(id=>!next.caseIds.includes(id));
  if(added.length)out.push(`ケースを追加：${added.join('、')}`);
  if(removed.length)out.push(`ケースを除外：${removed.join('、')}`);
  if(!same(before.conditions,next.conditions))out.push('実施条件を変更');
  if(before.version!==next.version)out.push(before.version
    ? `対象バージョンを変更：${before.version} → ${next.version}`
    : `対象バージョンを設定：${next.version}`);
  if(before.state!==next.state)out.push(next.state==='Completed'?'計画を完了':['Completed','Archived'].includes(before.state)&&next.state==='In Progress'?'計画を再開':`状態を変更：${before.state} → ${next.state}`);
  if(!same(before.assignees,next.assignees))out.push('計画内の担当者を変更');
  if(['name','build','owner','purpose','start','end','issue'].some(k=>before[k]!==next[k]))out.push('計画の項目を変更');
  return out.length?out:['計画を保存'];
}
export function savePlan(db,input) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result=writePlan(db,input);
    db.exec('COMMIT');
    return result;
  }catch(error){db.exec('ROLLBACK');throw error;}
}

// 結果と同じトランザクションで計画内の最初の実施内容だけを確定する。
function freezeCase(db, plan, caseId, caseRevision) {
  if (plan.caseSnapshots[caseId]) return;
  // コピーを持たない旧記録を現在のケースで上書きしない。
  if (plan.results.some(unit => unit.caseId === caseId && unit.recordedAt !== null)) {
    fail('case_snapshot_missing',409,plan);
  }
  const row = db.prepare(`SELECT values_json,revision FROM cases WHERE id=?
    AND NOT EXISTS (SELECT 1 FROM test_case_import_members m WHERE m.case_id=cases.id AND m.hidden_at IS NOT NULL)`)
    .get(number(caseId));
  if (!row) fail('case_missing',409,plan);
  const current = JSON.parse(row.values_json);
  if (!caseHasInstructions(current)) fail('case_incomplete',409,plan);
  if (current.status !== 'Active') fail('case_not_active',409,plan);
  if (caseRevision !== undefined && caseRevision !== row.revision) fail('case_changed',409,plan);
  const {title,purpose,preconditions,steps,expected,cleanup} = current;
  db.prepare('INSERT INTO plan_case_snapshots(plan_id,case_id,content_json) VALUES(?,?,?)')
    .run(number(plan.id), number(caseId), JSON.stringify({title,purpose,preconditions,steps,expected,cleanup}));
}

export function recordTestResult(db, input, status, correcting = false, retesting = false) {
  if (!object(input) || !RESULT_STATES.includes(status) || status === 'Not Run') fail();
  const failed = status === 'Failed';
  if (failed && (!text(input.actual, 20000) || !input.actual.trim())) fail();
  if (input.comment !== undefined && !text(input.comment, 20000)) fail();
  const comment = input.comment?.trim() ?? '';
  const details = failed ? {actual:input.actual.trim(), comment}
    : status !== 'Passed' && comment ? {comment} : {};
  const actor = correcting ? input.corrector : input.performer;
  if (!token(input.requestId) || !token(input.envId) ||
      !text(input.planId, 13) || !/^TP-[1-9]\d{0,9}$/.test(input.planId) ||
      !text(input.caseId, 13) || !/^TC-[1-9]\d{0,9}$/.test(input.caseId) ||
      !text(actor, 200) || !actor.trim() ||
      !Number.isSafeInteger(input.revision) || input.revision < 1) fail();

  const { planId, caseId, envId, requestId, revision } = input;
  const author = actor.trim();
  const id = number(planId);
  if (input.build !== undefined && !text(input.build)) fail();
  const operation = retesting ? 'retest:' + status : correcting ? 'correct:' + status : failed ? 'fail' : status === 'Passed' ? 'pass' : status;
  const fingerprint = createHash('sha256').update(JSON.stringify([operation, planId, caseId, envId, revision, author, ...Object.values(details), ...(input.build !== undefined ? [{build:input.build}] : [])])).digest('hex');
  db.exec('BEGIN IMMEDIATE');
  try {
    const plan = loadPlan(db, id);
    if (!plan) fail('plan_deleted', 409);
    const receipt = db.prepare('SELECT fingerprint FROM plan_receipts WHERE request_id=?').get(requestId);
    if (receipt) {
      if (receipt.fingerprint !== fingerprint) fail('request_reused', 409);
      db.exec('COMMIT');
      return plan;
    }
    if (plan.revision !== revision) fail('plan_conflict', 409, plan);
    if (plan.state !== 'In Progress') fail('plan_closed', 409, plan);
    const before = plan.results.find(unit => unit.caseId === caseId && unit.envId === envId);
    if (retesting && !before?.retest) fail('plan_conflict',409,plan);
    if (!before || (correcting || retesting ? before.status === 'Not Run' : before.status !== 'Not Run')) fail('plan_conflict', 409, plan);
    freezeCase(db, plan, caseId, input.caseRevision);
    if (correcting && before.status === status && before.actual === details.actual && before.comment === details.comment) {
      fail('unchanged_result');
    }
    const now = new Date().toISOString();
    const keys = [id, number(caseId), envId];
    // 訂正者と訂正時刻は履歴に分け、実施者と実施日時は維持する。
    const performer = correcting ? before.performer : author;
    const date = correcting ? before.date : now;
    const retest = retesting ? false : before.retest;
    const source = plan.history.find(h => h.after?.caseId === caseId && h.after.envId === envId && !h.after.retestChanged);
    if (retesting && !source) fail('case_snapshot_missing',409,plan);
    const build = correcting ? source?.after.build : input.build?.trim();
    db.prepare(`UPDATE plan_units SET status=?, retest_required=?, performed_by=?, performed_at=?, recorded_at=?
      WHERE plan_id=? AND case_id=? AND condition_id=?`).run(status, Number(retest), performer, date, now, ...keys);
    if (correcting || retesting) {
      db.prepare('DELETE FROM plan_failure_details WHERE plan_id=? AND case_id=? AND condition_id=?').run(...keys);
      db.prepare('DELETE FROM plan_result_notes WHERE plan_id=? AND case_id=? AND condition_id=?').run(...keys);
    }
    if (failed) db.prepare('INSERT INTO plan_failure_details(plan_id,case_id,condition_id,actual,comment) VALUES(?,?,?,?,?)')
      .run(...keys, details.actual, details.comment);
    else if (details.comment) db.prepare('INSERT INTO plan_result_notes VALUES(?,?,?,?)').run(...keys, details.comment);
    db.prepare('UPDATE test_plans SET revision=revision+1, updated_at=? WHERE id=?').run(now, id);
    const after = {caseId, envId, status, retest, performer, date, recordedAt:now, ...details,
      ...(build ? {build} : {}), ...(retesting ? {retestOf:source.id,retestState:'Not Required'} : {})};
    const event = caseId + (retesting ? ' の再テストを記録' : correcting ? ' の結果を訂正' : ' の' + statusNames[status] + 'を記録');
    const entry = db.prepare('INSERT INTO plan_history(plan_id,at,event,before_json,after_json) VALUES(?,?,?,?,?)')
      .run(id, now, event, JSON.stringify(retesting ? {...before,retest:false,retestState:'Completed'} : before), JSON.stringify(after));
    if (correcting) db.prepare('INSERT INTO plan_corrections VALUES(?,?)').run(entry.lastInsertRowid, author);
    const saved = loadPlan(db, id);
    db.prepare("INSERT INTO plan_receipts VALUES(?,?,?)").run(requestId, fingerprint, JSON.stringify(after));
    db.exec('COMMIT');
    return saved;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// 同じ組の最新の結果だけを手動で切り替える。Bugの対応状況は参照しない。
export function setRetest(db, input) {
  if (!object(input) || !token(input.requestId) || !token(input.envId) ||
      !token(input.planId) || !/^TP-[1-9]\d{0,9}$/.test(input.planId) ||
      !token(input.caseId) || !/^TC-[1-9]\d{0,9}$/.test(input.caseId) ||
      typeof input.required !== 'boolean' || !Number.isSafeInteger(input.revision)) fail();
  const {planId, caseId, envId, revision, required, requestId} = input;
  const id = number(planId);
  const hash = createHash('sha256').update(JSON.stringify(['require',planId,caseId,envId,revision,required])).digest('hex');
  db.exec('BEGIN IMMEDIATE');
  try {
    const plan = loadPlan(db,id);
    if (!plan) fail('plan_deleted',409);
    const receipt = db.prepare('SELECT fingerprint FROM plan_receipts WHERE request_id=?').get(requestId);
    if (receipt && receipt.fingerprint !== hash) fail('request_reused',409);
    if (!receipt) {
      const row = plan.results.find(r=>r.caseId===caseId && r.envId===envId);
      if (plan.revision!==revision || !row?.recordedAt || row.retest===required) fail('plan_conflict',409,plan);
      if (plan.state!=='In Progress') fail('plan_closed',409,plan);
      if (!plan.caseSnapshots[caseId] || !plan.history.some(h=>h.after?.caseId===caseId && h.after.envId===envId && !h.after.retestChanged)) {
        fail('case_snapshot_missing',409,plan);
      }
      const now = new Date().toISOString();
      const after = {...row,retest:required,retestChanged:true,retestState:required?'Required':'Not Required'};
      db.prepare('UPDATE plan_units SET retest_required=? WHERE plan_id=? AND case_id=? AND condition_id=?')
        .run(Number(required),id,number(caseId),envId);
      db.prepare('UPDATE test_plans SET revision=revision+1, updated_at=? WHERE id=?').run(now,id);
      db.prepare('INSERT INTO plan_history(plan_id,at,event,before_json,after_json) VALUES(?,?,?,?,?)')
        .run(id,now,caseId+(required?' を再テスト対象に追加':' を再テスト対象から除外'),JSON.stringify(row),JSON.stringify(after));
      db.prepare('INSERT INTO plan_receipts VALUES(?,?,?)').run(requestId,hash,JSON.stringify(after));
    }
    const updated = receipt ? plan : loadPlan(db,id);
    db.exec('COMMIT');
    return updated;
  } catch(error) { db.exec('ROLLBACK'); throw error; }
}

// Imports already have a write transaction. Apply the same revision, result and history checks.
export function replaceImportedPlanCases(db,plan,caseIds) {
  const values=planValues(plan);
  values.caseIds=caseIds;
  values.assignees=Object.fromEntries(Object.entries(values.assignees).filter(([id])=>caseIds.includes(id)));
  return writePlan(db,{values,revision:plan.revision,requestId:randomUUID(),action:'save',acknowledgeWarnings:false},true);
}

function writePlan(db,input,allowEmptyImport=false) {
    const p=packet(input),v=p.values,id=number(v.id);
    const fingerprint=createHash('sha256').update(JSON.stringify([p.action,v,p.revision,p.acknowledgeWarnings])).digest('hex');
    const receipt=db.prepare('SELECT * FROM plan_receipts WHERE request_id=?').get(p.requestId);
    if(receipt){if(receipt.fingerprint!==fingerprint)fail('request_reused',409);return JSON.parse(receipt.response_json);}
    const stored=db.prepare('SELECT * FROM test_plans WHERE id=?').get(id),current=loadPlan(db,id);
    if(stored?.deleted_at)fail('plan_deleted',409);
    if((current?.revision??null)!==p.revision)fail('plan_conflict',409,current);
    if(!current&&!db.prepare('SELECT id FROM plan_ids WHERE id=?').get(id))fail();
    const now=new Date().toISOString(),revision=(current?.revision??0)+1;
    let response;
    const previous=current?JSON.parse(stored.values_json):null;
    if(p.action==='delete'){
      if(!current||current.state!=='Draft'||current.results.some(r=>r.recordedAt!==null))fail('plan_delete_forbidden',409,current);
      db.prepare('UPDATE test_plans SET deleted_at=?,updated_at=?,revision=? WHERE id=?').run(now,now,revision,id);
      db.prepare('INSERT INTO plan_history(plan_id,at,event,before_json,after_json) VALUES(?,?,?,?,NULL)').run(id,now,'結果のない下書き計画を削除',stored.values_json);
      response={id:v.id,deleted:true,revision};
    }else{
      if(!current&&v.state!=='Draft')fail();
      if(v.state!=='Draft'&&!v.caseIds.length) {
        if(v.state!=='In Progress'||current?.state!=='In Progress'||(current.caseIds.length&&!allowEmptyImport))fail();
      }
      if(current){
        // 記録済み条件の書換え・ID差替えも、除外による結果破棄と同じ境界で拒否する。
        for(const r of current.results.filter(r=>r.recordedAt!==null)){
          if(!v.caseIds.includes(r.caseId)||!same(v.conditions.find(e=>e.id===r.envId),current.conditions.find(e=>e.id===r.envId)))fail('recorded_target',409,current);
        }
        if(['Completed','Archived'].includes(current.state)&&(!same(current.caseIds,v.caseIds)||!same(current.conditions,v.conditions)))fail('plan_closed',409,current);
        if(v.state==='Draft'&&current.state!=='Draft')fail('invalid_transition',409,current);
        if(current.state==='Archived'&&v.state!=='Archived')fail('invalid_transition',409,current);
        if(v.state==='Archived'&&!['Completed','Archived'].includes(current.state))fail('invalid_transition',409,current);
      }
      const readCase=db.prepare(`SELECT values_json, EXISTS (
        SELECT 1 FROM test_case_import_members m WHERE m.case_id=cases.id AND m.hidden_at IS NOT NULL
      ) hidden FROM cases WHERE id=?`);
      for(const caseId of v.caseIds){
        const row=readCase.get(number(caseId));
        if(!row||row.hidden)fail('case_missing',409,current);
        const testCase=JSON.parse(row.values_json);
        if(!current?.caseIds.includes(caseId)&&testCase.status!=='Active')fail('case_not_active',409,current);
        if(v.state==='In Progress'&&current?.state!=='In Progress'&&!caseHasInstructions(current?.caseSnapshots[caseId] ?? testCase))fail('case_incomplete',409,current);
      }
      if(current)db.prepare('UPDATE test_plans SET values_json=?,revision=?,updated_at=? WHERE id=?').run(JSON.stringify(v),revision,now,id);
      else db.prepare('INSERT INTO test_plans(id,values_json,revision,created_at,updated_at) VALUES(?,?,?,?,?)').run(id,JSON.stringify(v),revision,now,now);
      const wanted=new Set();
      const insert=db.prepare('INSERT OR IGNORE INTO plan_units(plan_id,case_id,condition_id) VALUES(?,?,?)');
      for(const caseId of v.caseIds)for(const e of v.conditions){wanted.add(`${caseId}|${e.id}`);insert.run(id,number(caseId),e.id);}
      for(const r of current?.results??[])if(!wanted.has(`${r.caseId}|${r.envId}`))db.prepare('DELETE FROM plan_units WHERE plan_id=? AND case_id=? AND condition_id=? AND recorded_at IS NULL').run(id,number(r.caseId),r.envId);
      const saved=loadPlan(db,id);
      if(v.state==='Completed'&&current?.state!=='Completed'){
        const c=counts(saved);if(c['Not Run'])fail('not_run_remaining',409,current);
        if(c.Failed+c.Blocked+c.Skipped+c.retest>0&&!p.acknowledgeWarnings)fail('completion_warning',409,current);
      }
      for(const event of events(previous,v))db.prepare('INSERT INTO plan_history(plan_id,at,event,before_json,after_json) VALUES(?,?,?,?,?)').run(id,now,event,previous?JSON.stringify(previous):null,JSON.stringify(v));
      response=loadPlan(db,id);
    }
    db.prepare('INSERT INTO plan_receipts VALUES(?,?,?)').run(p.requestId,fingerprint,JSON.stringify(response));
    return response;
}
