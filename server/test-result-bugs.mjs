import {createHash} from 'node:crypto';
import {parseBugRepository} from './bug-github-client.mjs';
import {loadPlan} from './test-plan-store.mjs';
import {TestStoreError} from './test-errors.mjs';

// 結果を保存した時の履歴を受付キーにする。別の実施・別条件・訂正後の不合格と取り違えない。
function key(plan,entry) {
  const {caseId,envId,date} = entry.after;
  const source = [plan.id,caseId,envId,date,entry.id,entry.at];
  return 'test-result:' + createHash('sha256').update(JSON.stringify(source)).digest('hex');
}

export function resultBugs(store, worker, allowedRepository) {
  let allowed;
  try { allowed=parseBugRepository(allowedRepository); }
  catch { allowed=null; } // 不正な許可先でも結果の保存は妨げない。
  const repository = allowed && worker?.client.repository === allowed ? allowed : null;
  function annotate(plans, linkedIds = []) {
    if (!store || !plans.length) return;
    // 計画を開いただけでバグ管理に利用者を作らない。
    const reports = store.db.prepare(`SELECT id,request_id,reporter_id FROM reports
      WHERE (reporter_id='local-shared' AND request_id GLOB 'test-result:*')
         OR id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(linkedIds));
    const ids = new Map(reports.filter(row=>row.reporter_id==='local-shared').map(row=>[row.request_id,row.id]));
    for (const plan of plans) {
      if (repository) plan.bugRepository = repository;
      if (!ids.size) continue;
      for (const h of plan.history || []) {
        if (h.after?.status !== 'Failed' || h.after.retestChanged) continue;
        const reportId = ids.get(key(plan,h));
        if (reportId) h.reportId = reportId;
      }
    }
    return new Set(reports.map(row=>row.id));
  }
  function reportIds(plan) {
    return annotate([plan],plan.history.flatMap(h=>h.linkedBug ? [h.linkedBug.reportId] : []));
  }
  function failure(db, input) {
    if (!repository || repository !== input?.repository) throw new TestStoreError(403,'bug_destination');
    const {planId,caseId,envId,revision,entryId} = input;
    if (typeof planId !== 'string' || !/^TP-[1-9]\d{0,9}$/.test(planId)) throw new TestStoreError(400,'invalid_plan');
    const plan = loadPlan(db, Number(planId.slice(3)));
    const entry = plan?.history.find(h=>h.after?.caseId===caseId && h.after.envId===envId && !h.after.retestChanged);
    if (!plan || !entry || entry.id!==entryId || plan.revision!==revision || entry.after.status!=='Failed' ||
        !plan.caseSnapshots[caseId] || !plan.results.some(r=>r.caseId===caseId && r.envId===envId && r.status==='Failed')) {
      throw new TestStoreError(409,'plan_conflict',plan);
    }
    const earlier = plan.history.filter(h=>h.after?.caseId===caseId && h.after.envId===envId && !h.after.retestChanged);
    annotate([plan]);
    for (const h of earlier) {
      if (h.id!==entryId && (h.reportId || h.linkedBug)) throw new TestStoreError(409,'report_exists');
      if (!h.corrector) break;
    }
    return {plan,entry};
  }

  // 検索も保存も、許可先に登録済みの不具合だけを同じ条件で照合する。
  function candidates() {
    if (!store || !repository) throw new TestStoreError(403,'bug_destination');
    const rows=store.db.prepare(`SELECT r.id AS reportId,r.body,r.version,q.issue_number AS number
      FROM reports r JOIN registration_queue q ON q.report_id=r.id
      WHERE r.kind='bug' AND q.state='registered' AND q.repository=? AND q.issue_number>0
      ORDER BY q.issue_number DESC`).all(repository);
    return rows.map(({body,...row})=>({...row,repository,title:body.trim().split(/\r?\n/)[0]}));
  }
  function link(db,input) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const {plan,entry}=failure(db,input);
      const {reportId,number}=input;
      if (entry.reportId || (entry.linkedBug && (entry.linkedBug.reportId!==reportId ||
          entry.linkedBug.repository!==repository || entry.linkedBug.number!==number))) {
        throw new TestStoreError(409,'report_exists');
      }
      if (!candidates().some(row=>row.reportId===reportId && row.number===number)) {
        throw new TestStoreError(409,'bug_unavailable');
      }
      if (!entry.linkedBug) {
        db.prepare('INSERT INTO plan_bug_links(history_id,report_id,repository,issue_number) VALUES(?,?,?,?)')
          .run(entry.id,reportId,repository,number);
        // 関連付け以前の再発を、この組での新しい再テストの起点にしない。
        const {cycle}=store.db.prepare("SELECT max(id) AS cycle FROM report_events WHERE report_id=? AND result='unresolved'").get(reportId);
        if(cycle!=null){
          db.exec('CREATE TABLE IF NOT EXISTS release_link_cycles(history_id INTEGER PRIMARY KEY REFERENCES plan_bug_links(history_id) ON DELETE CASCADE, cycle INTEGER NOT NULL) STRICT');
          db.prepare('INSERT INTO release_link_cycles VALUES(?,?)').run(entry.id,cycle);
        }
        entry.linkedBug={reportId,repository,number};
      }
      db.exec('COMMIT');
      return plan;
    } catch(error) { db.exec('ROLLBACK'); throw error; }
  }
  function create(db,input) {
    const {plan,entry}=failure(db,input);
    if (entry.linkedBug) throw new TestStoreError(409,'report_exists');
    const {fields,planId,caseId}=input;
    const limits = {title:120,version:200,build:500,os:1100,model:500,steps:41000,actual:20000,expected:20000};
    for (const [field,limit] of Object.entries(limits)) {
      const value = fields?.[field];
      if (typeof value !== 'string' || value.length>limit || value.includes('\0')) throw new TestStoreError(400,'invalid_plan');
    }
    if (!fields.title.trim() || /[\r\n]/.test(fields.title) || !fields.actual.trim()) throw new TestStoreError(400,'invalid_plan');
    const body = [fields.title.trim(),planId+' · '+caseId+' · '+entry.after.date,
      '対象ビルド　'+(fields.build || '未入力'),'OS環境　'+fields.os,'対象モデル　'+fields.model,
      '再現手順\n'+fields.steps,'実際の結果\n'+fields.actual,'期待結果\n'+fields.expected].join('\n\n');
    const actor = store.sharedActor();
    const requestId = key(plan,entry);
    // 受付・再送の照合・登録待ちの保存はバグ管理で一度だけ行う。
    try {
      const report = store.createReport(actor,{body,reportedVersion:fields.version,requestId,uploadIds:[]},{fromTest:true});
      worker.wake();
      entry.reportId = report.id;
      plan.bugRepository = repository;
      return plan;
    } catch (error) {
      if (error.status === 409) throw new TestStoreError(409,'report_exists');
      throw error;
    }
  }
  return {annotate,reportIds,create,link,candidates};
}
