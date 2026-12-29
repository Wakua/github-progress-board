// 同じ組の履歴は保存順（降順）。再テストの指定と解除は実施ではない。
export const unitKey = ({caseId,envId}) => caseId + '|' + envId;

export function recordedVersions(plan) {
  // 保存履歴を古い順に読み、実施時の対象版を計画の保存内容から確定する。
  const versions = new Map();
  const originals = new Map();
  let version = null;
  for (let i = plan.history.length - 1; i >= 0; i--) {
    const {id,after,corrector} = plan.history[i];
    if (after?.id === plan.id && !after.caseId) {
      version = after.version || null;
      continue;
    }
    if (!after?.caseId || !after.envId || after.retestChanged) continue;
    const key = unitKey(after);
    if (!corrector) originals.set(key,{version,date:after.date,performer:after.performer});
    const original = originals.get(key);
    const recordedVersion = original && original.date === after.date && original.performer === after.performer
      ? original.version : null;
    versions.set(id,recordedVersion);
  }
  return versions;
}

export function indexRuns(plan) {
  const versions = recordedVersions(plan);
  const runs = new Map();
  for (const {id,after,corrector,at} of plan.history) {
    if (!versions.has(id)) continue;
    const key = unitKey(after);
    if (!runs.has(key)) runs.set(key, []);
    const recordedVersion = versions.get(id);
    if (recordedVersion && recordedVersion !== plan.version) continue;
    runs.get(key).push({
      entryId:id, build:after.build?.trim() || null, status:after.status, version:recordedVersion,
      performer:after.performer, date:after.date, corrector:corrector ?? null, at
    });
  }
  return runs;
}

const reasons = {Passed:'passed', Failed:'failed', Blocked:'blocked', Skipped:'skipped', 'Not Applicable':'not_applicable'};

export function candidateResult(row, runs, candidateBuild) {
  const observed = runs?.[0] ?? null;
  const latest = runs?.find(run => run.version && run.build === candidateBuild && run.build) ?? null;
  let reason;
  if (!row) reason = 'missing';
  else if (!observed) reason = runs?.length === 0 || row.status === 'Not Run' ? 'not_run' : 'unknown';
  else if (!observed.version) reason = 'unknown';
  else if (latest) reason = reasons[latest.status] ?? 'unknown';
  else reason = observed.build ? 'other_build' : 'unknown_build';
  return {latest:reason === 'unknown' ? null : latest, observed, reason};
}

export function unitHref(planId, {caseId,envId}, latest) {
  const query = new URLSearchParams({plan:planId,case:caseId,env:envId});
  if (latest) query.set('entry',latest.entryId);
  return '/testing/plans.html?' + query;
}
