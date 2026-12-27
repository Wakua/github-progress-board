import { memberProblem, revisedFields, sourceOf } from './gantt-adjust-validation.mjs';
import { indexByKey, validDay } from './gantt-adjustment.mjs';

export const html = value=>String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
export const number = (name,value,min=0)=>'<input type="number" name="'+name+'" min="'+min+'" step="any" value="'+html(value)+'" placeholder="不明">';
export const date = (name,value)=>'<input type="date" min="1000-01-01" max="9999-12-31" name="'+name+'" value="'+html(value)+'">';
export const readNumber = field=>field.value==='' ? null : field.valueAsNumber;
const check = (name,on,text)=>'<label class="sim-check"><input type="checkbox" name="'+name+'" '+(on?'checked':'')+'>'+text+'</label>';
const input = (name,value)=>'<input name="'+name+'" maxlength="160" value="'+html(value)+'">';
const button = (key,label)=>'<button type="button" data-'+key+'>'+label+'</button>';

export function modal(card,title,content,action) {
  const dialog=document.createElement('dialog');
  dialog.className='sim-dialog';
  dialog.setAttribute('aria-label',title);
  dialog.innerHTML='<form><header><h2>'+html(title)+'</h2><button type="button" aria-label="閉じる" data-close>×</button></header>'+
    '<div class="sim-main">'+content+'</div><footer><span role="alert"></span><button type="button" data-close>'+
    (action?'キャンセル':'閉じる')+'</button>'+(action?'<button class="sim-primary" type="submit">'+action+'</button>':'')+'</footer></form>';
  for(const control of dialog.querySelectorAll('[data-close]')) control.onclick=()=>dialog.close();
  dialog.onclose=()=>dialog.remove();
  card.append(dialog);
  dialog.showModal();
  return dialog;
}

function member(p) {
  const roles=(p.roles ?? []).join('、');
  return '<fieldset class="sim-person"><legend>'+html(p.id||'候補')+'</legend><div class="pair">'+
    '<label>担当'+input('person',p.id)+'</label><label>役割（読点区切り）'+input('roles',roles)+'</label>'+
    '<label>開始'+date('from',p.from)+'</label><label>終了'+date('through',p.through)+'</label>'+
    '<label>休暇控除後の引受可能pt'+number('capacity',p.capacity)+'</label>'+
    '<label>対象外の既存割当pt'+number('assigned',p.assigned)+'</label></div>'+
    '<div class="reservations">'+(p.blocked ?? []).map(reservation).join('')+'</div>'+
    button('block','休暇・既存割当の追加')+check('checkedTime',Array.isArray(p.blocked),'稼働しない区間を確認済み（なしを含む）')+
    button('remove','候補から外す')+'</fieldset>';
}
function reservation(item) {
  const from=item.start ?? {}, to=item.finish ?? {};
  return '<div class="slot"><select aria-label="区間の種類" name="kind"><option value="leave">休暇</option><option value="assigned"'+
    (item.kind==='assigned'?' selected':'')+'>既存割当</option></select>'+button('remove','区間を外す')+
    '<div class="pair"><label>初日'+date('first',from.date)+'</label><label>最終日'+date('last',to.date)+'</label>'+
    '<label>開始（日内比率）'+number('begin',from.fraction??0)+'</label><label>終了（日内比率）'+number('end',to.fraction??1)+'</label></div></div>';
}
function readMember(el) {
  const field=n=>el.querySelector('[name="'+n+'"]');
  const id=field('person').value.trim();
  const blocked=[...el.querySelectorAll('.slot')].map(slot=>{
    const control=n=>slot.querySelector('[name="'+n+'"]');
    const endpoint=(day,fraction)=>({date:control(day).value,fraction:readNumber(control(fraction))});
    return {kind:control('kind').value,start:endpoint('first','begin'),finish:endpoint('last','end')};
  });
  const roles=[...new Set(field('roles').value.split(/[、,]/).map(x=>x.trim()).filter(Boolean))];
  if(!id) throw Error('担当名を入力してください。');
  const from=field('from').value, through=field('through').value;
  if(from && through && through<from) throw Error(id+'の期間を確認してください。');
  if(blocked.length && !field('checkedTime').checked) throw Error(id+'の区間を確認してください。');
  const person={id,from,through,roles,capacity:readNumber(field('capacity')),assigned:readNumber(field('assigned')),
    blocked:field('checkedTime').checked ? blocked : null};
  const problem=memberProblem(person);
  if(problem)throw Error(id+'　'+problem);
  return person;
}

function fields(t,saved,title,review) {
  const changes=review?revisedFields(t,saved):[];
  const notice=changes.length?'<p>要確認　'+changes.join('・')+
    (saved?'　前回 '+html(saved.start??'未入力')+'／順 '+html(saved.order??'未入力')+'／'+html(saved.role||'未入力'):'')+
    '　現在の担当 '+html(t.owner??'未定')+'</p>':'';
  const use=key=>saved && !changes.includes(key) && saved.source;
  return '<fieldset class="sim-work"><legend>'+html(title)+'</legend>'+notice+'<div class="pair">'+
    '<label>計画順'+number('order',use('計画順')?saved.order:t.order)+'</label>'+
    '<label>必要な役割'+input('role',use('役割')?saved.role:t.role)+'</label>'+
    '<label>開始可能日'+date('start',use('開始可能日')?saved.start:t.startDate)+'</label>'+
    (t.remainingPoints>0?'<label>渡す側の引継ぎpt'+number('send',saved?.send)+'</label>'+
    '<label>受ける側の引継ぎpt'+number('receive',saved?.receive)+'</label>':'')+'</div>'+
    (t.remainingPoints>0?check('included',saved?.included,'引継ぎを残量に算入済み')+check('reducible',saved?.reducible,'1pt削減可能'):'')+'</fieldset>';
}
function readTask(el,t) {
  const field=n=>el.querySelector('[name="'+n+'"]');
  const start=field('start').value;
  return {key:t.key,source:sourceOf(t),order:readNumber(field('order')),role:field('role').value.trim(),start:validDay(start)?start:null,
    send:field('send')?readNumber(field('send')):null,receive:field('receive')?readNumber(field('receive')):null,
    included:Boolean(field('included')?.checked),reducible:Boolean(field('reducible')?.checked)};
}

export function editConditions(card,scenario,names,save,warning={}) {
  const {seed,settings}=scenario;
  const tasks=seed.tasks.filter(t=>!t.done);
  const prior=indexByKey(settings?.tasks ?? []);
  const people=settings?.people ?? [...new Set(tasks.map(t=>t.owner).filter(Boolean))].map(id=>({id,from:seed.baseDate}));
  if(warning.blocked)return modal(card,'試算条件',html(warning.reason));
  const review=Boolean(warning.reason);
  const dialog=modal(card,'試算条件',
    (review?'<p role="status">'+html(warning.reason)+'</p>'+
      check('confirm',false,warning.unreadable?'以前の条件を置き換えて作り直す':'現在の作業と稼働条件を確認した'):'')+
    '<p>平日1人1pt。空欄は不明。引継ぎ不要なら両側に0を入力します。</p>'+
    '<details open><summary>担当と余力</summary><div class="people">'+people.map(member).join('')+'</div>'+
    button('add','候補を追加')+'</details><details'+(review?' open':'')+'><summary>作業順・役割・引継ぎ・削減</summary>'+
    tasks.map(t=>fields(t,prior.get(t.key),names.get(t.key),review)).join('')+'</details>'+
    '<p>このブラウザーと保存HTMLに試算条件を残します。正式な担当・日程には反映しません。</p>'+
    (scenario.history.length?'<p>条件を変更すると現在の試算履歴は消えます。</p>':'')+
    (settings?.enabled?button('disable','元のガントに戻す'):'') ,'条件を保存して試算');
  const form=dialog.querySelector('form');
  form.onclick=e=>{
    if(e.target.matches('[data-add]')){
      const list=form.querySelector('.people');
      list.insertAdjacentHTML('beforeend',member({from:seed.baseDate}));
      list.lastElementChild.querySelector('input').focus();
    }
    if(e.target.matches('[data-remove]')) e.target.closest('.slot,.sim-person').remove();
    if(e.target.matches('[data-block]')) e.target.previousElementSibling.insertAdjacentHTML('beforeend',reservation({}));
    if(e.target.matches('[data-disable]')) commit({...settings,enabled:false});
  };
  async function commit(value) {
    try { await save(value,dialog); dialog.close(); }
    catch(error){form.querySelector('[role=alert]').textContent=error instanceof DOMException?'保存できません。ブラウザーの保存設定と空き容量を確認してください。':error.message;}
  }
  form.onsubmit=e=>{
    e.preventDefault();
    try {
      if(review && !form.elements.namedItem('confirm').checked)throw Error('試算条件の確認欄にチェックしてください。');
      const people=[...form.querySelectorAll('.sim-person')].map(readMember);
      if(new Set(people.map(p=>p.id)).size!==people.length) throw Error('同じ担当は1人にまとめてください。');
      const rows=[...form.querySelectorAll('.sim-work')].map((el,i)=>readTask(el,tasks[i]));
      if(rows.some(t=>t.start && Math.abs(Date.parse(t.start)-Date.parse(seed.baseDate))>3660*86400000) ||
        people.some(p=>[p.from,p.through].some(d=>d && Math.abs(Date.parse(d)-Date.parse(seed.baseDate))>3660*86400000))) throw Error('試算期間は基準日前後10年以内にしてください。');
      commit({enabled:true,people,tasks:rows,asOf:seed.baseDate});
    } catch(error){form.querySelector('[role=alert]').textContent=error.message;}
  };
}
