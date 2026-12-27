import { decimalMath, dateDay } from './milestone-schedule-math.mjs';
import { html, modal } from './gantt-adjust-conditions.mjs';
import { indexByKey, preview, proposal } from './gantt-adjustment.mjs';
import { buildProposals, selectProposals } from './gantt-proposals.mjs';

const day=d=>d?d.slice(5).split('-').map(Number).join('/'):'未算出';
const value=n=>n==null?'不明':n;
const show=(a,b,unit='')=>value(a)+(a===b?'':'→'+value(b))+unit;
const action=(name,text)=>'<button type="button" class="deck-more" data-next="'+name+'">'+text+' ›</button>';
const line=text=>'<p class="deck-note">'+text+'</p>';
const nextDay=d=>new Date(Date.parse(d)+86400000).toISOString().slice(0,10);
const labels={launch:'<span class="deck-goal-long">公開に間に合わせる</span><span class="deck-goal-short">公開予定</span>',due:'個別の期日',load:'負荷の平準化'};

function headroom(state,task,name) {
  const {plan,schedule}=state.current;
  if(!task || task.done || !task.remainingPoints || !schedule.calculated ||
     plan.planned.certainty!=='confirmed' || !plan.planned.date || schedule.calculated>plan.planned.date) return '';
  const math=decimalMath([task.remainingPoints]);
  const change=proposal(task);
  let amount=0;
  for(;amount<30;amount++) {
    change.remainingPoints=math.number(math.exact(task.remainingPoints)+BigInt(amount+1)*math.unit);
    const result=preview(state,change);
    if(result.error || !result.next.schedule.calculated)return line(name(task.key)+'の余裕　'+(amount?'少なくとも'+amount+'pt':'不明'));
    if(result.next.schedule.calculated>plan.planned.date)break;
  }
  return line(name(task.key)+'の余裕　'+amount+'pt'+(amount===30?'以上':'')+'（この作業だけを増やした場合）');
}

function routeBody(state,name,systems) {
  const {current}=state;
  const {schedule,plan}=current;
  const date=schedule.calculated;
  const tasks=indexByKey(plan.tasks);
  let rows='';
  for(const t of schedule.tasks) {
    const task=tasks.get(t.key);
    if(task.done || !t.finish) continue;
    const change=proposal(task);
    if(task.remainingPoints) {
      const math=decimalMath([task.remainingPoints]);
      change.remainingPoints=math.number(math.exact(task.remainingPoints)+math.unit);
    }
    else change.startDate=nextDay(t.finish.date);
    const test=task.key===plan.releaseKey?null:preview(state,change);
    const when=test?(test.error?null:test.next.schedule.calculated):date;
    if(!t.critical && (t.periodLimited || !when || when===date)) continue;
    const why=t.via.map(link=>(link.reason==='owner'?'同じ担当　':'前提　')+name(link.key)).join('・') ||
      task.predecessorKeys?.map(key=>'前提　'+name(key)).join('・') || '開始 '+day(task.startDate);
    rows+='<button type="button" class="deck-item" data-task-key="'+html(t.key)+'"><span><b>'+
      (t.critical?'CP　':'')+name(t.key)+'</b><strong>公開 '+day(when)+'</strong></span><small>'+why+
      '　余裕 '+value(t.slack)+'日</small></button>';
  }
  return line('公開予定 '+day(plan.planned.date)+'　見込み '+day(date))+
    systems.map(key=>headroom(state,tasks.get(key),name)).join('')+
    '<div class="deck-head"><b>固定順の作業と前提</b><span>1pt増（節目は翌日）</span></div>'+
    (rows||line('経路を算出できません。'))+action('back','対策に戻る');
}

export function proposalPanel(card,state,names,deck,adjust,undo,systems) {
  const {current}=state;
  const {schedule,plan,rows}=current;
  const tasks=indexByKey(plan.tasks);
  const name=key=>html((names.get(key)??'引継ぎ').replace(/^#\d+\s+/,''));
  let set;
  function open(path=false) {
    set??=buildProposals(state);
    const dlg=modal(card,path?'経路と余裕':'対策を比べる','');
    dlg.classList.add('deck-dialog');
    const body=dlg.querySelector('.sim-main');
    let choices;
    function draw(){
      const {goal,focus}=deck;
      choices=[];
      if(path) body.innerHTML=routeBody(state,name,systems);
      else {
        const selected=selectProposals(set,goal,focus);
        const tabs=Object.keys(labels).map(k=>'<button type="button" data-goal="'+k+
          '" aria-pressed="'+(goal===k)+'"><span>'+labels[k]+'</span><b>'+statusLabel(k)+'</b></button>').join('');
        const recent=deck.recent?'<div class="deck-recent"><span>反映済み　'+html(deck.recent)+
          '</span><button type="button" data-backstep>元に戻す</button></div>':'';
        body.innerHTML=recent+'<div class="deck-tabs">'+tabs+'</div>'+content(selected,goal,focus,choices);
      }
      body.scrollTop=0;
    }
    draw();
    if(!path && !schedule.published){
      const route=document.createElement('button');
      route.type='button';route.textContent='経路と余裕 ›';route.className='deck-back';
      route.onclick=()=>{dlg.close();open(true);};
      dlg.querySelector('footer').prepend(route);
    }
    body.onchange=e=>{
      if(!e.target.matches('[data-focus]'))return;
      deck.focus=e.target.value;draw();
      body.querySelector('[data-focus]')?.focus({preventScroll:true});
    };
    body.onclick=e=>{
      const btn=e.target.closest('button');
      if(!btn)return;
      const {goal,next,pick,more,taskKey}=btn.dataset;
      if(next==='back'){dlg.close();open();return;}
      if(btn.hasAttribute('data-backstep')){dlg.close();undo(true);return;}
      if(more!=null) {
        const group=btn.nextElementSibling;
        group.hidden=!group.hidden;
        btn.setAttribute('aria-expanded',String(!group.hidden));
        btn.textContent=group.hidden?'ほかの'+group.childElementCount+'案を見る':'ほかの案を閉じる';
        btn.focus({preventScroll:true});
        return;
      }
      if(goal||next) {
        deck.goal=goal||next;deck.focus='';draw();
        body.querySelector('[aria-pressed=true]').focus({preventScroll:true});
        return;
      }
      const choice=choices[pick];
      const key=choice?.key??taskKey;
      if(!key)return;
      const y=body.scrollTop;
      const expanded=[...body.querySelectorAll('[data-more]')].map(node=>node.getAttribute('aria-expanded')==='true');
      dlg.close();
      adjust(key,choice,()=>{
        const again=open(path);
        again.querySelectorAll('[data-more]').forEach((node,i)=>{if(expanded[i])node.click();});
        const target=[...again.querySelectorAll('button')].find(node=>choice?node.dataset.pick===pick:node.dataset.taskKey===taskKey);
        target?.focus({preventScroll:true});
        again.querySelector('.sim-main').scrollTop=y;
      });
    };
    return dlg;
  }
  function section(title,list,goal,focus,choices) {
    if(!list.length)return '';
    const seen=new Set();
    const first=[],rest=[];
    for(const entry of list) {
      const key=entry.change.key;
      const button='<button type="button" class="deck-item" '+(entry.cut?'data-cut ':'')+'data-pick="'+choices.length+'">'+
        itemBody(entry,goal,focus)+'</button>';
      choices.push(entry.change);
      if(first.length<3&&!seen.has(key)){first.push(button);seen.add(key);}
      else rest.push(button);
    }
    return '<div class="deck-head"><b>'+title+'</b><span>'+list.length+'案</span></div>'+first.join('')+
      (rest.length?'<button type="button" class="deck-more" data-more aria-expanded="false">ほかの'+rest.length+'案を見る</button><div hidden data-extra>'+rest.join('')+'</div>':'');
  }
  function statusLabel(goal) {
    const {m,planned}=set;
    if(schedule.published)return '公開済み';
    if(goal==='load'){
      const amounts=Object.values(m.pt);
      return !amounts.length||amounts.includes(null)?'残量不明':'残り '+Math.min(...amounts)+'〜'+m.peak+'pt';
    }
    if(goal==='due')return m.late==null?'判定保留':!m.late&&m.unknown?'未確定あり':'超過 '+m.late+'件';
    if(!m.date||!planned)return '判定保留';
    return m.date<=planned?'予定内':schedule.differenceDays+'日超過';
  }
  function itemBody(a,goal,focus) {
    const {key,from,to,points,n,m}=a;
    const label=a.cut?'残り '+show(points,a.change.remainingPoints,'pt'):html(from)+' → '+html(to)+'　'+points+'pt';
    const launch='公開 '+show(day(m.date),day(n.date))+
      (a.onTime==null?'':a.onTime?'　予定内':'　'+Math.round((Date.parse(n.date)-Date.parse(set.planned))/86400000)+'日超過');
    const target=focus || (a.better.includes(key)?key:a.better[0]);
    const due=goal==='due' && target ? (target===key?'':name(target)+'　')+show(day(m.ends.get(target)),day(n.ends.get(target)))+
      (n.gaps.get(target)>0?'　超過 '+n.gaps.get(target)+'日':'　期日内')+'　公開 '+day(n.date)+
      '　超過 '+show(m.late,n.late,'件')+' 計'+show(m.days,n.days,'日'):'';
    const balance=goal==='load'?html(from)+' '+show(m.pt[from],n.pt[from],'pt')+'　'+html(to)+' '+show(m.pt[to],n.pt[to],'pt')+
      '　公開 '+day(n.date)+'　空き待ち '+show(m.wait,n.wait,'日'):'';
    const info=balance || due || launch+'　超過 '+show(m.late,n.late,'件')+'　空き待ち '+show(m.wait,n.wait,'日');
    const risks=[['超過が増す作業',a.worse],['完了が遅くなる作業',a.later],['待ちが増える作業',a.waiting]]
      .filter(([,keys])=>keys.length).map(([label,keys])=>label+' '+keys.length+'件');
    return '<span><b>'+name(key)+'</b><strong>'+label+'　›</strong></span><small>'+info+'</small>'+
      (risks.length?'<em>'+risks.join('　')+'</em>':'');
  }
  function content(selected,goal,focus,choices) {
    const {status,m,moves,cuts,excluded,reasons}=selected;
    if(status==='published'||schedule.published)return line('公開済み　このリリースの対策はありません。');
    let body=line('公開予定 '+day(plan.planned.date)+(set.planned?'':'（未確定）')+'　見込み '+day(m.date)+'　'+statusLabel('launch'));
    if(schedule.handoffWait)body+=line('空き待ち合計 '+value(schedule.wait)+'平日（うち引継ぎ '+schedule.handoffWait+'平日）');
    if(m.unknown) body+=line('個別の期日は'+m.unknown+'件を判定保留');
    if(goal==='due' && focus && !m.lateKeys.includes(focus)) body+=line('対象　'+name(focus));
    if(goal==='due' && m.lateKeys.length && (!focus||m.lateKeys.includes(focus))){
      const options=m.lateKeys.map(key=>'<option value="'+html(key)+'" '+(key===focus?'selected':'')+'>'+name(key)+
        '　期日 '+day(tasks.get(key).due.date)+' ・ '+m.gaps.get(key)+'日超過</option>').join('');
      body+='<label class="deck-scope"><span>対象</span><select data-focus><option value="">超過している全'+m.lateKeys.length+'件</option>'+options+'</select></label>'+
        line('公開を遅らせず、超過'+m.late+'件の合計 '+m.days+'日を減らす案');
    }
    if(goal==='load'){
      const owners=Object.entries(m.pt);
      const options=owners.map(([id,pt])=>'<option value="'+html(id)+'" '+(id===focus?'selected':'')+'>'+html(id)+'　残り '+value(pt)+'pt</option>').join('');
      const bars=owners.map(([id,pt])=>'<div class="deck-meter"><b>'+html(id)+'</b><i style="width:'+
        (pt==null?0:100*pt/Math.max(m.peak,1))+'%"></i><span>'+value(pt)+'pt</span><span>空き待ち '+
        (m.ownerWait[id]==null?'不明':value(m.ownerWait[id])+'日')+'</span></div>').join('');
      body+='<label class="deck-scope"><span>負荷を減らす人</span><select data-focus><option value="">全担当</option>'+options+
        '</select></label><details><summary>担当別の残りptと空き待ち</summary>'+bars+'</details>'+
        line('2人の残りptの差を縮め、公開の遅れ・各作業の超過・空き待ちの合計を増やさない案');
    }
    if(status==='achieved'){
      if(goal==='launch')return body+line('公開予定に間に合う見込みです。')+(m.late?action('due','期日を過ぎる '+m.late+' 件を確認'):'')+action('load','担当の偏りと空き待ちを確認');
      return body+line(focus?'指定した作業は期日内の見込みです。':'公開を除く作業と節目はすべて期日内です。')+(focus?action('due','対象をすべてに戻す'):'')+action('load','担当の偏りと空き待ちを確認');
    }
    if(status==='unknown') body+=line('情報不足　'+reasons.map(html).join('・'));
    if(status==='none') body+=line('1件の変更で条件を満たす案はありません。');
    if(focus && !moves.length && !cuts.length) body+=action(goal,'対象をすべてに戻す');
    body+=section('担当を替える',moves,goal,focus,choices);
    if(goal!=='load')body+=section('作業を減らす（要検討）',cuts,goal,focus,choices);
    if(excluded.length) {
      const groups=new Map();
      for(const item of excluded) groups.set(item.reason,(groups.get(item.reason)??0)+1);
      body+='<details><summary>比較できない組合せ '+excluded.length+'件</summary>'+
        [...groups].map(([why,count])=>line(html(why)+'　'+count+'件')).join('')+'</details>';
    }
    return body+line('各案は今の割当から1件だけ変更。');
  }
  function link(key) {
    if(key!==plan.releaseKey && rows.get(key)?.differenceDays>0 && !rows.get(key).tentative)
      return '<button type="button" class="sim-focus">この期日の対策を見る ›</button>';
    if(key!==plan.releaseKey&&rows.get(key)?.wait>0)return '<button type="button" class="sim-focus">この担当の負荷を比べる ›</button>';
    return key===plan.releaseKey?'<button type="button" class="sim-focus">公開の対策を見る ›</button>':'';
  }
  function focus(key) {
    const row=rows.get(key);
    deck.goal=key===plan.releaseKey?'launch':row.differenceDays>0&&!row.tentative?'due':'load';
    deck.focus=deck.goal==='due'?key:deck.goal==='load'?row.owner:'';
    open();
  }
  // Reuse the current unfiltered state, even when rows are hidden or collapsed.
  // Only calculate one cut per eligible row here, not the full task/owner matrix.
  const cuts=new Map();
  function reduction(key) {
    const task=tasks.get(key);
    if(schedule.published || !task || task.done || !task.reducible || !(task.remainingPoints>1) || task.kind==='point')return null;
    const change=proposal(task);
    const math=decimalMath([task.remainingPoints]);
    change.remainingPoints=math.number(math.exact(task.remainingPoints)-math.unit);
    return change;
  }
  function cutEffect(task) {
    const change=reduction(task?.key);
    if(!change)return '—';
    if(cuts.has(task.key))return cuts.get(task.key);
    const attempt=preview(state,change);
    const result=attempt.next?.schedule;
    const days=!attempt.error && result?.calculated && schedule.calculated
      ?dateDay(schedule.calculated)-dateDay(result.calculated):null;
    const text=days===null?'未算出':days===0?'変化なし':days>0?days+'日早い':-days+'日遅い';
    cuts.set(task.key,text);
    return text;
  }
  function column(root) {
    const label=document.createElement('span');
    label.className='sim-effect';
    label.innerHTML='1pt減で<br>公開は';
    root.querySelector('.name-header').append(label);
    for(const row of root.querySelectorAll('[data-task]')) {
      const key=row.dataset.task;
      const cell=document.createElement('span');
      cell.className='sim-effect';
      cell.textContent=cutEffect(tasks.get(key));
      cell.title='1pt減らした場合の公開　'+cell.textContent;
      cell.classList.toggle('sim-cut-positive',cell.textContent.endsWith('早い'));
      row.append(cell);
    }
  }
  return {open,link,focus,column,reduction};
}
