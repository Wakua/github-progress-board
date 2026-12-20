export const PLAN_FIELDS = ['id','name','version','build','owner','purpose','start','end','issue','state','conditions','caseIds','assignees'];
export const PLAN_STATES = ['Draft','In Progress','Completed','Archived'];
export const RESULT_STATES = ['Passed','Failed','Blocked','Skipped','Not Applicable','Not Run'];
export const statusNames = {Passed:'合格',Failed:'不合格',Blocked:'保留',Skipped:'スキップ','Not Applicable':'対象外','Not Run':'未実施'};
export const clone = value => structuredClone(value);
export function emptyPlan(id='') { return {id,name:'',version:'',build:'',owner:'',purpose:'',start:'',end:'',issue:'',state:'Draft',conditions:[],caseIds:[],assignees:{}}; }
export function planValues(plan) { return Object.fromEntries(PLAN_FIELDS.map(key=>[key,clone(plan[key])])); }
export function validatePlan(plan,{allowEmptyCases=false}={}) {
  const draft=plan.state==='Draft';
  if(!plan.name.trim())return '計画名を入力してください。';
  if(!draft&&!plan.version.trim())return '対象バージョンを入力してください。';
  if((!draft&&!plan.conditions.length)||plan.conditions.some(e=>!e.os.trim()||!e.version.trim()||!e.model.trim()))return '実施条件のOS・OSバージョン・モデルを入力してください。';
  const keys=plan.conditions.map(e=>[e.os,e.version,e.model].map(s=>s.trim().toLowerCase()).join('\0'));
  if(new Set(keys).size!==keys.length)return '同じ実施条件が重複しています。';
  if(!draft&&!allowEmptyCases&&!plan.caseIds.length)return 'ケースを1件以上選んでください。';
  if(plan.start&&plan.end&&plan.start>plan.end)return '完了日は開始日以降にしてください。';
  return '';
}
export const planCaseIncomplete = '手順と期待結果がそろっていないケースがあります。テストケースを確認してください。';

export function caseHasInstructions(record) {
  return Boolean(record?.steps?.trim()&&record?.expected?.trim());
}

export function planHasIncompleteCases(plan,cases) {
  const available=new Set(cases.filter(caseHasInstructions).map(record=>record.id));
  return plan.caseIds.some(id=>!available.has(id));
}

export function counts(plan) {
  const values=Object.fromEntries(RESULT_STATES.map(s=>[s,0]));
  for(const row of plan.results)values[row.status]++;
  return {...values,total:plan.results.length,retest:plan.results.filter(r=>r.retest).length};
}
// 集計は履歴を含めず、ケースと実施条件ごとの現在の判定だけを使う。
export function resultRates(plan) {
  if (!planResultSummary(plan)) return null;
  const c = counts(plan);
  const judged = c.Passed + c.Failed;
  const target = c.total - c['Not Applicable'];
  const ratio = (value, total) => ({value, total, percent: total ? 100 * value / total : null});
  return {progress: ratio(judged, target), pass: ratio(c.Passed, judged)};
}
// 通常は小数第1位。端数が0%・100%に丸まるときだけ桁を増やす。
export function formatResultRate({value,total,percent}) {
  if (!total) return '—';
  if (!value) return '0%';
  if (value === total) return '100%';
  const rounded = Number(percent.toFixed(1));
  if (rounded > 0 && rounded < 100) return rounded + '%';
  const precise = Number(percent.toFixed(2));
  if (precise === 0) return '0.01%未満';
  if (precise === 100) return '99.99%超';
  return precise + '%';
}
export function recorded(plan,kind,id) { return plan.results.filter(r=>(kind==='case'?r.caseId:r.envId)===id&&r.recordedAt!==null).length; }
export function canDelete(plan) { return plan.state==='Draft'&&plan.results.every(r=>r.recordedAt===null); }
export function completion(plan) { const c=counts(plan);return {blocked:plan.caseIds.length===0||c['Not Run']>0,warning:c.Failed+c.Blocked+c.Skipped+c.retest>0,counts:c}; }

// 集計は保存されたケース・実施条件の組がそろっているときだけ表示する。
export function planResultSummary(plan) {
  const { caseIds, conditions, results } = plan;
  if (!Array.isArray(caseIds) || !Array.isArray(conditions) || !Array.isArray(results)) return null;
  if (!caseIds.length || !conditions.length || results.length !== caseIds.length * conditions.length) return null;
  if (caseIds.some(id => !id) || conditions.some(condition => !condition?.id)) return null;
  const cases = new Set(caseIds);
  const environments = new Set(conditions.map(condition => condition.id));
  const pairs = new Set();
  let remaining = 0;
  for (const result of results) {
    if (!result || !cases.has(result.caseId) || !environments.has(result.envId) || !RESULT_STATES.includes(result.status)) return null;
    const pair = result.caseId + ':' + result.envId;
    if (pairs.has(pair)) return null;
    pairs.add(pair);
    if (result.status === 'Not Run') remaining++;
  }
  return {
    breakdown: `${caseIds.length}ケース × ${conditions.length}条件`,
    total: results.length,
    remaining,
  };
}
