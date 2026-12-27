// 同じ組の履歴は保存順（降順）。再テストの指定と解除は実施ではない。
export const unitKey = ({caseId,envId}) => caseId + '|' + envId;

export function indexRuns(plan) {
  const runs = new Map();
  for (const {id,after,corrector,at} of plan.history) {
    if (!after?.caseId || !after.envId || after.retestChanged) continue;
    const key = unitKey(after);
    if (!runs.has(key)) runs.set(key, []);
    runs.get(key).push({
      entryId:id, build:after.build?.trim() || null, status:after.status,
      performer:after.performer, date:after.date, corrector:corrector ?? null, at
    });
  }
  return runs;
}

const reasons = {Passed:'passed', Failed:'failed', Blocked:'blocked', Skipped:'skipped', 'Not Applicable':'not_applicable'};

export function candidateResult(row, runs, candidateBuild) {
  const observed = runs?.[0] ?? null;
  const latest = runs?.find(run => run.build === candidateBuild && run.build) ?? null;
  let reason;
  if (!row) reason = 'missing';
  else if (!observed) reason = row.status === 'Not Run' ? 'not_run' : 'unknown';
  else if (latest) reason = reasons[latest.status] ?? 'unknown';
  else reason = observed.build ? 'other_build' : 'unknown_build';
  return {latest, observed, reason};
}

export function unitHref(planId, {caseId,envId}, latest) {
  const query = new URLSearchParams({plan:planId,case:caseId,env:envId});
  if (latest) query.set('entry',latest.entryId);
  return '/testing/plans.html?' + query;
}
