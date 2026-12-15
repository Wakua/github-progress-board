import {caseImportRequestTooLarge,caseImportTooLargeMessage} from './case-import-model.mjs';

const messages = {
  case_conflict: '別の変更が保存されています。入力を残したまま最新内容を確認してください。',
  request_reused: '保存要求が一致しません。入力を保全してから再読込みしてください。',
  invalid_case: '入力内容を確認してください。入力は残っています。',
  case_hidden: 'このケースは取込履歴で取り消されています。',
  invalid_case_import: '取込内容を確認してください。',
  case_import_preview_changed: '取り消し対象が変わりました。件数を確認し直してください。',
  case_import_plan_unavailable: '計画を更新できません。未完了の計画を選んでください。',
  case_import_plan_limit: '計画が500ケースを超えるため、今回は登録していません。',
  case_import_missing: '指定した取込が見つかりません。',
  case_import_too_large: caseImportTooLargeMessage,
  invalid_coverage: '入力した要因・水準と制約・検証方針の対応を確認してください。',
  coverage_case_conflict: 'ケースが更新されました。入力を控え、最新のケースを開き直してください。',
  coverage_conflict: '別の画面で分析が更新されました。入力を控え、最新の分析を開き直してください。',
  coverage_too_large: '保存できる量を超えています。分析または照合する記述の量を見直してください。',
  store_unavailable: '保存先を利用できません。入力は残っています。時間をおいて再試行してください。',
};
export function createCaseRepository({ fetchImpl = fetch } = {}) {
  async function request(url, method = 'GET', body) {
    let response, value;
    try {
      response = await fetchImpl(url, { method, headers: { 'x-test-client': '1', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      value = await response.json();
    } catch { throw new Error('サーバーから応答を受け取れませんでした。入力は残っています。'); }
    if (!response.ok) throw Object.assign(new Error(messages[value?.error] || '操作を完了できませんでした。入力は残っています。'), { status: response.status, current: value?.current });
    return value;
  }
  return {
    load: () => request('/api/testing/cases'),
    newCase: () => request('/api/testing/case-ids', 'POST', {}),
    save: value => request('/api/testing/cases', 'PUT', value),
    loadPlans: () => request('/api/testing/plans'),
    loadCoverage: () => request('/api/testing/coverage'),
    saveCoverage: value => request('/api/testing/coverage', 'PUT', value),
    loadImports: () => request('/api/testing/case-imports'),
    previewUndo: id => request('/api/testing/case-imports/' + id + '/undo'),
    saveImport: value => caseImportRequestTooLarge(value)
      ? Promise.reject(new Error(caseImportTooLargeMessage))
      : request('/api/testing/case-imports', 'POST', value)
  };
}
