import {statusNames} from './plan-model.mjs';

export function resultEntries(plan, result) {
 return plan.history.filter(h => h.after?.caseId === result.caseId && h.after.envId === result.envId && !h.after.retestChanged);
}

export function bugFields(plan, entry) {
 const r = entry.after;
 const tc = plan.caseSnapshots[r.caseId];
 const env = plan.conditions.find(e=>e.id===r.envId);
 return [
  ['title','タイトル', (tc.title+'　'+r.actual).replace(/[\r\n]+/g,' ').slice(0,120),120],
  ['version','対象バージョン',plan.version,200],
  ['build','対象ビルド',r.build || '',500],
  ['os','OS環境',env.os+' '+env.version,1100],
  ['model','対象モデル',env.model,500],
  ['steps','再現手順',[tc.preconditions,tc.steps].filter(Boolean).join('\n'),41000],
  ['actual','実際の結果',r.actual,20000],
  ['expected','期待結果',tc.expected,20000],
 ];
}

export function bugForm(plan,entry,esc) {
 const fields = bugFields(plan,entry).map(([name,label,value,max])=>{
  const multiline = max>1100;
  const attrs = 'name="'+name+'" maxlength="'+max+'"'+(['title','actual'].includes(name)?' required':'');
  const control = multiline ? '<textarea '+attrs+' rows="3">'+esc(value)+'</textarea>'
   : '<input '+attrs+(name==='version'?' aria-describedby="report-version-limit"':'')+' value="'+esc(value)+'">';
  const warning=name==='version'?'<small id="report-version-limit" role="alert" hidden>対象バージョンを'+max+'文字以内にしてください。</small>':'';
  return '<label class="'+(multiline||name==='title'?'wide':'')+'">'+label+control+warning+'</label>';
 });
 return `<h2 id="dialog-title">バグを報告</h2><p>${plan.id} · ${entry.after.caseId} → ${esc(plan.bugRepository)}</p>
  <form id="report-failure"><div class="form-grid">${fields.join('')}</div>
  <p role="alert" hidden></p><div class="actions"><button type="button" id="back-record">記録に戻る</button>
  <button type="button" id="reload-record" hidden>再取得して確認</button>
  <button type="submit" class="primary">GitHubに報告</button></div></form>`;
}

export function reportLink(entry) {
 if (entry?.linkedBug) {
  const {reportId,repository,number}=entry.linkedBug;
  const label=repository.replaceAll('&','&amp;').replaceAll('<','&lt;');
  return `<a class="bug-link" href="/bugs/?report=${encodeURIComponent(reportId)}">関連するバグ報告を見る · ${label} #${number}</a>`;
 }
 return entry?.reportId ? `<a class="bug-link" id="report-${encodeURIComponent(entry.reportId)}" href="/bugs/?report=${encodeURIComponent(entry.reportId)}">バグ報告を見る</a>` : '';
}

export function earlierRecords(entries,esc,localTime,versionOf) {
 return entries.slice(1).map((entry,i)=>{
  const r=entry.after;
  const next=entries[i].after;
  if (!next.retestOf && !entry.reportId && !entry.linkedBug) return '';
  const state = next.retestOf ? '再テスト済み' : '訂正前';
  return `<article class="previous-run"><strong>${state} · ${statusNames[r.status]}</strong>
    <small>${esc(r.performer)} · ${esc(localTime(r.date))}</small>
    <p>対象バージョン　${versionOf(entry)}</p>
    ${[r.build && '対象ビルド　'+r.build,r.actual,r.comment].filter(Boolean).map(value=>'<p>'+esc(value)+'</p>').join('')}
    ${reportLink(entry)}</article>`;
 }).join('');
}
