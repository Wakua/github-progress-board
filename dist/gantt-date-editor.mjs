import { compareDates, dateStorageKey, openDateStore, simulationDates, readForecast } from './gantt-date-model.mjs';
import { publicationDates } from './gantt-calendar.mjs';
import { adjustmentSeed, readConditions } from './gantt-adjustment.mjs';
import { reviewReason } from './gantt-adjust-validation.mjs';
import { isLocalRuntime } from './local-github.mjs';

// Date edits live outside the workspace, server, GitHub and the exported viewer.
export function localDateOptions(card, scope, input, result, milestone, forecast, redraw) {
  const publication = publicationDates(forecast);
  if (!isLocalRuntime(location) || document.documentElement.dataset.storageMode === 'cloud') return {publication};
  const name = dateStorageKey(scope.projectId, scope.repositoryUrl, input.selectedProjectId, milestone.key);
  if (!name) return {publication};
  const targets = new Set(milestone.targetTaskKeys);
  const issues = input.issues.filter(issue => targets.has(issue.key) && !issue.children.keys.length);
  const byKey = new Map(issues.map(i => [i.key,i]));
  const label = i => i.title || i.key;
  let store;
  try {
    store = openDateStore(window.localStorage, name, issues);
  } catch {
    return {publication, dates:{ unavailable:true,rows:[] }};
  }
  if (typeof forecast === 'function') {
    forecast = readForecast(forecast,simulationDates(store,issues,{
      projectUrl:scope.projectUrl, milestoneUrl:milestone.key, baseDate:input.baseDate,
    }));
    publication.calculated = forecast.calculated;
  }
  const dates = compareDates(issues, result.tasks, store, forecast);
  if (!store.release && publication.planned !== undefined) {
    dates.release = {date:publication.planned,certainty:'不明',reason:''};
  }
  if (store.release) {
    publication.planned = store.release.date;
    publication.certainty = store.release.certainty;
    if (!store.shipKey || forecast?.shipKey !== store.shipKey) publication.calculated = undefined;
  }
  function editDate(key) {
    const issue = byKey.get(key);
    if (key && !issue) return;
    const current = key ? store.note(key) : store.release;
    const dialog = document.createElement('dialog');
    dialog.className = 'date-editor';
    dialog.setAttribute('aria-label', key ? '作業期日の設定' : '公開予定の設定');
    dialog.innerHTML = '<form><h2></h2><div class="date-pair"><label>'+
      (key ? '作業期日' : '公開予定')+'<input type="date" name="date" min="1000-01-01" max="9999-12-31"></label>'+
      '<label>確からしさ<select name="certainty"><option>不明</option><option>確定</option><option>仮置き</option></select></label></div>'+
      (key ? '' : '<label>公開に当たる作業<select name="ship"><option value="">未設定</option></select></label>')+
      '<label>日付の根拠<textarea name="reason" rows="2" maxlength="500"></textarea></label>'+
      '<small>このブラウザーに保存します。日付と根拠は書き出すHTMLにも入ります。</small>'+
      '<p role="alert" hidden></p><div class="date-actions"><button type="button">キャンセル</button>'+
      '<button type="submit">このPCに保存</button></div></form>';
    const form = dialog.querySelector('form');
    const { date,certainty,reason,ship } = form.elements;
    form.querySelector('h2').textContent = issue ? label(issue) : scope.title;
    date.value = current?.date ?? '';
    certainty.value = current?.certainty ?? '不明';
    reason.value = current?.reason ?? '';
    if (ship) {
      if (store.missingShip) ship.add(new Option('指定した作業を取得できません','missing'));
      for (const item of issues) ship.add(new Option(label(item),item.key));
      ship.value = store.missingShip ? 'missing' : store.shipKey ?? '';
    }
    form.querySelector('button').onclick = () => dialog.close();
    dialog.onclose = () => dialog.remove();
    form.onsubmit = async event => {
      event.preventDefault();
      const value = {date:date.value || null,certainty:certainty.value,reason:reason.value.trim()};
      const selected = ship?.value === 'missing' ? undefined : ship?.value;
      const save = () => {
        if (dialog.open && card.isConnected) store.save(key,value,selected);
      };
      try {
        if (navigator.locks) await navigator.locks.request(name,save);
        else save();
      } catch (error) {
        const alert = form.querySelector('[role=alert]');
        alert.textContent = error instanceof DOMException ? '保存できません。ブラウザーの保存設定と空き容量を確認してください。' : error.message;
        alert.hidden = false;
        return;
      }
      if (!dialog.open || !card.isConnected) return;
      dialog.close();
      const parent = card.parentElement;
      redraw();
      if (!key) parent?.querySelector('.gantt-wide .date-action')?.focus({preventScroll:true});
    };
    card.append(dialog);
    dialog.showModal();
  }
  const seed=adjustmentSeed(input,result,milestone,dates,scope.order,scope.projectUrl);
  if(!seed.tasks.length) return {publication,dates,editDate};
  const storageKey=name.replace('release-dates.v1','adjustment.v1');
  let saved,settings=null,datesBefore,unreadable=false,blocked=false;
  try {
    saved=localStorage.getItem(storageKey);
    datesBefore=localStorage.getItem(name);
    if(saved!==null) {
      const raw=JSON.parse(saved);
      if(!raw)throw Error('空の保存値');
      settings=readConditions(raw,seed);
    }
  } catch {
    blocked=saved===undefined || datesBefore===undefined;
    unreadable=!blocked;
  }
  const reason=blocked?'試算条件を読み取れません。ブラウザーの保存設定を確認し、再読み込みしてください。':
    unreadable?'試算条件を読み取れません。作り直すと以前の条件を置き換えます。':reviewReason(seed,settings);
  const identity=JSON.stringify([input.fetchedAt,seed,settings]);
  const prior=scope.sessions.get(name);
  const scenario={seed,settings,history:!reason && prior?.identity===identity ? prior.scenario.history : []};
  if(reason&&settings)settings.enabled=false;
  scope.sessions.set(name,{identity,scenario});
  const warning={reason,unreadable,blocked};
  const changed='別の画面で条件または日付が変わりました。再読み込みしてください。';
  async function saveConditions(value,dialog) {
    const save=()=>{
      if(!dialog.open || !card.isConnected || scope.sessions.get(name)?.scenario!==scenario)throw Error('画面が更新されました。条件を開き直してください。');
      if(blocked)throw Error(reason);
      if(saved!==localStorage.getItem(storageKey)||datesBefore!==localStorage.getItem(name))throw Error(changed);
      const rows=unreadable?[]:JSON.parse(saved)?.tasks??[];
      const retained=rows.filter(t=>!seed.tasks.some(row=>row.key===t.key));
      const text=JSON.stringify({...value,tasks:[...value.tasks,...retained]});
      localStorage.setItem(storageKey,text);
      saved=text;
      unreadable=false;
      warning.reason='';
      warning.unreadable=false;
      scope.sessions.set(name,{identity:JSON.stringify([input.fetchedAt,seed,value]),scenario});
    };
    if(navigator.locks) await navigator.locks.request(storageKey,save);
    else save();
  }
  function listen() {
    const update=event=>{
      if(!card.isConnected || (event.key!==null && event.key!==name && event.key!==storageKey))return;
      const form=card.querySelector('dialog[open].sim-dialog [name=person]')?.form;
      if(!form){redraw();return;}
      const notice=form.querySelector('[role=alert]')??document.createElement('p');
      if(!notice.parentNode)form.prepend(notice);
      notice.hidden=false;
      notice.textContent=changed;
      form.addEventListener('submit',e=>{e.preventDefault();e.stopImmediatePropagation();},{capture:true});
      form.closest('dialog').addEventListener('close',()=>{if(card.isConnected)redraw();},{once:true});
    };
    window.addEventListener('storage',update);
    return ()=>window.removeEventListener('storage',update);
  }
  return {publication,dates,editDate,scenario,saveConditions,warning,listen};
}
