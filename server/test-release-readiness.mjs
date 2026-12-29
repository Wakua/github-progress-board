import {loadPlan} from './test-plan-store.mjs';
import {readScope} from './test-release-scope.mjs';
import {TestStoreError} from './test-errors.mjs';
import {candidateResult,indexRuns,unitHref,unitKey} from '../dist/testing/release-scope-model.mjs';

const noCounts = () => ({required:null,passed:null,remaining:null,unknown:null});

function queryTarget(params) {
  if (!params.size) return null;
  const planId = params.get('planId');
  const build = params.get('candidateBuild');
  if (!/^TP-[1-9]\d{0,9}$/.test(planId) || params.size !== (build === null ? 1 : 2) ||
      (build !== null && (!build.trim() || build.length > 500 || /[\0\r\n]/.test(build)))) {
    throw new TestStoreError(400,'invalid_request');
  }
  return {id:Number(planId.slice(3)),build};
}

function metadata(plan, scope) {
  const {planId,version,candidateBuild,configured,revision} = scope;
  return {planId,planName:plan.name,version,candidateBuild,configured,revision};
}

function choices(db) {
  const scopes = [];
  let source = 'complete';
  const rows = db.prepare('SELECT values_json FROM test_plans WHERE deleted_at IS NULL ORDER BY id DESC').all();
  for (const row of rows) {
    try {
      const plan = JSON.parse(row.values_json);
      scopes.push(metadata(plan,readScope(db,plan)));
    } catch {
      source = 'partial';
    }
  }
  if (rows.length && !scopes.length) source = 'failed';
  return {scopes,sources:{scope:source}};
}

// 対応は履歴全体から集め、合否は候補ビルドの実施・訂正だけで決める。
function associations(plan, bugs) {
  const ids = new Map();
  let source = 'complete';
  let available;
  try {
    available = bugs?.reportIds(plan);
    if (!available) source = 'failed';
  } catch {
    source = 'failed';
  }
  for (const h of plan.history) {
    if (!h.after?.caseId || !h.after.envId || h.after.retestChanged) continue;
    for (const id of [h.reportId,h.linkedBug?.reportId]) {
      if (!id) continue;
      if (!available) continue;
      if (!available.has(id)) {
        source = 'partial';
        continue;
      }
      const key = unitKey(h.after);
      if (!ids.has(key)) ids.set(key,new Set());
      ids.get(key).add(id);
    }
  }
  return {ids,source};
}

function detail(db, bugs, target, onPlan) {
  const base = db.prepare('SELECT values_json FROM test_plans WHERE id=? AND deleted_at IS NULL').get(target.id);
  if (!base) throw new TestStoreError(404,'plan_deleted');
  const header = JSON.parse(base.values_json);
  const saved = readScope(db,header);
  if (target.build !== saved.candidateBuild) throw new TestStoreError(409,'scope_conflict');
  const output = {
    scope:metadata(header,saved), units:[], reports:[], summary:noCounts(),
    sources:{scope:'complete',results:'complete',reports:'complete'}
  };
  if (!saved.configured) return output;
  const required = new Map(saved.units.map(u=>[unitKey(u),u]));
  let plan;
  let missingLinks = false;
  try {
    try {
      plan = loadPlan(db,target.id);
    } catch {
      // 追加の関連だけが読めない場合も、実施履歴と作成元の報告を照合する。
      plan = loadPlan(db,target.id,{includeLinks:false});
      missingLinks = true;
    }
  } catch {
    output.sources.results = 'failed';
    output.sources.reports = 'failed';
    output.summary.required = required.size;
    return output;
  }
  const {ids,source} = associations(plan,bugs);
  onPlan?.(plan);
  output.sources.reports = missingLinks && source === 'complete' ? 'partial' : source;
  const rows = new Map(plan.results.map(r=>[unitKey(r),r]));
  const conditions = new Map(plan.conditions.map(env=>[env.id,env]));
  const runs = indexRuns(plan);
  const targets = new Map(required);
  for (const key of ids.keys()) {
    if (rows.has(key)) targets.set(key,rows.get(key));
    else output.sources.results = 'partial';
  }
  const titles = new Map();
  let title;
  function caseTitle(caseId) {
    const savedTitle = plan.caseSnapshots[caseId]?.title;
    if (savedTitle) return savedTitle;
    try {
      title ??= db.prepare("SELECT json_extract(values_json,'$.title') AS title FROM cases WHERE id=?");
      return title.get(Number(caseId.slice(3)))?.title ?? null;
    } catch {
      return null;
    }
  }
  const reports = new Map();
  let passed = 0, unknown = 0;
  for (const [key,{caseId,envId}] of targets) {
    const env = conditions.get(envId);
    const row = rows.get(key);
    const result = candidateResult(row,runs.get(key),saved.candidateBuild);
    const ref = {planId:plan.id,caseId,envId};
    const reportIds = [...(ids.get(key) ?? [])];
    for (const id of reportIds) {
      if (!reports.has(id)) reports.set(id,[]);
      reports.get(id).push(ref);
    }
    if (!titles.has(caseId)) {
      titles.set(caseId,caseTitle(caseId));
    }
    if (!env || !titles.get(caseId) || ['missing','unknown'].includes(result.reason)) output.sources.results = 'partial';
    output.units.push({
      ...ref,caseTitle:titles.get(caseId),condition:env ? `${env.os} ${env.version} / ${env.model}` : null,
      assignee:plan.assignees[caseId] || null, required:required.has(key), ...result,
      href:row && env ? unitHref(plan.id,ref,result.latest) : null, reportIds
    });
    if (required.has(key)) {
      if (result.reason === 'passed') passed++;
      if (['unknown_build','missing','unknown'].includes(result.reason)) unknown++;
    }
  }
  output.reports = [...reports].map(([reportId,units])=>({reportId,units}));
  output.summary = {required:required.size,passed,remaining:required.size-passed,unknown};
  return output;
}

export function releaseReadiness(getStore, bugs, params, onPlan) {
  const target = queryTarget(params);
  try {
    const db = getStore().db;
    db.exec('BEGIN');
    try {
      const response = target ? detail(db,bugs,target,onPlan) : choices(db);
      db.exec('COMMIT');
      return response;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } catch (error) {
    if (error instanceof TestStoreError) throw error;
    if (!target) return {scopes:[],sources:{scope:'failed'}};
    return {scope:null,units:[],reports:[],summary:noCounts(),
      sources:{scope:'failed',results:'failed',reports:'failed'}};
  }
}
