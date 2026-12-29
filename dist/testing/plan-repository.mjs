import { planCaseIncomplete } from './plan-model.mjs';

const messages={
 invalid_scope:'候補ビルドと選択した組を確認してください。',
 scope_conflict:'計画または公開条件が変更されました。入力を控えてから計画を再取得してください。',
 bug_unavailable:'この報告は関連付けられません。候補を再取得してください。',
 bug_destination:'バグ報告の登録先を確認してから計画を再取得してください。',
 report_exists:'この結果は報告済みです。再取得して報告を確認してください。',
 unchanged_result:'訂正する内容を変更してください。',
 invalid_plan:'入力内容を確認してください。入力は残っています。',
 plan_conflict:'別の変更が保存されています。入力を残したまま最新内容と比較してください。',
 plan_deleted:'この計画は削除されています。入力を控えてから再取得してください。',
 recorded_target:'結果を記録したケース・実施条件は外したり差し替えたりできません。',
 case_not_active:'追加するケースの状態が変わっています。最新の一覧を取得してください。',
 case_changed:'ケースが変更されました。再取得して手順と期待結果を確認してください。',
 case_snapshot_missing:'記録時のケース内容がないため実施できません。',
 case_incomplete:planCaseIncomplete,
 case_missing:'追加するケースが見つかりません。最新の一覧を取得してください。',
 plan_delete_forbidden:'削除できるのは結果のないDraft計画だけです。',
 plan_closed:'計画を再開してから、ケースや実施条件を変更してください。',
 not_run_remaining:'未実施の結果が残っているため、計画を完了できません。',
 completion_warning:'不合格・保留・スキップ・再テスト待ちを確認してから完了してください。',
 invalid_transition:'この状態へは変更できません。最新の計画を確認してください。',
 request_reused:'保存要求が一致しません。入力を控えてから再取得してください。',
 store_unavailable:'保存先を利用できません。入力は残っています。復旧後に再試行してください。',
};
export function createPlanRepository({fetchImpl=fetch}={}) {
 async function request(url,method='GET',body){
  let response,value;
  try{response=await fetchImpl(url,{method,headers:{'x-test-client':'1',...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});value=await response.json();}
  catch{throw new Error('サーバーから応答を受け取れませんでした。入力は残っています。');}
  if(!response.ok)throw Object.assign(new Error(messages[value?.error]||'操作を完了できませんでした。入力は残っています。'),{status:response.status,code:value?.error,current:value?.current});
  return value;
 }
 return {
  async load(){const [plans,cases]=await Promise.all([request('/api/testing/plans'),request('/api/testing/cases')]);return {...plans,...cases};},
  loadScope:id=>request('/api/testing/plans/'+id+'/release-scope'),
  saveScope:(id,data)=>request('/api/testing/plans/'+id+'/release-scope','PUT',data),
  loadCases:async()=>(await request('/api/testing/cases')).cases,
  newPlan:()=>request('/api/testing/plan-ids','POST',{}),
  existingBugs:()=>request('/api/testing/plan-results/bug-link'),
  linkBug:packet=>request('/api/testing/plan-results/bug-link','PUT',packet),
  reportBug:packet=>request('/api/testing/plan-results/bug','POST',packet),
  setRetest:packet=>request('/api/testing/plan-results/require','PUT',packet),
  recordRetest:packet=>request('/api/testing/plan-results/retest','PUT',packet),
  recordOther:packet=>request('/api/testing/plan-results/other','PUT',packet),
  correctResult:packet=>request('/api/testing/plan-results/correct','PUT',packet),
  recordFailure:packet=>request('/api/testing/plan-results/fail','PUT',packet),
  recordPass:packet=>request('/api/testing/plan-results/pass','PUT',packet),
  save:packet=>request('/api/testing/plans','PUT',packet)
 };
}
