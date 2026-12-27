import { decimalMath } from './milestone-schedule-math.mjs';
import { positionText } from './gantt-axis.mjs';
import { html, date, number, readNumber, modal } from './gantt-adjust-conditions.mjs';
import { indexByKey, proposal, preview, metrics, runAdjustment } from './gantt-adjustment.mjs';

const short = value=>value ? value.slice(5).split('-').map(Number).join('/') : '未算出';
const fmt = n => n==null?'不明':String(n);
const sum = rows=>{
  const {exact,number}=decimalMath(rows.map(w=>w.days));
  return number(rows.reduce((total,w)=>total+exact(w.days),0n));
};
function pair(label,a,b) {
  return '<div class="sim-pair"><span>'+label+'</span><b>'+html(a)+' → '+html(b)+'</b></div>';
}
function impactDetails(old,row,title) {
  const fields=[];
  for(const [key,label] of [['start','開始'],['finish','完了']]) {
    const a=old[key], b=row[key];
    if(a?.date!==b?.date) fields.push(pair(label,a?.date??'未算出',b?.date??'未算出'));
    else if(a?.fraction!==b?.fraction) fields.push(pair(label+'（日内の位置）',fmt(a?.fraction),fmt(b?.fraction)));
  }
  if(old.wait!==row.wait) fields.push(pair('引継ぎ込みの空き待ち（平日）',fmt(old.wait),fmt(row.wait)));
  if(old.slack!==row.slack) fields.push(pair('余裕（日）',fmt(old.slack),fmt(row.slack)));
  for(const [key,label] of [['ownerWait','作業本体の空き待ち'],['prerequisiteWait','前提待ち']]) {
    const a=sum(old[key]), b=sum(row[key]);
    if(a!==b) fields.push(pair(label+'（平日）',a,b));
    else if(JSON.stringify(old[key])!==JSON.stringify(row[key])) fields.push('<p>'+label+'の区間・対象が変化</p>');
  }
  return '<section><b>'+html(title)+'</b>'+fields.join('')+'</section>';
}
function late(m) {
  return m.late===null?'集計保留':m.late+'件 計'+m.days+'日'+(m.unknown?'（保留'+m.unknown+'件）':'');
}
function badge(schedule) {
  if(schedule.published)return '公開済み';
  const days=schedule.differenceDays;
  return short(schedule.calculated)+(schedule.tentative?'（仮）':days==null?'':days>0?'　'+days+'日超過':'　予定内');
}
function transfers(schedule,key,names) {
  return schedule.handoffs.filter(t=>t.target===key).map(t=>
    '<p>引継ぎ　'+html(t.owner)+'　'+fmt(t.remainingPoints)+'pt　空き待ち '+sum(t.ownerWait)+'平日</p>'+waits(t,names)).join('');
}
function waits(row,names) {
  const name=k=>html(names.get(k) ?? (k.startsWith('handoff:')?'引継ぎ':'作業名未取得'));
  const periods=new Map();
  for(const w of row.ownerWait) {
    const id=JSON.stringify([w.kind,w.keys]);
    if(!periods.has(id)) periods.set(id,[]);
    periods.get(id).push(w);
  }
  const interval=w=>positionText(w.start)+' 〜 '+positionText(w.finish);
  return row.reasons.map(html).join('・')+row.prerequisiteWait.map(w=>'<p>前提待ち '+w.days+'平日　'+w.keys.map(name).join('、')+'<br>'+interval(w)+'</p>').join('')+
    [...periods.values()].map(list=>'<p class="sim-wait">'+html(row.owner)+'さんの空き待ち '+sum(list)+'平日　'+
      (list[0].keys.length?list[0].keys.map(name).join('、'):list[0].kind==='leave'?'休暇':'既存割当')+'<br>'+
      list.map(interval).join('<br>')+'</p>').join('');
}

export function simulationDetails(state,key,names) {
  const t=state?.current.rows.get(key);
  if(!t) return '';
  const order=t.via.filter(entry=>entry.reason==='owner').map(entry=>html(names.get(entry.key)??'引継ぎ'));
  if(!t.start && !t.reasons.length) return '';
  return '<section class="sim-detail"><b>試算　'+short(t.start?.date)+' → '+short(t.finish?.date)+'</b>'+
    (t.periodLimited?'<p>稼働期間の終了による制約　公開から逆算した余裕 '+fmt(t.releaseSlack)+'日</p>':'')+transfers(state.current.schedule,key,names)+
    (order.length?'<p>同じ担当の直前の作業　'+order.join('、')+'</p>':'')+waits(t,names)+'<p>前提待ち '+sum(t.prerequisiteWait)+'平日　空き待ち '+fmt(t.wait)+'平日（引継ぎ込み）</p></section>';
}

export function adjustTask(card,state,key,names,apply,choice,back) {
  const t=state.current.plan.tasks.find(t=>t.key===key);
  if(!t || t.done) return;
  const cur=state.current.rows.get(key);
  const work=t.kind!=='point' && t.remainingPoints>0;
  const option=id=>'<option value="'+html(id)+'" '+(t.owner===id?'selected':'')+'>'+html(id??'未定')+'</option>';
  const owners=[...new Set([t.owner,...state.settings.people.map(p=>p.id)])];
  const title=names.get(key).replace(/^#\d+\s+/,'');
  const dialog=modal(card,title,
    '<div class="sim-caption">'+html(t.role)+(cur.periodLimited?'　稼働期間の制約による余裕 ':'　割当順を固定した余裕 ')+fmt(cur.slack)+'日　見込み '+short(cur.finish?.date)+'</div>'+
    '<div class="pair"><label>担当<select name="owner" '+(work?'':'disabled')+'>'+owners.map(option).join('')+'</select></label>'+
    (work?'<label>残り作業量（pt）'+number('remaining',t.remainingPoints)+'</label>':t.remainingPoints==null?'<span>残量不明</span>':'<span>0日</span>')+
    '<label>'+(work?'開始日':t.kind==='release'?'公開の開始日':'受渡・判定日')+date('start',t.startDate)+'</label>'+
    '<label>'+(t.kind==='release'?'作業の期日（公開予定は別）':'期日')+date('due',t.due.date)+'</label></div>'+
    '<label class="sim-check"><input type="checkbox" name="tentative" '+(t.due.certainty==='tentative'?'checked':'')+'>日付を仮置き</label>'+
    '<div class="sim-preview" aria-live="polite"></div><div class="sim-other"></div>','調整案に反映');
  const form=dialog.querySelector('form');
  const f=form.elements;
  if(choice) {
    f.owner.value=choice.owner??'';
    if(work) f.remaining.value=choice.remainingPoints;
    f.start.value=choice.startDate;
    f.due.value=choice.due.date??'';
    f.tentative.checked=choice.due.certainty==='tentative';
  }
  if(back){
    const link=document.createElement('button');
    link.type='button';
    link.className='deck-back';
    link.textContent='‹ 比較に戻る';
    link.onclick=()=>{dialog.close();back();};
    form.querySelector('footer').prepend(link);
  }
  (f.owner.disabled?f.start:f.owner).focus({preventScroll:true});
  const current=metrics(state.current);
  function render() {
    const edit=proposal(t);
    edit.owner=f.owner.value || null;
    if(work) edit.remainingPoints=readNumber(f.remaining);
    edit.startDate=f.start.value;
    edit.due={date:f.due.value||null,certainty:!f.due.value?'unknown':f.tentative.checked?'tentative':
      t.due.certainty==='unknown' && t.due.date===f.due.value?'unknown':'confirmed'};
    const attempt=preview(state,edit);
    const {next,impact,error}=attempt;
    const btn=form.querySelector('[type=submit]');
    btn.disabled=Boolean(error)||JSON.stringify(edit)===JSON.stringify(proposal(t));
    form.querySelector('[role=alert]').textContent=error??'';
    const panel=form.querySelector('.sim-preview');
    const more=form.querySelector('.sim-other');
    panel.replaceChildren();
    more.replaceChildren();
    if(error || !next) {
      panel.textContent='変更後は未算出';
      return;
    }
    const row=next.rows.get(key);
    const m=metrics(next);
    const points=next.schedule.loads.find(p=>p.id===edit.owner);
    const prerequisites=t.predecessorKeys?.map(k=>html(names.get(k)??'引継ぎ')).join('、');
    const moreWait=impact.filter(task=>task.wait>state.current.rows.get(task.key).wait);
    const delayed=impact.filter(task=>task.finish?.date && state.current.rows.get(task.key).finish?.date<task.finish.date);
    const load=(schedule,id)=>fmt(schedule.loads.find(worker=>worker.id===id)?.remainingPoints)+'pt';
    const changes=[...new Set([t.owner,edit.owner])].filter(Boolean).map(id=>pair(html(id)+'の残り',load(state.current.schedule,id),load(next.schedule,id))).join('');
    panel.innerHTML=pair('作業完了',short(cur.finish?.date),short(row?.finish?.date))+
      pair('公開見込み',short(current.date),badge(next.schedule))+
      pair('期日超過',late(current),late(m))+
      pair('空き待ちの合計',fmt(current.wait),fmt(m.wait)+'平日')+
      (edit.owner!==t.owner?changes:'')+
      (moreWait.length?'<p class="deck-late">空き待ちが増える作業　'+moreWait.map(item=>html(names.get(item.key))).join('、')+'</p>':'')+
      (delayed.length?'<p class="deck-late">完了が遅くなる作業　'+delayed.map(item=>html(names.get(item.key))).join('、')+'</p>':'')+
      (prerequisites?'<p>前提　'+prerequisites+'</p>':'')+
      (state.current.schedule.handoffWait||next.schedule.handoffWait?
        pair('うち引継ぎ',fmt(state.current.schedule.handoffWait),fmt(next.schedule.handoffWait)+'平日'):'')+
      transfers(next.schedule,key,names)+(row?waits(row,names):'')+
      (points?'<p>余力 '+fmt(points.available)+'pt　'+points.reasons.map(html).join('・')+'</p>':'')+
      (next.schedule.reasons.length?'<p>公開　'+next.schedule.reasons.map(html).join('・')+'</p>':'')+
      (impact.length?'<details><summary>ほかの作業の変化 '+impact.length+'件</summary>'+impact.map(other=>{
        const old=state.current.rows.get(other.key);
        return impactDetails(old,other,names.get(other.key));
      }).join('')+'</details>':'');
    if(work) {
      const math=decimalMath([edit.remainingPoints]);
      for(const delta of [-1n,1n]) {
        const remainingPoints=math.number(math.exact(edit.remainingPoints)+delta*math.unit);
        if(remainingPoints<=0) continue;
        const alternative=preview(state,{...edit,remainingPoints});
        const button=document.createElement('button');
        button.type='button';
        button.textContent='残り'+remainingPoints+'ptに変更　'+(alternative.error || badge(alternative.next.schedule));
        button.onclick=()=>{f.remaining.value=String(remainingPoints);render();};
        more.append(button);
      }
      const choices=document.createElement('details');
      choices.innerHTML='<summary>担当ごとの公開見込み</summary>';
      choices.ontoggle=()=>{
        if(!choices.open || choices.children.length>1) return;
        for(const owner of owners.filter(Boolean)) {
          const other=preview(state,{...edit,owner});
          const button=document.createElement('button');
          button.type='button';
          button.textContent=owner+'　'+(other.error || badge(other.next.schedule));
          button.disabled=Boolean(other.error);
          button.onclick=()=>{f.owner.value=owner;render();};
          choices.append(button);
        }
      };
      more.append(choices);
      const days=document.createElement('p');
      days.textContent='作業日　'+(row?.segments.map(s=>short(s.start.date)).join('、')||'未算出');
      more.append(days);
    }
    return btn.disabled?null:attempt;
  }
  form.oninput=render;
  form.onsubmit=e=>{
    e.preventDefault();
    const result=render();
    if(result){dialog.close();apply([...result.changes.values()],key);}
  };
  render();
}

export function historyView(card,state,names,reset) {
  const baseline=runAdjustment(state.original,state.settings,new Map());
  const initial=indexByKey(state.original.tasks);
  const render=t=>html(t.owner)+'　'+t.remainingPoints+'pt　'+short(t.startDate)+'〜'+short(t.due.date)+(t.due.certainty==='tentative'?'（仮）':'');
  const dialog=modal(card,'変更一覧','<div class="sim-preview">'+pair('公開見込み',short(baseline.schedule.calculated),badge(state.current.schedule))+'</div>'+
    ([...state.changes].map(([key,change])=>'<section><b>'+html(names.get(key))+'</b><p>'+render(initial.get(key))+'</p><p>変更後　'+render(change)+'</p></section>').join('')||'<p>変更なし</p>')+
    '<p>試算は正式な担当や日程を変更しません。変更の履歴は保存HTMLに含まれます。</p>'+
    (state.changes.size?'<button type="button" data-reset>全て初期値に戻す</button>':''));
  const button=dialog.querySelector('[data-reset]');
  if(button) button.onclick=()=>{dialog.close();reset();};
}
