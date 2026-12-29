import {mountReleaseLoad} from './release-load.mjs';
import {showDeadline,clearDeadline} from './release-deadline.mjs';
const labels = {publish:'公開予定',fix:'修正',provide:'修正版の提供',retest:'再テスト'};

export async function requestSchedule(scope,change,signal) {
  const {planId,version,candidateBuild,revision} = scope;
  const query = new URLSearchParams({planId,version,candidateBuild,revision});
  const response = await fetch('/api/testing/release-schedule?' + query,{
    method:change ? 'PUT' : 'GET', signal, cache:'no-store',
    headers:{'X-Test-Client':'1',...(change && {'Content-Type':'application/json'})},
    body:change ? JSON.stringify(change) : undefined
  });
  if (response.status === 409) throw new Error('対象か予定が変わりました。一覧を再取得してください。');
  if (response.status === 400) throw new Error('担当と日時を確認してください。');
  if (!response.ok) throw new Error('予定を取得できません。一覧を再取得してください。');
  const result = await response.json();
  if (result.scope?.planId !== planId || result.scope.version !== version ||
      result.scope.candidateBuild !== candidateBuild || result.scope.revision !== revision) {
    throw new Error('対象が変わりました。一覧を再取得してください。');
  }
  return result;
}

function element(tag,text,cls) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

function field(form,title,type,value) {
  const label = element('label',title);
  const input = element('input');
  input.type = type;
  input.value = value ?? '';
  if (type === 'text') input.maxLength = 100;
  label.append(input);
  form.append(label);
  return input;
}

function stageName(row) {
  return row.stage==='retest' && row.initialRun ? '実施' : labels[row.stage];
}

function nameOf(row,reportLabel) {
  if (row.stage === 'publish') return labels.publish;
  const name = row.reportId ? reportLabel(row.reportId) || row.reportId :
    [row.caseId,row.caseTitle,row.condition || row.envId].join(' · ');
  return stageName(row) + '　' + name;
}

function editItem(root,button,item,title,saveChange) {
  const dialog = element('dialog',null,'schedule-dialog');
  const form = element('form');
  const heading = element('h3',title);
  dialog.setAttribute('aria-label',title);
  form.append(heading);
  const person = item.stage !== 'publish' && field(form,'担当','text',item.assignee);
  const time = field(form,item.stage==='publish'?'公開予定（日本時間）':'完了見込み（日本時間）','datetime-local',item.at);
  const save = element('button','保存');
  const cancel = element('button','取消','quiet');
  cancel.type = 'button';
  const actions = element('div');
  actions.append(cancel,save);
  const status = element('p');
  status.setAttribute('role','alert');
  form.append(status,actions);
  dialog.append(form);
  root.append(dialog);
  dialog.oncancel = event=>{ if (save.disabled) event.preventDefault(); };
  dialog.onclose = ()=>{ dialog.remove(); if (button.isConnected) button.focus(); };
  cancel.onclick = ()=>dialog.close();
  form.onsubmit = async event=>{
    event.preventDefault();
    if (save.disabled) return;
    const change = {key:item.key, revision:item.revision,
      assignee:(person && person.value.trim()) || null, at:time.value || null};
    for (const input of form.elements) input.disabled = true;
    status.textContent = '保存中…';
    try {
      await saveChange(change);
      dialog.close();
    } catch (error) {
      for (const input of form.elements) input.disabled = false;
      status.textContent = '保存を確認できません。' + error.message;
      save.focus();
    }
  };
  dialog.showModal();
  (person || time).focus();
}

const mounted = new WeakMap();

// 報告の状態だけ先に変わったとき、古い日程を使わない。別の作業で入力中の値は残す。
export function invalidateSchedule(root) {
  mounted.get(root)?.invalidate();
}
const unitKey = (scope,item)=>JSON.stringify([scope.planId,scope.candidateBuild,item.caseId,item.envId]);

// 画面で同じ報告を複数回表示しても、予定の更新元は1件。前の候補の応答は捨てる。
export async function mountReleaseSchedule(root,scope,byId,units,{publish,forecast,missing,expanded}) {
  mounted.get(root)?.abort();
  const controller = new AbortController();

  const {signal} = controller;
  const header = element('div',null,'schedule-heading');
  const message = element('span','予定を取得中…');
  message.setAttribute('role','status');
  header.append(message);
  root.append(header);
  const hold=()=>{
    clearDeadline(header);
    forecast.replaceChildren(element('span','必須作業の完了見込み'),element('b','日程保留'));
    const edit=publish.querySelector('button');
    if(edit)edit.disabled=true;
    else publish.replaceChildren(element('span','公開予定'),element('b','要再取得'));
    forecast.append(element('small','一覧を再取得してください'));
    for(const button of root.querySelectorAll('.schedule-edit'))button.disabled=true;
    for(const cell of root.querySelectorAll('.release-check:empty'))cell.textContent='予定を取得できません';
  };
  mounted.delete(root);
  if(missing){
    hold();
    message.textContent='関連報告を再取得してください。';
    return;
  }
  const active = ()=>!signal.aborted && root.contains(header);
  const target = {...scope};
  const refreshLoad = mountReleaseLoad(header,target,byId,signal,()=>invalidateSchedule(root));
  let stale = false;
  mounted.set(root,{
    abort:()=>controller.abort(),
    invalidate(){
      stale = true;
      refreshLoad(null);
      hold();
      for (const button of root.querySelectorAll('.schedule-edit, .schedule-heading > button')) button.disabled = true;
      message.textContent = '日程保留 · 一覧を再取得してください。';
    }
  });
  const controls = new Map();
  const rows = new Map([...root.querySelectorAll('[data-work-key]')].map(row=>[row.dataset.workKey,row]));
  const reports = new Map();
  for (const link of root.querySelectorAll('[data-report-id]')) {
    const id = link.dataset.reportId;
    if (!reports.has(id)) reports.set(id,[]);
    reports.get(id).push(link);
  }

  const evidence = unit=>JSON.stringify([unit.reason,unit.href,unit.observed,unit.reportIds]);
  const expected = new Map(units.map(unit=>[unitKey(scope,unit),evidence(unit)]));
  function update(data) {
    if (!active()) return;
    const retests = data.items.filter(item=>item.stage==='retest');
    if (retests.length !== rows.size || retests.some(item=>expected.get(unitKey(scope,item))!==evidence(item)) ||
        (controls.size && (controls.size !== data.items.length || data.items.some(item=>!controls.has(item.key))))) {
      for (const group of controls.values()) for (const button of group) button.disabled = true;
      refreshLoad(null);
      hold();
      return false;
    }
    const loadReady = refreshLoad(data.items);
    for (const item of data.items) {
      const title = nameOf(item,id=>byId.get(id)?.title);
      const text = [stageName(item),item.stage!=='publish' && (item.assignee || '担当未定'),
        item.at?.replace('T',' ') || (item.stage==='publish'?'未入力':'見込み未入力')].filter(Boolean).join(' · ');
      if (!controls.has(item.key)) {
        const buttons = [];
        function add(parent) {
          const button = element('button',null,'schedule-edit quiet');
          button.type = 'button';
          button.dataset.stage = item.stage;
          parent.append(button);
          buttons.push(button);
        }
        if (item.stage==='publish') {
          publish.replaceChildren();
          add(publish);
        }
        else if (item.stage==='retest') {
          const check = rows.get(unitKey(scope,item)).querySelector('.release-check');
          const trial = check.parentElement.querySelector('.row-trial');
          trial.dataset.task=item.key;
          add(check);
        } else {
          for (const link of reports.get(item.reportId) || []) {
            let group = link.nextElementSibling;
            if (!group?.classList.contains('schedule-report')) {
              group = element('details',null,'schedule-report');
              group.append(element('summary','提供予定'));
              group.dataset.key=JSON.stringify([link.closest('[data-work-key]').dataset.workKey,item.reportId]);
              group.open=expanded.has(group.dataset.key);
              link.after(group);
            }
            if(item.stage==='fix')group.querySelector('summary').textContent='修正・提供';
            add(group);
          }
        }
        controls.set(item.key,buttons);
      }
      for (const button of controls.get(item.key)) {
        button.disabled = false;
        if(item.stage==='publish'){
          button.replaceChildren(element('span','公開予定'),element('b',item.at?.replace('T',' ')||'未入力'),element('small','日本時間 · 編集'));
        } else if(item.stage==='retest'){
          const who=element('span',null,'work-person');
          who.append(element('b',item.assignee||'担当未定'),element('small',stageName(item)+' · 編集'));
          const when=element('span',null,'work-time');
          when.append(element('b',item.at?.replace('T',' ')||'見込み未入力'));
          const trial=button.closest('.release-unit').querySelector('.row-trial');
          trial.textContent=item.assignee?'割り振り試算':'担当を試算';
          trial.setAttribute('aria-label',trial.textContent+' '+item.caseId+' '+item.condition);
          trial.classList.toggle('priority',!item.assignee);
          button.replaceChildren(who,when);
          button.title=title+'　'+text;
        } else button.textContent = text;
        button.setAttribute('aria-label',title+'　'+text+'を編集');
        button.onclick = ()=>editItem(root,button,item,title,async change=>{
          if (stale) throw new Error('報告が変わりました。一覧を再取得してください。');
          let result;
          try {
            result = await requestSchedule(target,change,signal);
          } catch (error) {
            if (active()) {
              hold();
              refreshLoad(null);
              message.textContent = '日程保留 · 一覧を再取得してください。';
            }
            throw error;
          }
          if (!active()) return;
          message.textContent = !stale && update(result) ? '日本時間 · 保存しました。' :
            '保存しました。残作業が変わりました。一覧を再取得してください。';
        });
      }
    }
    showDeadline(header,data.items,byId,controls,forecast);
    return loadReady;
  }
  try {
    const data = await requestSchedule(target,undefined,signal);
    if (!active() || stale) return;
    const ready = update(data);
    message.textContent = ready ? '日本時間' : '残作業が変わりました。一覧を再取得してください。';
    await ready;
  } catch (error) {
    if (active() && !stale) { hold(); message.textContent = '日程保留 · '+error.message; }
  }
}
