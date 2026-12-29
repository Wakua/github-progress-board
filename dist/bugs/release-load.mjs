import {compareLoad,estimatedWork,roles} from './release-load-model.mjs';

import {openScenario} from './release-scenario.mjs';

const element = (tag,text,cls)=>{
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
const action = text=>{
  const button = element('button',text,'quiet');
  button.type = 'button';
  return button;
};
const pt = n=>n == null ? '不明' : n+'pt';
const quantity = sum=>sum.missing ? sum.known+'pt＋不明'+sum.missing+'件' : pt(sum.known);

function summary(load) {
  const parts = ['残り '+quantity(load.remaining)];
  if (load.over) parts.push('過負荷 '+load.over+'人');
  if (load.unknown) parts.push('要確認 '+load.unknown+'人');
  if (load.unassigned.length) parts.push('担当未定 '+load.unassigned.length+'件');
  return parts.join(' · ');
}

function judgement(row) {
  const parts = [];
  if (row.excess != null) parts.push('過負荷 '+(row.remaining.missing || row.other==null?'少なくとも':'')+pt(row.excess));
  else if (row.margin != null) parts.push('余力 '+pt(row.margin));
  else parts.push('余力不明');
  if (row.mismatch) parts.push('役割外の作業あり');
  if (!row.role) parts.push('役割未入力');
  return parts.join(' · ');
}

async function request(scope,signal,change) {
  const {planId,version,candidateBuild,revision} = scope;
  const query = new URLSearchParams({planId,version,candidateBuild,revision});
  const res = await fetch('/api/testing/release-load?'+query,{
    method:change?'PUT':'GET',signal,cache:'no-store',
    headers:{'X-Test-Client':'1',...(change && {'Content-Type':'application/json'})},
    body:change ? JSON.stringify(change) : undefined
  });
  if (res.status===409) throw Object.assign(Error('予定か負荷が変わりました。入力内容を手元に書き留め、一覧を再取得してください。'),{conflict:true});
  if (res.status===413) throw Error('負荷の入力が大きすぎます。候補者の数や名前の長さを確認してください。');
  if (res.status===400) throw Error('入力した名前とptを確認してください。');
  if (!res.ok) throw Error('負荷を確認できません。一覧を再取得してください。');
  const data = await res.json();
  if (data.scope?.planId!==planId || data.scope.version!==version ||
      data.scope.candidateBuild!==candidateBuild || data.scope.revision!==revision) throw Error('対象が変わりました。');
  return data;
}

function points(parent,text,record,field,disabled=false) {
  const label = element('label',text);
  const input = element('input');
  input.type = 'number';
  input.inputMode = 'decimal';
  input.min = '0';
  input.step = '0.000001';
  input.placeholder = '不明';
  input.value = record[field] ?? '';
  input.disabled = disabled;
  input.oninput = ()=>{record[field] = input.validity.valid && input.value!=='' ? input.valueAsNumber : null;};
  label.append(input);
  parent.append(label);
}

function groupCard(row,byId,period) {
  const card = element('section',null,'load-group');
  const result = element('strong');
  const head = element('div',null,'load-title');
  head.append(element('b',row.name ?? '担当未定'),result);
  card.append(head);
  if (row.name) {
    const fields = element('div',null,'load-fields');
    const label = element('label','役割');
    const select = element('select');
    select.append(new Option('未入力',''),...roles.map(role=>new Option(role,role)));
    select.value = row.role || '';
    select.oninput = ()=>{row.role = select.value || null;};
    label.append(select);
    fields.append(label);
    points(fields,'引受可能（休暇控除後）',row,'available',!period);
    points(fields,'既存割当（下記を除く）',row,'other',!period);
    card.append(fields);
  }
  for (const task of row.tasks) {
    const report = byId.get(task.reportId);
    const name = task.stage==='fix'
      ? '修正　'+(report?.github?.number?'#'+report.github.number+' ':'')+(report?.title || task.reportId)
      : (task.initialRun ? '実施　' : '再テスト　')+[task.caseId,task.caseTitle,task.condition || task.envId].join(' · ');
    const line = element('div',null,'load-task');
    points(line,name,task,'points');
    card.append(line);
  }
  return {card,result};
}

function edit(root,data,byId,save) {
  const {publishAt,scope,revision} = data;
  const tasks = structuredClone(data.tasks);
  const initial = compareLoad(tasks,data.people,publishAt);
  const people = initial.members;
  const dialog = element('dialog',null,'load-dialog');
  dialog.setAttribute('aria-label','担当別の負荷');
  const form = element('form');
  const total = element('strong');
  const cards = element('div');
  const notice = element('p');
  notice.setAttribute('role','alert');
  const period = scope.candidateBuild+' → '+(publishAt?publishAt.replace('T',' ')+'（日本時間）':'公開予定未入力');
  const top = element('div',null,'load-top');
  top.append(element('h3','担当別の負荷（pt）'),element('span',period),total);
  if (!publishAt) top.append(element('span','公開予定を入力すると引受可能ptと既存割当ptを記録できます。'));
  const outputs = new Map();
  function addCard(person) {
    const {card,result} = groupCard(person,byId,publishAt);
    outputs.set(person.name,result);
    if (!person.tasks.length) {
      const remove = action('候補から外す');
      remove.onclick = ()=>{
        people.splice(people.indexOf(person),1);
        outputs.delete(person.name);
        card.remove();
        show();
        candidate.focus();
      };
      card.append(remove);
    }
    cards.append(card);
    return card;
  }
  people.forEach(addCard);
  if (initial.unassigned.length) cards.append(groupCard({tasks:initial.unassigned},byId,publishAt).card);
  function show() {
    const load = compareLoad(tasks,people,publishAt);
    total.textContent = summary(load);
    load.members.forEach(row=>{
      const output = outputs.get(row.name);
      output.textContent = '残り '+quantity(row.remaining)+' · '+judgement(row);
      output.classList.toggle('load-over',row.excess != null);
    });
  }
  show();
  form.oninput = show;
  const footer = element('div',null,'load-footer');
  const cancel = action('取消');
  cancel.onclick = ()=>dialog.close();
  const submit = element('button','負荷を保存');
  footer.append(notice,cancel,submit);
  const extra = element('div',null,'load-extra');
  const candidate = element('input');
  candidate.maxLength = 100;
  candidate.placeholder = '担当候補の名前';
  candidate.setAttribute('aria-label',candidate.placeholder);
  const add = action('候補を追加');
  add.onclick = ()=>{
    const name = candidate.value.trim();
    if (!name || outputs.has(name)) {
      notice.textContent = name?'同じ名前があります。':'名前を入力してください。';
      candidate.focus();
      return;
    }
    const person = {name,role:null,available:null,other:null,tasks:[]};
    people.push(person);
    const card = addCard(person);
    notice.textContent = candidate.value = '';
    show();
    card.querySelector('select').focus();
  };
  candidate.onkeydown = event=>{
    if (event.key==='Enter' && !event.isComposing) { event.preventDefault(); add.click(); }
  };
  extra.append(candidate,add);
  form.append(top,cards,extra,footer);
  dialog.append(form);
  root.append(dialog);
  dialog.onclose = ()=>dialog.remove();
  dialog.oncancel = e=>{if(submit.disabled)e.preventDefault();};
  form.onsubmit = async e=>{
    e.preventDefault();
    if (submit.disabled) return;
    if (candidate.value.trim()) {
      notice.textContent = '名前を候補に追加するか、入力を消してください。';
      candidate.focus();
      return;
    }
    const enabled = [...form.elements].filter(input=>!input.disabled);
    enabled.forEach(input=>{input.disabled = true;});
    notice.textContent = '保存中…';
    try {
      await save({revision,taskPoints:tasks.map(task=>task.points),
        people:people.map(({name,role,available,other})=>({name,role,available,other}))});
      dialog.close();
    } catch (error) {
      enabled.forEach(input=>{input.disabled = false;});
      notice.textContent = '保存を確認できません。'+error.message;
      submit.focus();
    }
  };
  dialog.showModal();
}

export function mountReleaseLoad(header,scope,byId,signal,onConflict) {
  const button = action('担当別の負荷');
  const status = element('span');
  status.setAttribute('role','status');
  button.disabled = true;
  const trial = action('担当を試算');
  trial.classList.add('scenario-open');
  trial.disabled = true;
  const people=element('div',null,'work-people');
  header.append(button,trial,status,people);
  const rowActions=header.parentElement.querySelectorAll('.row-trial');
  let serial = 0, invalidateTrial;
  return async items=>{
    const token = ++serial;
    const active = ()=>token===serial && !signal.aborted && header.isConnected;
    button.disabled = trial.disabled = true;
    people.replaceChildren();
    for(const action of rowActions)action.disabled=true;
    if (!items) {
      invalidateTrial?.();
      invalidateTrial = null;
      status.textContent = '';
      return;
    }
    status.textContent = '負荷を取得中…';
    function display(data,saved) {
      if (!active()) return;
      const expected = estimatedWork(items);
      if (data.publishAt !== items.find(item=>item.stage==='publish').at ||
          expected.length !== data.tasks.length || data.tasks.some((task,i)=>
            task.key!==expected[i].key || task.revision!==expected[i].revision)) {
        onConflict();
        return;
      }
      const load=compareLoad(data.tasks,data.people,data.publishAt);
      status.textContent = (saved?'保存済み · ':'')+summary(load);
      people.replaceChildren();
      for(const person of load.members){
        const card=element('div',null,'work-member');
        const name=element('b',person.name);
        name.append(element('small',person.role));
        const balance=element('strong',judgement(person));
        balance.className=person.excess!=null?'over':person.margin!=null?'free':'unknown';
        card.append(name,balance);
        if(person.capacity!=null && !person.remaining.missing){
          const bar=element('i',null,'capacity');
          const ratio=person.capacity>0?person.remaining.known/person.capacity:person.excess?1:0;
          bar.style.setProperty('--used',Math.min(100,ratio*100)+'%');
          card.append(bar);
        }
        card.append(element('small','残り '+quantity(person.remaining)+' / 枠 '+pt(person.capacity==null?null:Math.max(0,person.capacity))));
        people.append(card);
      }
      for(const action of rowActions){
        action.disabled=!action.dataset.task;
        action.onclick=()=>{invalidateTrial=openScenario(header,items,data,byId,action.dataset.task);};
      }
      button.disabled = false;
      trial.disabled = !data.tasks.length;
      trial.onclick = ()=>{ invalidateTrial = openScenario(header,items,data,byId); };
      button.onclick = ()=>edit(header,data,byId,async change=>{
        try {
          display(await request(scope,signal,change),true);
        } catch (error) {
          if (active() && error.conflict) onConflict();
          throw error;
        }
      });
    }
    try { display(await request(scope,signal),false); }
    catch (error) { if (active()) status.textContent = error.message; }
  };
}
