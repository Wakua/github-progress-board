import { recall, remember } from '../entry-state.mjs';
import {RESULT_STATES as statuses,statusNames,clone,emptyPlan,counts,resultRates,formatResultRate,planResultSummary,recorded,canDelete,completion,validatePlan as validate,planValues,planCaseIncomplete,planHasIncompleteCases,caseHasInstructions} from './plan-model.mjs';
import {createPlanRepository} from './plan-repository.mjs';
import {createPlanSession} from './plan-session.mjs';
import {canExportPlan,exportPlan,planExportUnavailable} from './plan-export.mjs';
import {mountCaseEditor} from './case-view.mjs';
import {createCaseRepository} from './repository.mjs';
import {relatedRequirements,resultBodyState} from './result-context.mjs';
import {resultEntries,bugForm,reportLink,earlierRecords} from './result-bug.mjs';
import {recordedVersions} from './release-scope-model.mjs';
import {openScope,showEvidence} from './release-scope.mjs';
const planRepository=createPlanRepository();
const session=createPlanSession(planRepository);
let cases=[],busy=false,loadError=null,saveError=null,retryAction=null;
const app=document.querySelector('#app'),modal=document.querySelector('#modal');
const caseModal=document.querySelector('#plan-case-modal');
let dialogTriggerId='';
let plans=[],selected=null,view='empty',draft=null,sidebar=true,filter='',query='',error='';
const stalePlanIds=new Set();
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const findCase=id=>cases.find(c=>c.id===id)||{id,title:id,category:''};
function executionCase(plan,id) {
 const live = findCase(id);
 const snapshot = plan.caseSnapshots?.[id];
 if (snapshot) return {...snapshot,id,category:live.category};
 if (recorded(plan,'case',id)) return {id,title:'記録時の内容なし',unavailable:'記録時の内容なし'};
 if (!live.revision) return {...live,unavailable:'ケースを再取得してください'};
 if (live.status !== 'Active' || !caseHasInstructions(live)) return {...live,unavailable:'ケースを確認してください'};
 return live;
}
const current=()=>plans.find(p=>p.id===selected);
const envName=e=>`${e.os} ${e.version} / ${e.model}`;
function planVersion({version}) {
 if (!version) return '対象バージョン未設定';
 return esc(version.startsWith('v') ? version : 'v' + version);
}
const stateName={Draft:'下書き', 'In Progress':'実施中',Completed:'完了',Archived:'保管済み'};
const el=id=>document.getElementById(id);
let noticeTimer;
function clearNotice(){clearTimeout(noticeTimer);el('notice').textContent='';}
function notify(text){clearNotice();el('notice').textContent=text;noticeTimer=setTimeout(clearNotice,5000);}
function focus(id){requestAnimationFrame(()=>el(id)?.focus());}
function on(id,event,handler){el(id)?.addEventListener(event,handler);}
function badge(s){return `<span class="badge ${s.replaceAll(' ','')}">${esc(stateName[s]||statusNames[s]||s)}</span>`;}
function showDialog(title,body,setup){
 dialogTriggerId=document.activeElement?.id||'';
 modal.innerHTML=`<h2 id="dialog-title">${title}</h2>${body}`;modal.showModal();
 modal.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>modal.close());
 setup?.();
}
function confirmAction(title,body,label,action,danger=false){
 showDialog(title,`${body}<div class="actions"><button data-close autofocus>戻る</button><button id="confirm" class="${danger?'danger':'primary'}">${label}</button></div>`,()=>on('confirm','click',()=>{modal.close();action();}));
}
function navigation(action){if(busy)return;const go=()=>{clearError();retryAction=null;action();};if(view==='create')confirmAction('入力を破棄しますか？','<p>作成中の計画は保存されていません。</p>','破棄する',go,true);else go();}
function syncInspectionPlan(id) {
 if((!requirementId && !params.has('entry')) || !params.get('plan') || params.has('report')) return;
 const url=new URL(location.href);
 if(url.searchParams.get('plan')===id) return;
 url.searchParams.set('plan',id);
 url.searchParams.delete('case');
 url.searchParams.delete('env');
 url.searchParams.delete('entry');
 history.replaceState(history.state,'',url);
}
function openPlan(id){navigation(()=>{
 if(stalePlanIds.has(id)){
  if(view==='create'){draft=null;selected=null;view='empty';render();}
  return load(id,{switchPlan:true});
 }
 selected=id;view='detail';error='';if(innerWidth<=800)sidebar=false;render('plan-title');
 if(current()) syncInspectionPlan(id);
});}
function newPlan(){navigation(async()=>{busy=true;setBusy();try{const reserved=await session.newPlan();draft=emptyPlan(reserved.id);view='create';error='';filter='';query='';saveError=null;if(innerWidth<=800)sidebar=false;render('name');}catch(cause){saveError=cause;retryAction=newPlan;render();}finally{busy=false;setBusy();}});}
function planRow(plan, entry) {
 const summary = planResultSummary(plan);
 const remaining = summary
   ? `<span>${summary.breakdown}</span><span>未実施 ${summary.remaining}/${summary.total}</span>`
   : '';
 const currentPlan = selected === plan.id && view === 'detail';
 return `<button class="plan-row" id="plan-${plan.id}" data-plan="${plan.id}" aria-current="${currentPlan}">
   <span class="plan-info">
     <small><span>${plan.id}</span><span>${stateName[plan.state]}</span></small>
     <strong>${esc(plan.name)}</strong>
     <small><span>${planVersion(plan)}</span>${remaining}</small>
   </span>
   ${entry ? '<span class="open-plan">開く <span aria-hidden="true">→</span></span>' : ''}
 </button>`;
}

function entryFocus() {
 return plans.length ? 'plan-' + plans[0].id : 'new';
}

function render(focusId){
 const p=current();
 const entry = view === 'empty';
 const showList = entry || sidebar;
 const firstPlan = entry && !plans.length;
 const createButton = `<button id="new" ${firstPlan ? 'class="primary"' : ''}>＋ 計画を作る</button>`;
 const list = `<aside id="plans" class="${entry ? 'plan-list' : 'sidebar'}" ${showList ? '' : 'hidden'}>
   <h2>計画 <span class="muted">${plans.length}</span></h2>
   ${plans.map(plan => planRow(plan, entry)).join('') || '<p class="muted">計画はありません</p>'}
 </aside>`;
 let content = list;
 if (firstPlan) {
   content = `<section class="panel empty"><h2>計画はありません</h2>${createButton}</section>`;
 } else if (!entry) {
   content = `<div class="workspace ${sidebar ? '' : 'closed'}">${list}
     <section class="panel">${view === 'create' ? createView() : detailView(p)}</section>
   </div>`;
 }
 app.innerHTML=`<header class="toolbar">
   ${entry ? '' : `<button id="toggle" aria-expanded="${sidebar}" aria-controls="plans">${sidebar?'一覧を閉じる':'一覧を開く'}</button>`}
   <h1>テスト計画</h1>
   <button id="refresh">再取得</button>
   ${firstPlan ? '' : createButton}
 </header>${errorView()}${content}`;
 on('toggle','click',()=>{if(view==='create')draft.name=el('name').value;sidebar=!sidebar;render('toggle');});on('refresh','click',()=>{
  const {reopenPlanId,switchPlan,followResult}=loadError??{};
  navigation(()=>load(reopenPlanId,{switchPlan,followResult}));
 });on('new','click',newPlan);
 app.querySelectorAll('[data-plan]').forEach(b=>b.onclick=()=>openPlan(b.dataset.plan));
 if(view==='create')bindCreate();else if(view==='detail'&&p)bindDetail(p);
 bindError(app);setBusy();if(focusId)focus(focusId);
}
const osOptions = ['Windows', 'macOS'];
function osFields(id, value = '') {
  const custom = value !== '' && !osOptions.includes(value);
  return `<div class="os-field">
    <label>OS<select id="${id}" required>
      <option value="">選択してください</option>
      ${osOptions.map(os => `<option ${os === value ? 'selected' : ''}>${os}</option>`).join('')}
      <option value="other" ${custom ? 'selected' : ''}>その他</option>
    </select></label>
    <label ${custom ? '' : 'hidden'}>その他のOS名<input id="${id}-custom" value="${custom ? esc(value) : ''}" ${custom ? 'required' : 'disabled'}></label>
  </div>`;
}
function bindOsChoice(id) {
  const custom = el(`${id}-custom`);
  on(id, 'change', event => {
    const visible = event.target.value === 'other';
    custom.parentElement.hidden = !visible;
    custom.disabled = !visible;
    custom.required = visible;
  });
}
function readOs(id) {
  const value = el(id).value;
  return value === 'other' ? el(`${id}-custom`).value : value;
}

function basicFields(p){return `<div class="form-grid"><label class="wide">計画名<input id="name" value="${esc(p.name)}" placeholder="予約アプリ 1.4.0 確認" required></label><label>対象バージョン<input id="version" value="${esc(p.version)}" placeholder="1.4.0" ${p.state!=='Draft'?'required':p.version?'':'autofocus'}></label><label>計画の状態<input value="${stateName[p.state]}" readonly aria-readonly="true"></label></div>`;}
function optionalFields(p){return `<details class="optional"><summary>その他の項目</summary><div class="form-grid"><label>対象ビルド<input id="build" value="${esc(p.build)}"></label><label>計画の担当者<input id="owner" value="${esc(p.owner)}" placeholder="未割当"></label><label>開始日<input id="start" type="date" value="${esc(p.start)}"></label><label>完了日<input id="end" type="date" value="${esc(p.end)}"></label><label class="wide">目的<textarea id="purpose">${esc(p.purpose)}</textarea></label><label class="wide">関連Issue<input id="issue" value="${esc(p.issue)}" placeholder="IssueのURL"></label></div></details>`;}
function createView(){
 return `<div class="panel-head"><div><small>${draft.id}</small><h2>計画を作る</h2></div>${badge('Draft')}</div>
  <form id="create-draft">
   <label>計画名<input id="name" value="${esc(draft.name)}" placeholder="予約アプリの確認" required></label>
   ${error?`<p class="error" role="alert">${esc(error)}</p>`:''}
   <div class="footer"><button type="button" id="cancel-create">キャンセル</button><button class="primary">下書きを保存</button></div>
  </form>`;
}
function bindCreate(){
 on('create-draft','submit',event=>{
  event.preventDefault();
  draft.name=el('name').value;
  error=validate(draft);
  if(error){render('name');return;}
  persist(draft,plan=>{
   selected=plan.id;view='detail';draft=null;
   notify('下書きを保存しました');render('plan-title');
  });
 });
 on('cancel-create','click',()=>navigation(()=>{view=current()?'detail':'empty';draft=null;render(view==='empty' ? entryFocus() : 'new');}));
}
function openCaseEditor(mode, triggerId, onClose, draftId) {
  const title = el('plan-case-title');
  title.textContent = mode === 'create' ? 'ケースを登録' : 'Draftを有効化';
  let savedRecord;
  const editor = mountCaseEditor(el('plan-case-editor'), {
    repository: createCaseRepository(),
    mode,
    onCancel: () => caseModal.close(),
    onSaved: record => {
      savedRecord = record;
      caseModal.close();
    },
  });
  // 計画から直接開いたときは、再取得後も指定した下書きだけを編集する。
  const unsubscribe = draftId && editor.editor.subscribe(kind => {
    if (kind !== 'load' || !caseModal.open) return;
    const draftCase = editor.editor.visibleCases().find(item => item.id === draftId);
    if (!draftCase) {
      caseModal.close();
      notify(`${draftId} は下書きではなくなりました。最新の内容を確認してください。`);
      return;
    }
    title.textContent = `${draftId} の下書きを有効化`;
    editor.editor.select(draftId, {initialStatus:'Active'});
    const field = !draftCase.steps.trim() ? 'steps' : !draftCase.expected.trim() ? 'expected' : 'title';
    caseModal.querySelector(`[name="${field}"]`).focus();
  });
  const cancel = event => {
    event.preventDefault();
    editor.cancel();
  };
  caseModal.addEventListener('cancel', cancel);
  caseModal.addEventListener('close', () => {
    caseModal.removeEventListener('cancel', cancel);
    const { phase, cases: refreshed } = editor.editor.snapshot();
    if (phase === 'ready') cases = refreshed;
    unsubscribe?.();
    editor.dispose();
    onClose(savedRecord, phase === 'ready');
    focus(triggerId);
  }, { once: true });
  caseModal.showModal();
}
function visibleCases(excluded=[]){return cases.filter(c=>c.status==='Active'&&!excluded.includes(c.id)&&(!filter||c.category===filter)&&`${c.title} ${c.id}`.toLowerCase().includes(query.toLowerCase()));}
function picker(ids,excluded=[]){const visible=visibleCases(excluded);return `<div class="filter"><input type="search" id="case-search" aria-label="ケースを検索" placeholder="ケース名・ID" value="${esc(query)}"><select id="category" aria-label="カテゴリ"><option value="">すべてのカテゴリ</option>${[...new Set([filter,...cases.map(c=>c.category)])].filter(Boolean).sort().map(c=>`<option ${filter===c?'selected':''}>${esc(c)}</option>`).join('')}</select><small>Activeのみ</small></div><div class="selection"><span>${visible.length}件 <span class="muted">· 選択 ${ids.length}件</span></span><button type="button" id="select-visible" ${visible.length?'':'disabled'}>${visible.every(c=>ids.includes(c.id))&&visible.length?'表示中の選択を外す':'表示中をすべて選ぶ'}</button></div><div id="case-picker">${visible.map(c=>`<label class="case-pick"><input type="checkbox" id="pick-${c.id}" data-case="${c.id}" ${ids.includes(c.id)?'checked':''}><span class="title"><small>${esc(c.id)} · ${esc(c.category)}</small>${esc(c.title)}</span></label>`).join('')||'<p class="empty">該当するActiveケースがありません</p>'}</div>`;}
function bindPicker(ids,update,excluded,redraw){
 on('case-search','input',e=>{query=e.target.value;const pos=e.target.selectionStart;redraw();focus('case-search');requestAnimationFrame(()=>el('case-search')?.setSelectionRange(pos,pos));});
 on('category','change',e=>{filter=e.target.value;redraw();focus('category');});
 modal.querySelectorAll('[data-case]').forEach(b=>b.onchange=()=>{update(b.checked?[...new Set([...ids,b.dataset.case])]:ids.filter(id=>id!==b.dataset.case));focus(`pick-${b.dataset.case}`);});
 on('select-visible','click',()=>{const visible=visibleCases(excluded).map(c=>c.id);update(visible.every(id=>ids.includes(id))?ids.filter(id=>!visible.includes(id)):[...new Set([...ids,...visible])]);focus('select-visible');});
}
function summaryTotals(p){
 const c = counts(p);
 const rates = resultRates(p);
 const metric = (name, rate) => {
  const percent = formatResultRate(rate);
  return `<span>${name} <strong>${percent}</strong> <small>${rate.value} / ${rate.total}</small></span>`;
 };
 const legend = statuses.map(status=>{
  const style = status === 'Not Run' ? 'notrun' : status.replaceAll(' ','');
  return `<span class="total badge ${style}"><b>${c[status]}</b>${statusNames[status]}</span>`;
 });
 return `<div class="result-rates">${metric('進捗率',rates.progress)}${metric('合格率',rates.pass)}</div>
  <div class="totals">${legend.join('')}<span class="total"><b>${c.retest}</b>再テスト対象</span></div>`;
}
function resumeAction(plan,tc) {
 if (plan.state !== 'In Progress' || tc.status !== 'Draft') return '';
 const missing = [];
 if (!tc.steps.trim()) missing.push('手順');
 if (!tc.expected.trim()) missing.push('期待結果');
 const label = missing.length ? '編集して有効化' : '有効化';
 return `<div><small>下書き${missing.length ? ' · '+missing.join('・')+'が未入力' : ''}</small>
   <button type="button" id="resume-${tc.id}" data-resume-case="${tc.id}" aria-label="${esc(tc.title)}の下書きを${label}">${label}</button></div>`;
}
function resultButton(r,reported) {
 if (!r.recordedAt) return badge(r.status);
 const attr = r.status === 'Failed' ? 'data-failure-case' : 'data-record-case';
 return `<button class="quiet badge ${r.status.replaceAll(' ','')}" ${attr}="${r.caseId}" data-record-env="${esc(r.envId)}">${statusNames[r.status]}${reported ? " · バグ報告あり" : ""}${r.retest ? " · 再テスト対象" : ""} · 記録を見る</button>`;
}
function detailView(p){
 const reports = new Set(p.history.filter(h=>h.reportId || h.linkedBug).map(h=>h.after.caseId+'|'+h.after.envId));
 const summary = planResultSummary(p);
 const c=counts(p),done=['Completed','Archived'].includes(p.state);
 const startError=p.state==='Draft'?(validate({...p,state:'In Progress'}) || (planHasIncompleteCases(p,cases)?planCaseIncomplete:'')):'';
 return `<div class="panel-head"><div><small>${p.id}</small><h2 id="plan-title" tabindex="-1">${esc(p.name)}</h2></div><div class="right">${badge(p.state)}${canExportPlan(p,cases)?'<button id="export-plan">書き出す</button>':''}<button id="release-conditions" ${p.version ? '' : 'disabled title="先に対象バージョンを設定してください"'}>公開条件</button><button id="edit-plan">編集</button></div></div>
 ${summary?`<div class="summary"><span>${summary.breakdown} <strong>全${summary.total}件</strong></span><span>${done?'計画を完了':'未実施'} <strong>${done?`合格 ${c.Passed}件`:`${summary.remaining}件`}</strong></span></div>${summaryTotals(p)}`:''}
 <div class="entry-version">確認する版　${planVersion(p)}${p.build ? " · "+esc(p.build) : ""}</div>
 <div class="section-head"><h3>ケース</h3><button id="add-cases" ${done?'disabled':''}>＋ ケースを追加</button></div>
 ${p.caseIds.length?`<table class="results"><thead><tr><th>ケース・担当</th><th>実施条件ごとの結果</th><th>計画から</th></tr></thead><tbody>${p.caseIds.map(id=>{const tc=executionCase(p,id),locked=recorded(p,'case',id);return `<tr><td><small>${esc(id)} · ${esc(tc.category)}</small>${esc(tc.title)}<small><button class="quiet" id="assignee-${id}" data-assignee="${id}">${esc(p.assignees[id]||'担当を設定')}</button></small></td><td class="result-stack">${resumeAction(p,tc)}${p.results.filter(r=>r.caseId===id).map(r=>`<div class="result-line"><span>${esc(envName(p.conditions.find(e=>e.id===r.envId)))}</span>${p.state==='In Progress' && r.status==='Not Run' ? tc.unavailable ? `<span>未実施${tc.status==='Draft'?'':' · '+esc(tc.unavailable)}</span>` : `<button class="quiet" id="run-${r.caseId}-${r.envId}" data-run-case="${r.caseId}" data-run-env="${esc(r.envId)}" aria-label="${esc(tc.title)}・${esc(envName(p.conditions.find(e=>e.id===r.envId)))}の結果を入力">未実施 · 結果を入力</button>` : resultButton(r,reports.has(id+"|"+r.envId))}</div>`).join('')}</td><td><button data-remove-case="${id}" ${locked||done||(p.state!=='Draft'&&p.caseIds.length===1)?'disabled':''}>外す</button>${locked?`<small class="lock">記録済み ${locked}件</small>`:''}</td></tr>`;}).join('')}</tbody></table>`:'<p class="muted">ケースはありません。</p>'}
 <div class="section"><div class="section-head"><h3>実施条件 <span class="muted">${p.conditions.length}</span></h3><button id="manage-env" ${done?'disabled':''}>${p.conditions.length?'条件を編集':'＋ 条件を追加'}</button></div>${p.conditions.length?`<p class="muted">${p.conditions.map(envName).map(esc).join(' ／ ')}</p>`:''}</div>
 <details class="optional"><summary>履歴 ${p.history.length}件・実施記録</summary><ul class="history">${p.history.map(h=>`<li><time>${esc(new Date(h.at).toLocaleString('ja-JP'))}</time>${esc(historyTitle(h))}<details><summary>変更内容</summary><pre>${esc(historyDetails(h))}</pre></details></li>`).join('')}</ul><h3>実施者・実施日時</h3>${p.results.map(r=>`<p class="hint">${r.caseId} · ${esc(envName(p.conditions.find(e=>e.id===r.envId)))}：${r.recordedAt===null?'未実施（実施者・日時なし）':`${esc(r.performer)} · ${esc(localTime(r.date))}`}</p>`).join('')}</details>
 <div class="admin">${canDelete(p)?'<button id="delete-plan" class="danger">下書きを削除</button>':`<span class="lock">${p.results.some(r=>r.recordedAt!==null)?'結果を記録した計画は削除できません':'削除できるのは結果のない下書きです'}</span>`}<div class="right">${done?`${p.state==='Completed'?'<button id="archive">保管する</button> <button id="reopen" class="primary">再開する</button>':''}`:`${p.state==='Draft'?`<button id="start-plan" ${startError?'disabled':c['Not Run']?'class="primary"':''}>実施を開始</button>`:''}
 ${startError?`<p class="hint">${esc(startError)}</p>`:`<button id="complete" class="primary" ${completion(p).blocked?'disabled':''}>計画を完了</button>${c['Not Run']?`<p class="hint">未実施 ${c['Not Run']}件が残っています</p>`:''}`}`}</div></div>`;}

// 保存に成功するまで一覧の値と入力欄を置き換えない。
async function persist(proposal,after,{action='save',acknowledgeWarnings=false}={}) {
 if(busy)return;
 const next=clone(proposal);busy=true;saveError=null;setBusy();
 try {
  const saved=await session.save(next,{action,acknowledgeWarnings});
  plans=plans.filter(p=>p.id!==saved.id);if(!saved.deleted)plans.unshift(saved);
  retryAction=null;clearError();after(saved);
 } catch(cause) {
  saveError=cause;retryAction=()=>persist(next,after,{action,acknowledgeWarnings});showError();
 } finally {busy=false;setBusy();}
}
function setBusy(){
 for(const control of document.querySelectorAll('button,input,textarea,select')){
  if(busy){if(!control.hasAttribute('data-was-disabled'))control.dataset.wasDisabled=String(control.disabled);control.disabled=true;}
  else if(control.hasAttribute('data-was-disabled')){control.disabled=control.dataset.wasDisabled==='true';delete control.dataset.wasDisabled;}
 }
 app.setAttribute('aria-busy',String(busy));modal.setAttribute('aria-busy',String(busy));
}
function savedContent(latest, target) {
 if (!latest) return '';
 if (!target) return `<details><summary>保存済みの内容（入力は保持しています）</summary><pre>${esc(historyDetails({after:planValues(latest)}))}</pre></details>`;
 const {planId,caseId,envId} = target;
 const sameUnit = row => row?.caseId === caseId && row?.envId === envId;
 const result = latest.id === planId && latest.results.find(sameUnit);
 const env = latest.id === planId && latest.conditions.find(item => item.id === envId);
 if (!result || !env) return '<p>このケースと実施条件の記録は見つかりません。</p>';
 // 履歴は新しい順。別条件の記録や訂正前の値は混ぜない。
 const entry = latest.history?.find(h=>sameUnit(h.after) && !h.after.retestChanged);
 const lines = [
  caseId + ' · ' + envName(env) + ' · ' + statusNames[result.status],
  result.actual && '実際の結果　' + result.actual,
  result.comment && 'コメント　' + result.comment,
  result.performer && '実施者　' + result.performer + ' · ' + localTime(result.date),
  entry?.corrector && '訂正者　' + entry.corrector + ' · ' + localTime(entry.at),
 ];
 return `<details open><summary>保存済みの内容（入力は保持しています）</summary><pre>${esc(lines.filter(Boolean).join('\n'))}</pre></details>`;
}
function errorView(){
 const message=saveError?.message||loadError?.message;if(!message)return '';
 const saved = savedContent(saveError?.current, saveError?.resultTarget);
 return `<div class="global-error error" role="alert"><p>${esc(message)}</p>${saved}<button id="retry">再試行</button><button id="discard-reload">入力を破棄して再取得</button></div>`;
}
function resultError(cause,{planId,caseId,envId}) {
 if (cause.code === 'plan_conflict') cause.resultTarget = {planId,caseId,envId};
 return cause;
}
function clearError(){saveError=null;loadError=null;document.querySelectorAll('.global-error').forEach(e=>e.remove());}
function showError(){
 document.querySelectorAll('.global-error').forEach(e=>e.remove());
 const root=modal.open?modal:app;root.insertAdjacentHTML('afterbegin',errorView());bindError(root);focus('retry');
}
function bindError(root){
 root.querySelector('#retry')?.addEventListener('click',()=>{if(!busy)(retryAction||load)();});
 root.querySelector('#discard-reload')?.addEventListener('click',()=>{
  if(busy)return;
  if(!window.confirm('保存していない入力を破棄し、最新の内容を取得しますか？'))return;
  const reopenPlanId=saveError?.code==='plan_conflict'&&view==='detail'
    ? selected : loadError?.reopenPlanId;
  const {switchPlan,followResult}=loadError??{};
  if(modal.open)modal.close();
  view='empty';draft=null;
  if(reopenPlanId){
   clearError();
   stalePlanIds.add(reopenPlanId);
   selected=null;
   render();
  }
  load(reopenPlanId,{switchPlan,followResult});
 });
}
async function load(reopenPlanId, {followResult=false,switchPlan=false}={}){
 if(busy)return;busy=true;setBusy();
 try {
  const data=await session.load();plans=data.plans;cases=data.cases;
  stalePlanIds.clear();clearError();retryAction=null;
  if(reopenPlanId){selected=reopenPlanId;view='detail';if(current()&&innerWidth<=800)sidebar=false;}
  if(!current()){selected=null;view='empty';}
  render(followResult ? null : selected ? 'plan-title' : entryFocus());
 } catch(cause){
  loadError={message:reopenPlanId?'最新の計画を取得できませんでした。':cause.message,reopenPlanId,switchPlan,followResult};
  retryAction=()=>load(reopenPlanId,{followResult,switchPlan});
  showError();
  return;
 } finally{busy=false;setBusy();}
 if(switchPlan && current() && selected===reopenPlanId) syncInspectionPlan(selected);
 if(followResult) openLinkedResult();
}
function historyTitle(h) {
 // 一度の保存で複数の履歴が同じ変更前後の値を持つため、版の変更行だけを読み替える。
 const previous = h.before?.version;
 if (previous && h.after?.version === '' && h.text === `対象バージョンを変更：${previous} → `) {
  return `対象バージョンを解除：${previous}`;
 }
 return h.text;
}
function historyDetails(h){
 if (h.after?.caseId && h.after?.envId) {
  const result = h.after;
  const condition = current()?.conditions.find(env => env.id === result.envId);
  if (result.retestChanged) return [result.caseId,condition && envName(condition),result.retest?'再テスト対象':'再テスト不要'].join(' · ');
  if (result.retestOf) return [result.caseId,condition && envName(condition),'再テスト済み　'+verdict(h.before),'今回　'+verdict(result),result.performer].join('\n');
  if (h.corrector) {
   return [result.caseId + ' · ' + (condition ? envName(condition) : result.envId),
     '訂正者　' + h.corrector + ' · ' + localTime(h.at),
     '訂正前　' + verdict(h.before), '訂正後　' + verdict(result),
     '実施者　' + result.performer + ' · ' + localTime(result.date)].join('\n');
  }
  return [result.caseId, condition ? envName(condition) : result.envId,
    `${statusNames[h.before.status]} → ${statusNames[result.status]}`, result.performer, result.actual, result.comment].filter(Boolean).join(' · ');
 }
 const names={name:'計画名',version:'対象バージョン',build:'対象ビルド',owner:'担当者',purpose:'目的',start:'開始日',end:'完了日',issue:'関連Issue',state:'状態',conditions:'実施条件',caseIds:'ケース',assignees:'ケースの担当'};
 const display=(key,value)=>key==='conditions'?value.map(envName).join('、'):key==='state'?stateName[value]:Array.isArray(value)?value.join('、'):value&&typeof value==='object'?Object.entries(value).map(([k,v])=>`${k}：${v}`).join('、'):value||'—';
 return Object.keys(names).filter(k=>JSON.stringify(h.before?.[k])!==JSON.stringify(h.after?.[k])).map(k=>`${names[k]}：${h.before?display(k,h.before[k]):'—'} → ${h.after?display(k,h.after[k]):'—'}`).join('\n');
}
function saved(message,focusId='plan-title'){
 return ()=>{if(modal.open)modal.close();notify(message);render(focusId);};
}
function changeState(p,state,acknowledgeWarnings=false){
 persist({...clone(p),state},saved(state==='Completed'?'計画を完了しました':state==='Archived'?'計画を保管しました':'実施中にしました'),{acknowledgeWarnings});
}
function showExport(p){
 el('notice').textContent='';
 showDialog('計画を書き出す',`<p>${esc(p.name)}</p><p id="export-error" class="error" role="alert" hidden></p><div class="actions"><button data-close>閉じる</button><button id="export-md" autofocus>Markdown</button><button id="export-xlsx">Excel</button></div>`,()=>{
  on('export-md','click',()=>downloadPlan(p.id,'md'));
  on('export-xlsx','click',()=>downloadPlan(p.id,'xlsx'));
 });
}
async function downloadPlan(id,format){
 if(busy)return;
 const failure=el('export-error');
 failure.hidden=true;busy=true;setBusy();
 let unavailable=false;
 try{
  const data=await session.load();
  const plan=data.plans.find(item=>item.id===id);
  const incomplete=Boolean(plan&&planHasIncompleteCases(plan,data.cases));
  if(!canExportPlan(plan)||incomplete){
   unavailable=true;plans=data.plans;cases=data.cases;
   if(!plan){selected=null;view='empty';}
   dialogTriggerId=plan?'plan-title':entryFocus();
   render();
   throw new Error(incomplete?planCaseIncomplete:plan?planExportUnavailable:'この計画は削除されています。');
  }
  const file=exportPlan(plan,data.cases,format);
  const url=URL.createObjectURL(file.blob);
  const link=document.createElement('a');link.href=url;link.download=file.name;
  try{document.body.append(link);link.click();}
  finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  modal.close();notify(`${format==='xlsx'?'Excel':'Markdown'}を書き出しました`);
 }catch(cause){
  failure.textContent=cause.message;failure.hidden=false;
 }finally{
  busy=false;setBusy();
  if(unavailable){el('export-md').hidden=true;el('export-xlsx').hidden=true;modal.querySelector('[data-close]').focus();}
  else if(modal.open)focus(format==='xlsx'?'export-xlsx':'export-md');
 }
}
const localTime = value => new Date(value).toLocaleString('ja-JP');
const verdict = result => [statusNames[result.status],result.actual,result.comment].filter(Boolean).join(' · ');
const recordId = (r) => (r.status === 'Failed' ? 'failure-' : 'result-') + r.caseId + '-' + r.envId;
const otherOutcomes = ['Blocked','Skipped','Not Applicable'];
// 再送時には別画面で追加されたケースが応答に含まれることがある。
async function syncResultCases(previous, updated) {
 if (updated.revision === previous.revision + 1 && updated.caseIds.every(id=>cases.some(item=>item.id===id))) return true;
 try { cases = await planRepository.loadCases(); return true; }
 catch { return false; } // 本文を取得できないケースは executionCase が入力を止める。
}
function openPassDialog(plan, caseId, envId, retesting=false) {
 clearNotice();
 const condition = envName(plan.conditions.find(env => env.id === envId));
 let performer = '';
 let pending;
 function nextCase(active, id) {
  if (active.state !== 'In Progress') return;
  const index = active.caseIds.indexOf(id);
  const order = [...active.caseIds.slice(index + 1), ...active.caseIds.slice(0, index)];
  const remaining = new Set(active.results.filter(unit => unit.envId === envId && unit.status === 'Not Run').map(unit => unit.caseId));
  return order.find(candidate => remaining.has(candidate) && !executionCase(active,candidate).unavailable);
 }
 function draw(active, id, complete = false) {
  const tc = executionCase(active,id);
  const nextId = !retesting && nextCase(active, id);
  const destination = nextId
    ? `合格後 → ${esc(nextId)}　${esc(executionCase(active,nextId).title)}`
    : '合格後はこのケースに留まります';
  const instructions = instructionFields(tc);
  modal.innerHTML = `<h2 id="dialog-title" tabindex="-1">${retesting?"再テスト · ":""}${esc(tc.title)}</h2>
   <p>${esc(id)} · ${esc(condition)}</p><dl class="run-instructions">${instructions}</dl>
   ${complete ? '<p role="status">合格を保存しました。</p><button data-close>閉じる</button>' :
   `<form id="record-pass"><label>実施者<input id="run-performer" required maxlength="200" value="${esc(performer)}"></label>
    <details class="build-option"><summary>実施したビルド（任意）</summary><label>対象ビルド<input id="run-build" maxlength="500"></label></details>
    <div class="verdict-options" role="group" aria-label="合格以外の結果">
     <button type="button" id="toggle-failure" data-verdict="Failed" aria-pressed="false">不合格を記録</button>
     ${otherOutcomes.map(s=>`<button type="button" data-verdict="${s}" aria-pressed="false">${statusNames[s]}</button>`).join('')}
    </div>
    <div id="failure-fields" hidden><label id="actual-label">実際の結果<textarea id="run-actual" maxlength="20000"></textarea></label><label>コメント（任意）<textarea id="run-comment" maxlength="20000"></textarea></label></div>
    <p id="pass-destination"><strong>${destination}</strong><span>${esc(condition)}</span></p>
    <div class="actions"><button type="button" data-close>戻る</button><button class="primary" aria-describedby="pass-destination">${nextId ? '合格で保存して次へ' : '合格で保存'}</button></div></form>`}`;
  modal.querySelector('[data-close]').onclick = () => modal.close();
  focus('dialog-title');
  if (complete) return;
  const field = el('run-performer');
  field.oninput = () => field.setCustomValidity('');
  const actualField = el('run-actual');
  const submitButton = el('record-pass').querySelector('.primary');
  const passLabel = submitButton.textContent;
  let status = 'Passed';
  const choices = [...modal.querySelectorAll('[data-verdict]')];
  function invalidate() {
   pending = null;
   clearError();
   retryAction = null;
  }
  el('record-pass').oninput = invalidate;
  for (const choice of choices) choice.onclick = () => {
   clearNotice();
   invalidate();
   status = status === choice.dataset.verdict ? 'Passed' : choice.dataset.verdict;
   const failed = status === 'Failed', passed = status === 'Passed';
   for (const option of choices) {
    const selected = option.dataset.verdict === status;
    option.setAttribute('aria-pressed', String(selected));
    option.textContent = selected ? '合格に戻す' : option.id === 'toggle-failure' ? '不合格を記録' : statusNames[option.dataset.verdict];
   }
   el('failure-fields').hidden = passed;
   el('actual-label').hidden = !failed;
   actualField.required = failed;
   actualField.disabled = !failed;
   el('pass-destination').hidden = !passed;
   if (passed) submitButton.setAttribute('aria-describedby','pass-destination');
   else submitButton.removeAttribute('aria-describedby');
   submitButton.textContent = passed ? passLabel : statusNames[status] + 'で保存';
   if (failed) actualField.focus();
  };
  actualField.oninput = () => actualField.setCustomValidity('');
  on('record-pass', 'submit', async event => {
   event.preventDefault();
   if (busy) return;
   clearNotice();
   performer = field.value.trim();
   if (!performer) { field.setCustomValidity('実施者を入力してください。'); field.reportValidity(); return; }
   const failed = status === 'Failed';
   const actual = failed ? actualField.value.trim() : undefined;
   const comment = status !== 'Passed' ? el('run-comment').value.trim() : undefined;
   if (failed && !actual) { actualField.setCustomValidity('実際に起きたことを入力してください。'); actualField.reportValidity(); return; }
   if (!pending || pending.performer !== performer || pending.actual !== actual || pending.comment !== comment) {
    pending = {status, build:el("run-build").value.trim() || undefined, planId:active.id, caseId:id, envId, performer, actual, comment, caseRevision:tc.revision, revision:active.revision, requestId:crypto.randomUUID()};
   }
   const form = event.currentTarget;
   const request = pending;
   const submit = () => {
    if (modal.open && form.isConnected && pending === request) form.requestSubmit();
   };
   busy = true; clearError(); setBusy();
   try {
    const updated = await (retesting ? planRepository.recordRetest(pending) : failed ? planRepository.recordFailure(pending) : status === 'Passed' ? planRepository.recordPass(pending) : planRepository.recordOther(pending));
    const refreshed = await syncResultCases(active,updated);
    plans = plans.map(item => item.id === updated.id ? updated : item);
    pending = null; retryAction = null;
    render();
    const latest = updated.results.find(r => r.caseId === id && r.envId === envId);
    if (retesting || status !== 'Passed' || latest.status !== status) {
     dialogTriggerId = recordId(latest);
     showRecord(updated,id,envId);
     return;
    }
    if (!refreshed) {
     dialogTriggerId = 'plan-title';
     draw(updated,id,true);
     modal.querySelector('[role="status"]').textContent = '合格を保存しました。次のケースを取得できませんでした。閉じて再取得してください。';
     return;
    }
    const next = nextCase(updated,id);
    dialogTriggerId = next ? `run-${next}-${envId}` : 'plan-title';
    draw(updated, next || id, !next);
    if (next) notify(`${id} の合格を保存しました`);
   } catch (cause) {
    saveError = resultError(cause,request); retryAction = submit; showError();
   } finally { busy = false; setBusy(); }
  });
 }
 if (retesting) draw(plan,caseId);
 else showDialog('結果を入力', '', () => draw(plan, caseId));
}

function instructionFields(tc) {
 return [['目的',tc.purpose], ['事前条件',tc.preconditions], ['手順',tc.steps], ['期待結果',tc.expected], ['事後処理',tc.cleanup]]
  .filter(([,value]) => value).map(([label,value]) => `<dt>${label}</dt><dd>${esc(value)}</dd>`).join('');
}

function recordContext(saved) {
 const body = saved
  ? `<details class="record-body"><summary>記録時のケース本文 · <span class="record-body-comparison" aria-live="polite">現行本文と照合中…</span></summary>
     <dl class="run-instructions">${instructionFields(saved)}</dl></details>`
  : '<p>記録時の本文不明</p>';
 return `<section class="record-context">
  ${body}
  <h3>現在の関連要求</h3>
  <div class="related-requirements" role="status">取得中…</div>
 </section>`;
}

async function loadRelatedRequirements(id,saved) {
 const panel = modal.querySelector('.related-requirements');
 const comparison = modal.querySelector('.record-body-comparison');
 try {
  const snapshot = await createCaseRepository().loadCoverage();
  // 別の記録や訂正画面に切り替えた後は、前の応答を表示しない。
  if (!modal.open || !panel.isConnected) return;
  if (comparison) {
   const live = snapshot.cases.find(tc=>tc.id===id);
   const state = live ? resultBodyState({caseSnapshot:saved,caseHasRecord:true},live) : 'unknown';
   comparison.textContent = {current:'現行本文と一致',previous:'旧本文での結果',unknown:'現行本文と照合できません'}[state];
  }
  const related = relatedRequirements(snapshot,id);
  if (!related.length) {
   panel.textContent = '対応なし';
   return;
  }
  panel.innerHTML = related.map(({requirementId,requirementTitle,combination,state,href,policyLabel}) =>
   `<a href="${esc(href)}"><strong>${esc(requirementId)}　${esc(requirementTitle)}</strong>
     <span>${esc([combination,policyLabel,state].filter(Boolean).join(' · '))}</span></a>`).join('');
  panel.onclick = event => {
   if (event.target.closest('a') && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) modal.close();
  };
 } catch {
  if (!modal.open || !panel.isConnected) return;
  panel.textContent = '関連要求を取得できませんでした。';
  if (comparison?.textContent === '現行本文と照合中…') comparison.textContent = '現行本文の照合に失敗';
 }
}

function changeRetest(plan,r) {
 const request = {planId:plan.id,caseId:r.caseId,envId:r.envId,revision:plan.revision,required:!r.retest,requestId:crypto.randomUUID()};
 const trigger=el('require-retest');
 const submit = async () => {
  if (busy || !modal.open || !trigger.isConnected) return;
  busy=true; clearError(); setBusy();
  try {
   const updated=await planRepository.setRetest(request);
   await syncResultCases(plan,updated);
   plans=plans.map(item=>item.id===updated.id?updated:item);
   retryAction=null;
   render();
   showRecord(updated,r.caseId,r.envId);
  } catch(cause) {
   saveError=resultError(cause,request); retryAction=submit; showError();
  } finally { busy=false; setBusy(); }
 };
 return submit();
}

function findBug(plan,entry,condition) {
 const {caseId,envId}=entry.after;
 modal.innerHTML=`<h2 id="dialog-title">既存のバグを探す</h2>
  <p>${esc(caseId)} · ${esc(condition)} → ${esc(plan.bugRepository)}</p>
  <form id="link-bug">
   <label>番号・タイトル<input id="bug-query" type="search" autocomplete="off"></label>
   <div class="actions"><span id="bug-count" role="status"></span><button type="button" id="refresh-bugs">候補を再取得</button></div>
   <div id="bug-options"></div>
   <p role="alert" hidden></p>
   <div class="actions"><button id="back-record" type="button">記録に戻る</button>
    <button class="primary" type="submit" disabled>関連付ける</button></div>
  </form>`;
 const form=el('link-bug'), query=el('bug-query'), list=el('bug-options');
 const submit=form.querySelector('[type=submit]'),message=form.querySelector('[role=alert]');
 const refresh=el('refresh-bugs'),count=el('bug-count');
 let choices=[],chosen=null,loaded=false;
 const active=()=>modal.open && form.isConnected;
 function draw() {
  const term=query.value.trim().toLowerCase();
  const matches=choices.filter(row=>!term || String(row.number)===term.replace(/^#/,'') || row.title.toLowerCase().includes(term));
  if (!matches.includes(chosen)) chosen=null;
  count.textContent=matches.length?matches.length+'件':'該当する報告はありません';
  list.innerHTML=matches.map(row=>`<label class="bug-option">
   <input type="radio" name="report" value="${esc(row.reportId)}" ${chosen===row?'checked':''}>
   <span><b>#${row.number}</b> ${esc(row.title)}<small>発生版　${esc(row.version||'未入力')}</small></span>
  </label>`).join('');
  submit.disabled=!chosen;
 }
 query.oninput=()=>{if(loaded)draw()};
 list.onchange=e=>{
  chosen=choices.find(row=>row.reportId===e.target.value);
  submit.disabled=!chosen;
 };
 el('back-record').onclick=()=>{showRecord(plan,caseId,envId);focus('find-bug')};
 async function loadOptions() {
  refresh.disabled=true;submit.disabled=true;loaded=false;list.replaceChildren();
  count.textContent='取得中…';message.hidden=true;
  try {
   const rows=await planRepository.existingBugs();
   if (!active()) return;
   choices=rows.filter(row=>row.repository===plan.bugRepository);
   chosen=choices.find(row=>row.reportId===chosen?.reportId && row.number===chosen.number);
   loaded=true;draw();
  } catch {
   if (!active()) return;
   count.textContent='候補を取得できませんでした。';
  } finally {refresh.disabled=false}
 }
 refresh.onclick=loadOptions;
 form.onsubmit=async event=>{
  event.preventDefault();
  if (busy || !chosen || !loaded || submit.disabled) return;
  busy=true;setBusy();
  try {
   const updated=await planRepository.linkBug({planId:plan.id,revision:plan.revision,caseId,envId,
    entryId:entry.id,repository:plan.bugRepository,reportId:chosen.reportId,number:chosen.number});
   plans=plans.map(item=>item.id===updated.id?updated:item);
   render();showRecord(updated,caseId,envId);
   notify('既存のバグ報告に関連付けました。');
  } catch(error) {
   message.hidden=false;
   message.textContent=error.code==='plan_conflict'?'計画が変わりました。計画を再取得してください。':
    error.code?error.message:'応答がありません。計画を再取得して関連付けを確認してください。';
  } finally {busy=false;setBusy()}
 };
 query.focus();loadOptions();
}

function reportFailure(plan,entry) {
 const {caseId,envId} = entry.after;
 modal.innerHTML=bugForm(plan,entry,esc);
 const form=el('report-failure');
 const message=form.querySelector('p[role=alert]');
 const version=form.elements.namedItem('version');
 const limit=el('report-version-limit');
 function checkVersion() {
  const tooLong=version.value.length>version.maxLength;
  limit.hidden=!tooLong;
  version.setAttribute('aria-invalid',String(tooLong));
  return !tooLong;
 }
 version.oninput=checkVersion;
 checkVersion();
 const reload=el('reload-record');
 const back=el('back-record');
 back.onclick=()=>showRecord(plan,caseId,envId);
 reload.onclick=async()=>{
  if (busy) return;
  busy=true; setBusy();
  try {
   const data=await session.load();
   const latest=data.plans.find(p=>p.id===plan.id);
   if (!latest) throw new Error('計画が見つかりません。');
   const saved=latest.history.find(h=>h.id===entry.id);
   if (!saved?.reportId && !saved?.linkedBug) {
    if (latest.revision!==plan.revision || latest.bugRepository!==plan.bugRepository) {
     message.textContent='計画または登録先が変更されました。入力を控え、計画を再取得してください。';
     return;
    }
    message.textContent='受付記録がありません。登録先と内容を確認してください。';
    form.querySelector('[type=submit]').hidden=false;
    return;
   }
   plans=data.plans; cases=data.cases;
   render(); showRecord(latest,caseId,envId);
  } catch { message.textContent='受付記録を取得できませんでした。もう一度確認してください。'; }
  finally { busy=false; setBusy(); }
 };
 form.onsubmit=async event=>{
  event.preventDefault();
  if (busy || form.querySelector('[type=submit]').hidden) return;
  if (!checkVersion()) {version.focus();return;}
  const fields=Object.fromEntries(new FormData(form));
  if (!fields.title.trim() || !fields.actual.trim()) {
   message.hidden=false;message.textContent='タイトルと実際の結果を入力してください。';return;
  }
  busy=true; setBusy();
  try {
   const updated=await planRepository.reportBug({planId:plan.id,caseId,envId,revision:plan.revision,
    entryId:entry.id,repository:plan.bugRepository,fields});
   plans=plans.map(item=>item.id===updated.id?updated:item);
   render(); showRecord(updated,caseId,envId);
   notify('バグ報告を受け付けました。登録状況は報告で確認できます。');
  } catch(cause) {
   message.hidden=false;
   message.textContent=cause.code==='invalid_plan'?cause.message:'送信結果を確認してください。'+(cause.code?cause.message:'');
   if (cause.code!=='invalid_plan') {
    form.querySelector('[type=submit]').hidden=true;
    reload.hidden=false; focus('reload-record');
   }
  } finally { busy=false; setBusy(); }
 };
 form.elements.namedItem('title').focus();
}

function showRecord(plan,id,envId) {
 clearNotice();
 const r = plan.results.find(row => row.caseId === id && row.envId === envId);
 const condition = envName(plan.conditions.find(env => env.id === envId));
 const title = esc(executionCase(plan,id).title);
 const entries=resultEntries(plan,r);
 const latest=entries[0];
 const versions=recordedVersions(plan);
 const versionOf=entry=>planVersion({version:versions.get(entry?.id)});
 const currentRun=entries.slice(0,entries.findIndex(h=>!h.corrector)+1);
 const changes = plan.history.filter(h=>h.corrector && h.after.caseId === id && h.after.envId === envId);
 const editable = plan.state === 'In Progress' && plan.caseSnapshots?.[id];
 const content = `<p>${esc(id)} · ${esc(condition)} · ${statusNames[r.status]}</p>
  <dl class="run-instructions">
   ${r.actual ? `<dt>実際の結果</dt><dd>${esc(r.actual)}</dd>` : ''}
   ${r.comment ? `<dt>コメント</dt><dd>${esc(r.comment)}</dd>` : ''}
   <dt>実施者</dt><dd>${esc(r.performer)} · ${esc(localTime(r.date))}</dd>
  </dl>
  <p class="entry-version">対象バージョン　${versionOf(latest)}</p><p>実施ビルド　${esc(latest?.after.build || "未記録")}</p>
  ${recordContext(plan.caseSnapshots?.[id])}
  <section class="result-followup">
   ${reportLink(latest)}
   ${r.status==='Failed' && latest && !currentRun.some(h=>h.reportId || h.linkedBug) && plan.caseSnapshots?.[id]
     ? plan.bugRepository ? '<button id="find-bug">既存のバグを探す</button><button id="report-bug">バグを報告</button>' : '<small>バグ報告の登録先が未設定です</small>' : ''}
   ${editable && latest ? (r.retest?'<button class="primary" id="record-retest">再テストを記録</button>':'')+
    '<button id="require-retest">'+(r.retest?'再テスト対象から外す':'再テスト対象にする')+'</button>':''}
  </section>
  ${earlierRecords(entries,esc,localTime,versionOf)}
  ${changes.length ? `<section id="result-history"><h3>訂正履歴</h3>
   ${changes.map(h=>`<article><small>${esc(localTime(h.at))} · 訂正者 ${esc(h.corrector)}</small>
   <p>訂正前　${esc(verdict(h.before))}</p><p>訂正後　${esc(verdict(h.after))}</p></article>`).join('')}</section>` : ''}
  <div class="actions">${editable ? '<button id="correct-result">結果を訂正</button>' : ''}<button data-close>閉じる</button></div>`;
 if (!modal.open) {
  showDialog(title,content);
  el('dialog-title').tabIndex = -1;
 }
 else {
  modal.innerHTML = `<h2 id="dialog-title" tabindex="-1">${title}</h2>${content}`;
  modal.querySelector('[data-close]').onclick = () => modal.close();
 }
 loadRelatedRequirements(id,plan.caseSnapshots?.[id]);
 on('find-bug','click',()=>findBug(plan,latest,condition));
 on('report-bug','click',()=>reportFailure(plan,latest));
 on('require-retest','click',()=>changeRetest(plan,r));
 on('record-retest','click',()=>openPassDialog(plan,id,envId,true));
 for (const link of modal.querySelectorAll('.bug-link')) link.onclick=e=>{if(!e.ctrlKey&&!e.metaKey&&!e.shiftKey)modal.close();};
 on('correct-result','click',()=>editResult(plan,r,condition));
 focus('dialog-title');
}

function editResult(plan,r,condition) {
 const {caseId,envId} = r;
 modal.innerHTML = `<h2 id="dialog-title">結果を訂正</h2>
  <p>${caseId} · ${esc(executionCase(plan,caseId).title)} · ${esc(condition)}</p>
  <p>訂正前　${esc(verdict(r))}</p>
  <form id="correction-form">
   <label>訂正後の結果<select id="correction-status">
    ${statuses.filter(s=>s!=='Not Run').map(s=>`<option value="${s}" ${s===r.status?'selected':''}>${statusNames[s]}</option>`).join('')}
   </select></label>
   <label>実際の結果（必須）<textarea id="correction-actual" maxlength="20000">${esc(r.actual)}</textarea></label>
   <label>コメント（任意）<textarea id="correction-comment" maxlength="20000">${esc(r.comment)}</textarea></label>
   <label>訂正者（必須）<input required id="corrector" maxlength="200"></label>
   <div class="actions"><button id="cancel-correction" type="button">取消</button><button class="primary">訂正を保存</button></div>
  </form>`;
 const form = el('correction-form'), status = el('correction-status');
 const actual = el('correction-actual'), comment = el('correction-comment'), author = el('corrector');
 let request;
 function invalidate() {
  clearError(); retryAction = null; request = null;
  actual.setCustomValidity(''); author.setCustomValidity('');
 }
 function fields() {
  invalidate();
  actual.parentElement.hidden = actual.disabled = status.value !== 'Failed';
  actual.required = !actual.disabled;
  comment.parentElement.hidden = comment.disabled = status.value === 'Passed';
 }
 form.oninput = invalidate;
 status.onchange = fields;
 fields(); status.focus();
 el('cancel-correction').onclick = () => { invalidate(); showRecord(plan,caseId,envId); };
 form.onsubmit = async event => {
  event.preventDefault();
  if (busy) return;
  if (!actual.disabled && !actual.value.trim()) {
   actual.setCustomValidity('実際に起きたことを入力してください。'); actual.reportValidity(); return;
  }
  if (!author.value.trim()) {
   author.setCustomValidity('訂正者を入力してください。'); author.reportValidity(); return;
  }
  request ??= {planId:plan.id, caseId, envId, revision:plan.revision, requestId:crypto.randomUUID(),
   corrector:author.value.trim(), status:status.value, actual:actual.disabled?undefined:actual.value.trim(),
   comment:comment.disabled?undefined:comment.value.trim()};
  busy = true; clearError(); setBusy();
  try {
   const updated = await planRepository.correctResult(request);
   await syncResultCases(plan,updated);
   plans = plans.map(item => item.id === plan.id ? updated : item);
   retryAction = null;
   render();
   dialogTriggerId = recordId(updated.results.find(row=>row.caseId===caseId && row.envId===envId));
   showRecord(updated,caseId,envId);
  } catch (cause) {
   saveError = resultError(cause,request);
   retryAction = () => { if (request && form.isConnected) form.requestSubmit(); };
   showError();
  } finally { busy=false; setBusy(); }
 };
}

function bindDetail(p){
 on('release-conditions','click',()=>openScope({plan:p,repository:planRepository,showDialog,modal,esc,
  title:id=>executionCase(p,id).title,envName,notify}));
 app.querySelectorAll('[data-resume-case]').forEach(button => {
  const id = button.dataset.resumeCase;
  button.onclick = () => openCaseEditor('activate', button.id, record => {
   if (record) notify(`${id} を有効化しました`);
   render();
   const target = el(button.id) || app.querySelector(`[data-run-case="${id}"]`) || el('plan-title');
   focus(target.id);
  }, id);
 });
 app.querySelectorAll('[data-record-env]').forEach(button => {
  const id = button.dataset.failureCase || button.dataset.recordCase;
  const envId = button.dataset.recordEnv;
  button.id = recordId({caseId:id,envId,status:button.dataset.failureCase?'Failed':''});
  button.onclick = () => showRecord(p,id,envId);
 });
 app.querySelectorAll('[data-run-case]').forEach(button => {
  button.onclick = () => openPassDialog(p, button.dataset.runCase, button.dataset.runEnv);
 });
 on('export-plan','click',()=>showExport(p));
 on('edit-plan','click',()=>editPlan(p));on('add-cases','click',()=>addCases(p));on('manage-env','click',()=>manageEnv(p));
 app.querySelectorAll('[data-remove-case]').forEach(b=>b.onclick=()=>confirmAction('計画から外しますか？',`<p>${esc(findCase(b.dataset.removeCase).title)}</p><p class="muted">ケース本体は残ります。</p>`,'外す',()=>{
  const next=clone(p),id=b.dataset.removeCase;next.caseIds=next.caseIds.filter(c=>c!==id);delete next.assignees[id];persist(next,saved('計画から外しました','add-cases'));
 }));
 app.querySelectorAll('[data-assignee]').forEach(b=>b.onclick=()=>showDialog('この計画での担当者',`<p>${esc(findCase(b.dataset.assignee).title)}</p><form id="assignee-form"><label>担当者<input id="assignee-name" value="${esc(p.assignees[b.dataset.assignee]||'')}" maxlength="200" placeholder="未割当"></label><div class="actions"><button type="button" data-close>キャンセル</button><button class="primary">保存</button></div></form>`,()=>on('assignee-form','submit',e=>{
  e.preventDefault();const next=clone(p);next.assignees[b.dataset.assignee]=el('assignee-name').value;persist(next,saved('担当者を保存しました',b.id));
 })));
 on('delete-plan','click',()=>confirmAction('下書き計画を削除しますか？',`<p><strong>${esc(p.name)}</strong></p><p>${p.caseIds.length}ケース・${p.conditions.length}条件。実施済みの結果はありません。</p><p class="muted">テストケース本体は削除しません。</p>`,'この下書きを削除',()=>persist(p,()=>{selected=null;view='empty';saved('下書き計画を削除しました',entryFocus())();},{action:'delete'}),true));
 on('start-plan','click',()=>changeState(p,'In Progress'));
 on('complete','click',()=>{
  const result=completion(p);if(result.blocked)return;
  if(!result.warning){changeState(p,'Completed');return;}
  const c=result.counts;
  showDialog('未解決の結果を残して完了しますか？',`<div class="totals">${['Failed','Blocked','Skipped'].map(s=>`<span class="total"><b>${c[s]}</b>${statusNames[s]}</span>`).join('')}<span class="total"><b>${c.retest}</b>再テスト待ち</span></div><p>結果と履歴は残ります。全件合格にはなりません。</p><label class="check"><input id="acknowledge" type="checkbox">残っている結果を確認しました</label><div class="actions"><button data-close autofocus>戻る</button><button id="finish-plan" class="primary" disabled>計画を完了</button></div>`,()=>{
   on('acknowledge','change',e=>el('finish-plan').disabled=!e.target.checked);on('finish-plan','click',()=>{if(el('acknowledge').checked)changeState(p,'Completed',true);});
  });
 });
 on('reopen','click',()=>changeState(p,'In Progress'));on('archive','click',()=>changeState(p,'Archived'));
}
function editPlan(p){
 showDialog('計画を編集',`<form id="edit-basic">${basicFields(p)}${optionalFields(p)}<p id="edit-error" class="error" hidden></p><div class="actions"><button type="button" data-close>キャンセル</button><button class="primary">保存</button></div></form>`,()=>on('edit-basic','submit',e=>{
  e.preventDefault();const next=clone(p);for(const key of ['name','version','build','owner','start','end','purpose','issue'])next[key]=el(key).value;
  const err=validate(next,{allowEmptyCases:!next.caseIds.length});if(err){el('edit-error').textContent=err;el('edit-error').hidden=false;return;}
  persist(next,saved('計画を保存しました'));
 }));
}
function addCases(p){
 let ids=[],caseNotice='',refreshFailed=false;filter='';query='';
 const draw=()=>{
  const previousCases = cases;
  const failure=modal.querySelector('.global-error');
  modal.innerHTML=`<h2 id="dialog-title">ケースを追加</h2>
   <div class="plan-case-actions">
    <button type="button" id="refresh-cases">候補を再取得</button>
    <button type="button" id="plan-create-case">＋ ケースを登録</button>
    <button type="button" id="plan-activate-case">Draftを有効化</button>
   </div>
   ${refreshFailed?'<p role="alert" class="error">候補を取得できませんでした。もう一度「候補を再取得」を押してください。</p>':''}
   ${caseNotice?`<p role="status">${esc(caseNotice)}</p>`:''}
   ${picker(ids,p.caseIds)}
   ${p.conditions.length?`<div class="summary"><strong>未実施 ＋${ids.length*p.conditions.length}件</strong></div>`:''}
   <div class="actions"><button data-close>キャンセル</button><button id="add-selected" class="primary" ${ids.length?'':'disabled'}>${ids.length}ケースを追加</button></div>`;
  if(failure)modal.prepend(failure);
  modal.querySelector('[data-close]').onclick=()=>modal.close();
  const updateSelection = next => {
   if(saveError){clearError();retryAction=null;}
   ids=next;draw();
  };
  bindPicker(ids,updateSelection,p.caseIds,draw);
  const reconcile = (manual = false) => {
   refreshFailed=false;
   // 取得した一覧には計画内のケースも含まれる。追加を取り消しても古い結果入力を残さない。
   const previous = new Map(previousCases.map(c=>[c.id,c.revision]));
   const latest = new Map(cases.map(c=>[c.id,c.revision]));
   if (p.caseIds.some(id=>previous.get(id)!==latest.get(id))) {
    // 保存エラーと再試行はダイアログ内に保ち、計画の詳細だけを更新する。
    app.querySelector('.workspace > .panel').innerHTML=detailView(p);
    bindDetail(p);
   }
   // 検索やカテゴリで隠れたActiveも選択の対象に残す。
   const active = new Set(cases.filter(c=>c.status==='Active').map(c=>c.id));
   const remaining = ids.filter(id=>active.has(id));
   const removed = ids.length - remaining.length;
   if (manual) caseNotice = removed ? `追加できない${removed}件を選択から外しました` : '候補を再取得しました';
   if (removed) updateSelection(remaining);
   else draw();
  };
  on('refresh-cases','click',async()=>{
   if (busy) return;
   busy=true;setBusy();
   try {
    cases=await planRepository.loadCases();
   } catch {
    refreshFailed=true;
    caseNotice='';
    draw();
    return;
   } finally {
    busy=false;setBusy();
    focus('refresh-cases');
   }
   reconcile(true);
  });
  const after=action=>(record,refreshed)=>{
   if (!refreshed) return;
   caseNotice=record ? `${record.id}を${action}しました` : '';
   reconcile();
  };
  on('plan-create-case','click',()=>openCaseEditor('create','plan-create-case',after('保存')));
  on('plan-activate-case','click',()=>openCaseEditor('activate','plan-activate-case',after('有効化')));
  on('add-selected','click',()=>persist({...clone(p),caseIds:[...p.caseIds,...ids]},saved(`${ids.length}ケースを追加しました`,'add-cases')));
 };showDialog('ケースを追加','',draw);
}
function manageEnv(p){
 let active=p;
 const draw=()=>{
  modal.innerHTML=`<h2 id="dialog-title">実施条件</h2>${active.conditions.map(e=>{const n=recorded(active,'env',e.id);return `<div class="env-row"><span>${esc(envName(e))}${n?`<small class="lock"> · 記録済み ${n}件</small>`:''}</span><button data-remove-condition="${e.id}" ${n||(active.state!=='Draft'&&active.conditions.length===1)?'disabled':''}>外す</button></div>`;}).join('')}<form id="new-condition"><h3 class="section">条件を追加</h3><div class="form-grid section">${osFields('new-os')}<label>OSバージョン<input id="new-osv" required placeholder="11 24H2"></label><label class="wide">モデル<input id="new-model" required value="なし（共通）"></label></div><p id="env-error" class="error" hidden></p><div class="actions"><button type="button" data-close>閉じる</button><button class="primary">条件を追加</button></div></form>`;
  modal.querySelector('[data-close]').onclick=()=>modal.close();
  bindOsChoice('new-os');
  const after=message=>next=>{active=next;render();draw();notify(message);focus('new-os');};
  modal.querySelectorAll('[data-remove-condition]').forEach(b=>b.onclick=()=>{
   const next=clone(active);next.conditions=next.conditions.filter(e=>e.id!==b.dataset.removeCondition);persist(next,after('実施条件を外しました'));
  });
  on('new-condition','submit',ev=>{
   ev.preventDefault();const next=clone(active);next.conditions.push({id:crypto.randomUUID(),os:readOs('new-os'),version:el('new-osv').value,model:el('new-model').value});
   const err=validate(next,{allowEmptyCases:!next.caseIds.length});if(err){el('env-error').textContent=err;el('env-error').hidden=false;return;}
   persist(next,after('実施条件を追加しました'));
  });
 };showDialog('実施条件','',draw);
}
// 失敗後に入力を直した場合は、過去の入力を再送するボタンを残さない。
for(const event of ['input','change'])document.addEventListener(event,e=>{if(saveError&&!busy&&!caseModal.contains(e.target)){clearError();retryAction=null;}},true);
modal.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
modal.addEventListener('close',()=>{if(modal.querySelector('#record-pass'))clearNotice();if(dialogTriggerId&&el(dialogTriggerId))focus(dialogTriggerId);});
window.addEventListener('beforeunload',e=>{if(view==='create'||busy||saveError||modal.open){e.preventDefault();e.returnValue='';}});
app.innerHTML = '<h1>テスト計画</h1>';
const params = new URLSearchParams(location.search);
const requirementId = params.get('requirement');
if (requirementId) {
 const point = document.createElement('a');
 const back = new URLSearchParams({requirement:requirementId});
 if (params.get('combination')) back.set('combination',params.get('combination'));
 point.href = '/testing/coverage.html?' + back + '#cases';
 point.textContent = '点検していた要求に戻る';
 document.querySelector('.plan-navigation').prepend(point);
}
function openLinkedResult() {
 const plan = current();
 const caseId = params.get('case');
 const envId = params.get('env');
 // 並び順や表示名に頼らず、取得後の計画で同じ組の操作だけを開く。
 const result = plan?.results.find(r=>r.caseId===caseId && r.envId===envId);
 if (!result || !plan.caseIds.includes(caseId) || !plan.conditions.some(e=>e.id===envId)) {
  notify('選んだ計画・ケース・実施条件が見つかりません。');
  focus(plan ? 'plan-title' : entryFocus());
  return;
 }
 if (params.has('entry')) {
  if (!showEvidence({plan,row:result,entryId:params.get('entry'),esc,localTime,showDialog})) {
   notify('指定された実施履歴が見つかりません。');
   focus('plan-title');
  } else dialogTriggerId='plan-title';
  return;
 }
 const action = el(result.recordedAt ? recordId(result) : 'run-'+caseId+'-'+envId);
 if (!action) {
  notify('この実施条件では現在、結果を入力できません。');
  focus('plan-title');
  return;
 }
 action.focus();
 action.click();
}
const fromResult = params.has('case') || params.has('env');
const remembered = !location.search && recall('plan');
window.addEventListener('pagehide',()=>{
 if (!loadError && !busy) remember('plan',{id:current()?.id, y:scrollY, list:el('plans')?.scrollTop});
});
load(params.get('plan')||remembered?.id,{followResult:fromResult}).then(()=>{
 if (remembered && (selected||null)===(remembered.id||null)) requestAnimationFrame(()=>{
   window.scrollTo(0,Number(remembered.y)||0);
   if (el('plans')) el('plans').scrollTop=Number(remembered.list)||0;
 });
 if (fromResult) return;
 const reportId=params.get('report');
 if (!reportId) return;
 const plan=plans.find(item=>item.history.some(h=>h.reportId===reportId));
 if (!plan) { notify('このバグ報告の元の結果が見つかりません。'); return; }
 const source=plan.history.find(h=>h.reportId===reportId).after;
 openPlan(plan.id);
 showRecord(plan,source.caseId,source.envId);
 // 報告から直接開いたときも、閉じたら現在の判定のボタンに戻す。
 dialogTriggerId=recordId(plan.results.find(r=>r.caseId===source.caseId && r.envId===source.envId));
 focus('report-'+reportId);
});
