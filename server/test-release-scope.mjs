import { TestStoreError } from './test-errors.mjs';
import { loadPlan } from './test-plan-store.mjs';
import { unitKey } from '../dist/testing/release-scope-model.mjs';

export function createScopeSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS plan_release_scopes(
    plan_id INTEGER NOT NULL REFERENCES test_plans(id),
    version TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK(revision>0),
    build TEXT NOT NULL,
    units_json TEXT NOT NULL CHECK(json_valid(units_json)),
    PRIMARY KEY(plan_id,version))`);
}

export function readScope(db, plan) {
  const row = db.prepare('SELECT revision, build, units_json FROM plan_release_scopes WHERE plan_id=? AND version=?')
    .get(Number(plan.id.slice(3)),plan.version);
  return {
    planId:plan.id, version:plan.version, planRevision:plan.revision,
    configured:!!row, revision:row?.revision ?? 0, candidateBuild:row?.build ?? null,
    units:row ? JSON.parse(row.units_json) : []
  };
}

function normalize(plan, data) {
  const invalid = () => { throw new TestStoreError(400,'invalid_scope'); };
  if (!plan.version || typeof data.candidateBuild !== 'string' || !data.candidateBuild.trim() ||
      data.candidateBuild.length > 500 || /[\0\r\n]/.test(data.candidateBuild) ||
      !Array.isArray(data.units) || data.units.length > plan.results.length) invalid();
  const allowed = new Set(plan.results.map(unitKey));
  const units = data.units.map(unit => {
    if (typeof unit?.caseId !== 'string' || typeof unit.envId !== 'string' ||
        unit.caseId.includes('|') || unit.envId.includes('|') || !allowed.delete(unitKey(unit))) invalid();
    return {caseId:unit.caseId,envId:unit.envId};
  });
  return {build:data.candidateBuild.trim(), units};
}

// 計画と公開条件の両方を、同じトランザクション内で照合する。
export function planScope(db, id, data = undefined) {
  const saving = data !== undefined;
  db.exec(saving ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const plan = loadPlan(db,id,{includeHistory:false});
    if (!plan) throw new TestStoreError(404,'plan_deleted');
    let scope = readScope(db,plan);
    if (saving) {
      if (data?.version !== plan.version || data.planRevision !== plan.revision ||
          data.revision !== scope.revision) {
        // 応答だけが失われた直後の同じ PUT は、書き直さず保存済みの値を返す。
        if (data?.version === plan.version && data.planRevision === plan.revision &&
            Number.isInteger(data.revision) && data.revision === scope.revision - 1 &&
            typeof data.candidateBuild === 'string' && data.candidateBuild.trim() === scope.candidateBuild &&
            JSON.stringify(data.units) === JSON.stringify(scope.units)) {
          db.exec('COMMIT');
          return scope;
        }
        throw new TestStoreError(409,'scope_conflict',scope);
      }
      const {build, units} = normalize(plan,data);
      db.prepare(`INSERT INTO plan_release_scopes(plan_id,version,revision,build,units_json)
        VALUES(?,?,1,?,?) ON CONFLICT(plan_id,version) DO UPDATE SET
        revision=revision+1, build=excluded.build, units_json=excluded.units_json`)
        .run(id,plan.version,build,JSON.stringify(units));
      scope = readScope(db,plan);
    }
    db.exec('COMMIT');
    return scope;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
