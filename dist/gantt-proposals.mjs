import { metrics, preview, proposal } from './gantt-adjustment.mjs';
import { dateDay, decimalMath } from './milestone-schedule-math.mjs';
import { planOrder } from './gantt-simulation-people.mjs';

function summary(current) {
  const { tasks, loads, wait, handoffWait, published } = current.schedule;
  const ends = new Map(), waits = new Map(), gaps = new Map();
  const lateKeys = [];
  for (const row of tasks) {
    if (!row.finish) continue;
    ends.set(row.key,row.finish.date);
    waits.set(row.key,row.wait);
    if (row.key===current.plan.releaseKey || row.tentative || row.differenceDays==null) continue;
    gaps.set(row.key,Math.max(0,row.differenceDays));
    if (row.differenceDays>0) lateKeys.push(row.key);
  }
  const pt = Object.fromEntries(loads.map(w=>[w.id,w.remainingPoints]));
  const ownerWait = Object.fromEntries(loads.map(w=>[w.id,w.wait]));
  const amounts = Object.values(pt);
  const base = metrics(current);
  return {...base,wait,handoffWait,published,
    releaseKey:current.plan.releaseKey,pt,ownerWait,peak:Math.max(0,...amounts),ends,waits,gaps,lateKeys};
}

function difference(m,n,task,change,cut) {
  const better=[], worse=[], later=[], waiting=[];
  for (const [key,end] of n.ends) {
    if (key===m.releaseKey) continue;
    if (n.gaps.get(key)<m.gaps.get(key)) better.push(key);
    if (n.gaps.get(key)>m.gaps.get(key)) worse.push(key);
    if (end>m.ends.get(key)) later.push(key);
    if (n.waits.get(key)>m.waits.get(key)) waiting.push(key);
  }
  // Use the debited loads, including any handoff, for both sides of a comparison.
  const units=decimalMath([m.wait,n.wait,...Object.values(m.pt),...Object.values(n.pt)]);
  const squares=pt=>Object.values(pt).reduce((sum,v)=>sum+units.exact(v)**2n,0n);
  const balance=Number(squares(m.pt)-squares(n.pt))/Number(units.unit**2n);
  const help=units.number(units.exact(m.wait)-units.exact(n.wait));
  return {key:task.key,from:task.owner,to:change.owner,points:task.remainingPoints,cut,change,
    m,n,better,worse,later,waiting,advance:dateDay(m.date)-dateDay(n.date),balance,help};
}

// Compare every one-step edit against the same snapshot. Rebuild after applying,
// undoing or refreshing; never keep draft histories or the next plan in an idea.
export function buildProposals(state) {
  const excluded=[], reasons=[], options=[];
  const set={m:null,planned:null,options,excluded,reasons};
  if (!state) { reasons.push('試算条件なし'); return set; }
  const {current} = state;
  const {releaseKey,planned,people,tasks} = current.plan;
  const m = set.m = summary(current);
  if (planned?.certainty==='confirmed' && dateDay(planned.date)!==null) set.planned=planned.date;
  if (m.published) return set;
  if (!releaseKey || !m.date || m.wait===null || current.issues.length) {
    reasons.push(...new Set([...current.issues,...current.schedule.reasons,
      ...current.schedule.tasks.flatMap(t=>t.reasons)]));
    if (!reasons.length) reasons.push('日程未算出');
    return set;
  }
  function evaluate(task,change,cut) {
    const result=preview(state,change);
    const n=result.error ? null : summary(result.next);
    if (!n?.date || n.wait===null) {
      excluded.push({key:task.key,from:task.owner,to:change.owner,cut,reason:result.error || '日程未算出'});
      return;
    }
    const item=difference(m,n,task,change,cut);
    item.onTime=set.planned ? n.date<=set.planned : null;
    options.push(item);
  }
  // Round 5 builds its team from first appearances in the original plan,
  // including completed work. Append candidates absent from that plan last.
  const available=new Set(people.map(p=>p.id));
  const owners=new Set(state.original.tasks.map(t=>t.owner).filter(id=>available.has(id)));
  for (const id of available) owners.add(id);
  for (const task of tasks.slice().sort(planOrder)) {
    if (task.done || task.handoff || task.kind==='point' || !(task.remainingPoints>0)) continue;
    if (task.reducible===true && task.remainingPoints>1) {
      const math=decimalMath([task.remainingPoints]);
      const remainingPoints=math.number(math.exact(task.remainingPoints)-math.unit);
      evaluate(task,{...proposal(task),remainingPoints},true);
    }
    for (const id of owners) {
      if (id!==task.owner) evaluate(task,{...proposal(task),owner:id},false);
    }
  }
  return set;
}

// Round 5 uses stable plan/candidate order as the final tie-break.
const rank=a=>a.worse.length*10000+a.later.length*100+Math.max(-a.help,0);
const byDate=(a,b)=>b.advance-a.advance || rank(a)-rank(b) || a.n.days-b.n.days ||
  a.n.peak-b.n.peak || b.help-a.help || b.balance-a.balance;

const byDeadline=(a,b)=>a.worse.length-b.worse.length || a.n.late-b.n.late ||
  a.n.days-b.n.days || b.advance-a.advance || rank(a)-rank(b) ||
  b.help-a.help || b.balance-a.balance;

const byLoad=(a,b)=>a.n.peak-b.n.peak || b.balance-a.balance || b.help-a.help ||
  a.n.days-b.n.days || rank(a)-rank(b);

function narrowsGap({from,to,m,n}) {
  const units=decimalMath([m.pt[from],m.pt[to],n.pt[from],n.pt[to]]);
  // Handoffs can change the total. The sum of squares breaks ties only.
  const gap=pt=>{
    const delta=units.exact(pt[from])-units.exact(pt[to]);
    return delta<0n ? -delta : delta;
  };
  return gap(n.pt)<gap(m.pt);
}

export function selectProposals(set,goal='launch',focus='') {
  const {m,planned,options,excluded}=set;
  const result={status:'unknown',m,planned,moves:[],cuts:[],excluded,reasons:[...set.reasons]};
  if (m?.published) return {...result,status:'published'};
  if (result.reasons.length) return result;
  const stop=status=>({...result,status});
  const pending=reason=>({...result,reasons:[reason]});
  let choices;
  if (goal==='launch') {
    if (!planned) return pending('公開予定未確定');
    if (m.date<=planned) return stop('achieved');
    choices=options.filter(a=>a.advance>0).sort(byDate);
  } else if (goal==='due') {
    if (focus!=='' && !m.gaps.has(focus)) return pending('対象の期日未確定');
    if (focus!=='' ? m.gaps.get(focus)===0 : !m.late)
      return focus==='' && m.unknown ? pending('期日未確定の作業あり') : stop('achieved');
    choices=options.filter(a=>a.advance>=0 && a.n.days<m.days && a.n.late<=m.late &&
      (focus==='' || a.better.includes(focus))).sort(byDeadline);
  } else if (goal==='load') {
    if (focus!=='' && !Object.hasOwn(m.pt,focus)) return pending('対象の担当不明');
    choices=options.filter(a=>!a.cut && a.advance>=0 && !a.worse.length &&
      a.help>=0 && (focus==='' || a.from===focus) && narrowsGap(a)).sort(byLoad);
  } else return pending('目的未指定');
  if (!choices.length) {
    if (excluded.some(e=>(goal!=='load' || !focus || e.from===focus) &&
        /不明|未確定|未算出|未取得|情報不足/.test(e.reason)))
      return pending('未確認の候補あり');
    return stop('none');
  }
  result.status='ready';
  result.moves=choices.filter(a=>!a.cut);
  result.cuts=choices.filter(a=>a.cut);
  return result;
}
