import { TestStoreError } from './test-errors.mjs';
import { releaseReadiness } from './test-release-readiness.mjs';
import { readScope } from './test-release-scope.mjs';

function fail(status, code) { throw new TestStoreError(status, code); }
const conflict = () => fail(409, 'schedule_conflict');
const invalid = () => fail(400, 'invalid_schedule');
const unavailable = () => fail(503, 'schedule_incomplete');

// 日本時間、分単位。存在しない日付を翌月に繰り上げない。
function validTime(value) {
  if (value === null) return true;
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return false;
  const date = new Date(value + ':00Z');
  return Number.isFinite(+date) && date.toISOString().slice(0,16) === value;
}

function inputTarget(params) {
  const planId = params.get('planId'), version = params.get('version');
  const candidateBuild = params.get('candidateBuild'), revision = params.get('revision');
  if (params.size !== 4 || !/^TP-[1-9]\d{0,9}$/.test(planId) || !candidateBuild?.trim() ||
      !version?.trim() || !/^[1-9]\d*$/.test(revision) || !Number.isSafeInteger(Number(revision))) invalid();
  return {planId, version, candidateBuild, revision:Number(revision)};
}

function checkChange(change) {
  if (!change || Object.keys(change).sort().join() !== 'assignee,at,key,revision' ||
      typeof change.key !== 'string' || !Number.isSafeInteger(change.revision) || change.revision < 0 ||
      !validTime(change.at)) invalid();
  const name = change.assignee;
  if (name !== null && (typeof name !== 'string' || !name.trim() || name.length > 100 || /[\0\r\n]/.test(name))) invalid();
  return {assignee:name?.trim() ?? null, at:change.at};
}

// 同じ報告に対する「まだ起きる」の後は別の予定。以前の見込みは保持し、再利用しない。
function reportCycles(store, reports) {
  if (!reports.length) return new Map();
  const sql = store.db.prepare(
    "SELECT r.status, (SELECT max(id) FROM report_events WHERE report_id=r.id AND result='unresolved') AS cycle FROM reports r WHERE r.id=?"
  );
  const cycles = new Map();
  for (const {reportId} of reports) {
    const row = sql.get(reportId);
    if (!row) unavailable();
    cycles.set(reportId, row);
  }
  return cycles;
}

// 訂正は元の実施にまとめ、表示用の履歴IDは変えない。
function scheduleHistory(db,plan) {
  const linked = new Map();
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
  if(has.get('release_link_cycles')){
    const query=db.prepare('SELECT history_id,cycle FROM release_link_cycles JOIN plan_history ON id=history_id WHERE plan_id=?');
    for(const row of query.all(Number(plan.id.slice(3)))) linked.set(row.history_id,row.cycle);
  }
  const runs=new Map(),groups=new Map(),beforeLink=new Map();
  // 同じ報告が複数回関連する場合は最初の関連を使う。
  for(const h of plan.history.slice().reverse()){
    const a=h.after;
    if(!a?.caseId || !a.envId || a.retestChanged)continue;
    const group=JSON.stringify([a.caseId,a.envId]);
    if(!h.corrector || !groups.has(group))groups.set(group,[]);
    const entries=groups.get(group);
    entries.push(h.id);
    runs.set(h.id,entries);
    for(const id of [h.reportId,h.linkedBug?.reportId]){
      if(!id)continue;
      const key=JSON.stringify([a.caseId,a.envId,id]);
      if(!beforeLink.has(key))beforeLink.set(key,linked.get(h.id)??0);
    }
  }
  const schedule=has.get('release_schedule') && db.prepare('SELECT 1 FROM release_schedule WHERE item_key=?');
  const load=has.get('release_load') && db.prepare('SELECT 1 FROM release_load WHERE id=?');
  return {runs,beforeLink,saved:key=>schedule?.get(key)||load?.get(key)};
}

function scheduleItems(detail, reportStore, history) {
  const {version,candidateBuild,planId} = detail.scope;
  const cycles = reportCycles(reportStore,detail.reports);
  const items = [];
  function add(stage, identifiers, fields) {
    const key = JSON.stringify([version,candidateBuild,stage,...identifiers]);
    items.push({key,stage,...fields});
  }
  add('publish',[planId],{});
  const remaining = detail.units.filter(unit=>unit.required && unit.reason!=='passed');
  const related = new Set(remaining.flatMap(unit=>unit.reportIds));
  for (const [reportId,{cycle,status}] of cycles) {
    if (!related.has(reportId)) continue;
    if (status === 'received' || status === 'working') add('fix',[reportId,cycle],{reportId});
    if (['received','working','fixed'].includes(status)) add('provide',[reportId,cycle],{reportId});
  }
  for (const unit of remaining) {
    const {caseId,envId,caseTitle,condition,reportIds} = unit;
    // 候補での新しい実施と再発だけを区切りにする。関連報告の追加だけでは増やさない。
    const cycle = reportIds.reduce((value,id)=>{
      const event=cycles.get(id).cycle ?? 0;
      const prior=history.beforeLink.get(JSON.stringify([caseId,envId,id])) ?? 0;
      return event>prior ? Math.max(value,event) : value;
    },0);
    // 旧版で訂正後に予定や残ptを保存した場合は、そのキーを維持する。
    const entries=history.runs.get(unit.latest?.entryId) ?? [unit.latest?.entryId ?? null];
    const saved=entries.length>1 ? entries.findLast(id=>history.saved(JSON.stringify(
      [version,candidateBuild,'retest',planId,caseId,envId,id,cycle]))) : null;
    add('retest',[planId,caseId,envId,saved ?? entries[0],cycle],
      {planId,caseId,envId,caseTitle,condition,reportIds,reason:unit.reason,href:unit.href,observed:unit.observed,initialRun:unit.reason==='not_run'});
  }
  return items;
}

function readItems(db, items) {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='release_schedule'").get();
  const saved = exists && db.prepare('SELECT revision,assignee,at FROM release_schedule WHERE item_key=?');
  return items.map(item=>({...item,...(saved?.get(item.key) ?? {revision:0,assignee:null,at:null})}));
}

function saveItem(db, items, change) {
  const {assignee,at} = checkChange(change);
  const item = items.find(row=>row.key === change.key);
  if (!item) conflict();
  if (item.stage === 'publish' && assignee !== null) invalid();
  if (item.revision !== change.revision) {
    if (item.revision === change.revision + 1 && item.assignee === assignee && item.at === at) return;
    conflict();
  }
  // 公開予定の更新番号は負荷の対象期間も区別する。同じ日時の再保存で期間を切り替えない。
  if (item.stage === 'publish' && item.at === at) return;
  db.exec('CREATE TABLE IF NOT EXISTS release_schedule(item_key TEXT PRIMARY KEY, revision INTEGER NOT NULL, assignee TEXT, at TEXT) STRICT');
  db.prepare('INSERT INTO release_schedule(item_key,revision,assignee,at) VALUES(?,1,?,?) ' +
    'ON CONFLICT(item_key) DO UPDATE SET revision=revision+1,assignee=excluded.assignee,at=excluded.at')
    .run(item.key,assignee,at);
  Object.assign(item,{assignee,at,revision:item.revision+1});
}

export function releaseSchedule(getStore, bugs, reportStore, params, change = undefined, load = null) {
  const target = inputTarget(params);
  const {planId,version,candidateBuild,revision} = target;
  const id = Number(planId.slice(3));
  const db = getStore().db;
  const plan = db.prepare('SELECT revision FROM test_plans WHERE id=? AND deleted_at IS NULL');
  const before = plan.get(id);
  let planData;
  const detail = releaseReadiness(getStore,bugs,new URLSearchParams({planId,candidateBuild}),value=>{planData=value;});
  if (!detail.scope) unavailable();
  if (!detail.scope.configured || detail.scope.version !== version || detail.scope.revision !== revision) conflict();
  const required = detail.units.filter(row=>row.required === true);
  const passed = required.filter(row=>row.reason === 'passed').length;
  if (Object.values(detail.sources).some(state=>state !== 'complete') ||
      detail.units.some(row=>!row.href || row.planId !== planId) ||
      new Set(required.map(row=>JSON.stringify([row.caseId,row.envId]))).size !== required.length ||
      detail.summary.required !== required.length || detail.summary.passed !== passed ||
      detail.summary.remaining !== required.length-passed) unavailable();
  // #371 の取得後に別の接続が計画や対象を変更していないか、書き込み前に再照合する。
  db.exec(change === undefined ? 'BEGIN' : 'BEGIN IMMEDIATE');
  try {
    const current = readScope(db,{id:planId,version});
    if (!before || plan.get(id)?.revision !== before.revision || current.revision !== revision ||
        current.candidateBuild !== candidateBuild) conflict();
    const items = readItems(db,scheduleItems(detail,reportStore,scheduleHistory(db,planData)));
    if (!load && change !== undefined) saveItem(db,items,change);
    const response = load ? load(db,target,items,change) : {scope:target,items};
    db.exec('COMMIT');
    return response;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
