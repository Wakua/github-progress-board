import { reviewReason } from './gantt-adjust-validation.mjs';
import { simulateGantt } from './gantt-simulation.mjs';
import { changePlan } from './gantt-simulation-people.mjs';
import { publicationDates } from './gantt-calendar.mjs';

export const validDay = date=>Boolean(publicationDates({planned:date}).planned);
export const indexByKey = rows=>new Map(rows.map(row=>[row.key,row]));
const mode = value=>({確定:'confirmed',仮置き:'tentative',不明:'unknown'})[value] ?? 'unknown';

// A release's registered plan order is independent of search, folding and the rendered sort.
export function adjustmentSeed(input,result,milestone,dates,order,projectUrl) {
  const fields = indexByKey(input.issues);
  const targets = new Set(milestone.taskKeys);
  const notes = indexByKey(dates.rows);
  const parents = new Map();
  for (const {from,to} of result.edges) {
    if (!parents.has(to)) parents.set(to,[]);
    parents.get(to).push(from);
  }
  const tasks = result.tasks.filter(t=>targets.has(t.key)).map(t=>{
    const issue = fields.get(t.key);
    const plan = issue.planning;
    const first = plan.iteration.value?.startDate;
    const role = plan.phase?.problem ? null : plan.phase?.value;
    const note = notes.get(t.key)?.note;
    const done = issue.completion.value==='done';
    const release = dates.shipKey===t.key;
    const ready = issue.blockedBy.complete && (done || t.earliestStart);
    return {
      key:t.key, order:order.get(t.key) ?? null, done,
      predecessorKeys:ready ? parents.get(t.key) ?? [] : null,
      kind:release ? 'release' : t.remainingPoints===0 ? 'point' : 'work',
      remainingPoints:t.remainingPoints ?? null, owner:plan.owner.problem ? null : plan.owner.value,
      role:({実装:'開発',検証:'テスト'})[role] ?? role ?? '',
      startDate:validDay(first) ? first : null,
      due:{date:note?.date ?? null,certainty:mode(note?.certainty)},
    };
  });
  return {baseDate:input.baseDate, milestoneUrl:milestone.key, projectUrl,
    releaseKey:dates.shipKey ?? null, planned:{date:dates.release?.date ?? null,certainty:mode(dates.release?.certainty)}, tasks};
}

// Retain only fields needed by this release, even when other releases share the browser.
export function readConditions(saved,seed) {
  if(saved===null)return null;
  const invalid=()=>{throw Error('試算条件を確認してください。');};
  const text=value=>typeof value==='string';
  const nonnegative=value=>Number.isFinite(value)&&value>=0;
  const optional=value=>value===null || nonnegative(value);
  const day=value=>value===null || validDay(value);
  if(typeof saved.enabled!=='boolean'||!Array.isArray(saved.tasks)||!Array.isArray(saved.people)||
    (saved.asOf!==undefined&&!validDay(saved.asOf)))invalid();
  const active=new Set(seed.tasks.map(t=>t.key));
  const tasks=saved.tasks.filter(t=>active.has(t.key)).map(({key,order,role,start,send,receive,included,reducible,source})=>{
    if(!optional(order)||!text(role)||!day(start)||!optional(send)||!optional(receive)||
      typeof included!=='boolean'||typeof reducible!=='boolean')invalid();
    const record={key,order,role,start,send,receive,included,reducible};
    if(source!==undefined){
      if(!optional(source.order)||!day(source.start)||!text(source.role)||!(source.owner===null||text(source.owner)))invalid();
      record.source={start:source.start,order:source.order,role:source.role,owner:source.owner};
    }
    return record;
  });
  const endpoint=({date,fraction})=>{
    if(!validDay(date)||!nonnegative(fraction))invalid();
    return {date,fraction};
  };
  const people=saved.people.map(({id,from,through,roles,capacity,assigned,blocked})=>{
    if(!text(id)||!id.trim()||!Array.isArray(roles)||!roles.every(text)||!optional(capacity)||!optional(assigned)||
      (from!==''&&!validDay(from))||(through!==''&&!validDay(through))||!(blocked===null||Array.isArray(blocked)))invalid();
    return {id,from,through,roles,capacity,assigned,
      blocked:blocked===null?null:blocked.map(({kind,start,finish})=>{
        if(!['leave','assigned'].includes(kind))invalid();
        return {kind,start:endpoint(start),finish:endpoint(finish)};
      })};
  });
  if(new Set(people.map(p=>p.id)).size!==people.length||indexByKey(tasks).size!==tasks.length)invalid();
  return {enabled:saved.enabled,people,tasks,...(saved.asOf?{asOf:saved.asOf}:{})};
}

export function makePlan(seed,settings) {
  // A persisted release must be checked against the current snapshot, including on export.
  if((seed.milestoneUrl || settings.asOf) && reviewReason(seed,settings))return null;
  const entries = indexByKey(settings.tasks);
  const tasks = seed.tasks.map(t=>{
    const data = entries.get(t.key);
    return {...t, order:data?.order ?? null, role:data?.role ?? null,
      reducible:data?.reducible===true, startDate:data ? data.start : t.startDate};
  });
  return {...seed,tasks,people:settings.people,change:null};
}

// Rebuild from the original on every preview. Moving twice must not charge a handoff twice.
export function runAdjustment(original, settings, changes) {
  let tasks = original.tasks.map(task=>{
    const edit = changes.get(task.key);
    return !edit ? task : {...task,remainingPoints:edit.remainingPoints,startDate:edit.startDate,
      due:{date:edit.due.date,certainty:edit.due.certainty}};
  });
  const changesByKey = indexByKey(settings.tasks);
  const issues = [];
  for (const task of original.tasks) {
    const change = changes.get(task.key);
    if (!change || task.owner===change.owner) continue;
    const config = changesByKey.get(task.key);
    const handoffs = [];
    for (const [field,owner] of [['send',task.owner],['receive',change.owner]]) {
      const points = config?.[field];
      if (points==null) { issues.push('引継ぎ不明'); break; }
      if (points) handoffs.push({id:task.key,owner,points,included:config.included});
    }
    if (issues.length) break;
    const updated = changePlan(tasks,{key:task.key,owner:change.owner,handoffs});
    if (updated.reasons) {issues.push(...updated.reasons);break;}
    tasks=updated.tasks;
  }
  const plan={...original,tasks};
  const schedule=simulateGantt(plan).before;
  const rows=indexByKey(schedule.tasks);
  return {plan,schedule,rows,issues};
}

export function proposal(task) {
  return {key:task.key, owner:task.owner, startDate:task.startDate, remainingPoints:task.remainingPoints,
    due:{date:task.due.date,certainty:task.due.certainty}};
}

export function preview(state,change) {
  const original = state.original.tasks.find(t=>t.key===change.key);
  const changes=new Map(state.changes);
  if (!original || original.done) return {error:'完了済みの作業は変えられません。'};
  if (original.remainingPoints==null) return {error:'残りの作業量が不明です。'};
  if (original.remainingPoints>0 && (!(change.remainingPoints>0) || !Number.isFinite(change.remainingPoints))) return {error:'残りの作業量を確認してください。'};
  if (original.remainingPoints===0 && change.owner!==original.owner) return {error:'0日の担当は変更できません。'};
  if (original.startDate && change.startDate!==original.startDate && change.startDate<state.original.baseDate) return {error:'基準日以降の開始日を指定してください。'};
  if (Math.abs(Date.parse(change.startDate)-Date.parse(state.original.baseDate))>3660*86400000 || !validDay(change.startDate) || change.due.date && !validDay(change.due.date)) return {error:'日付を確認してください。'};
  if (JSON.stringify(proposal(original))===JSON.stringify(change)) changes.delete(change.key);
  else changes.set(change.key,change);
  const current=state.current;
  const next=runAdjustment(state.original,state.settings,changes);
  const moved=next.rows.get(change.key);
  const error=next.issues[0] || moved?.reasons[0] || (!moved && '日程未算出');
  if(error)return {error};
  const impact=next.schedule.tasks.filter(t=>{
    const old=current.rows.get(t.key);
    return t.key!==change.key && (old?.finish?.date!==t.finish?.date || old?.start?.date!==t.start?.date ||
      old?.start?.fraction!==t.start?.fraction || old?.finish?.fraction!==t.finish?.fraction || old?.slack!==t.slack || old?.wait!==t.wait ||
      JSON.stringify(old?.prerequisiteWait)!==JSON.stringify(t.prerequisiteWait) ||
      JSON.stringify(old?.ownerWait)!==JSON.stringify(t.ownerWait));
  });
  const lost=impact.find(t=>!t.finish && current.rows.get(t.key)?.finish);
  if(lost)return {error:lost.reasons[0] || '他の作業の日程未算出'};
  return {next,changes,impact};
}

export function metrics({plan,schedule,rows}) {
  let late=0,days=0,unknown=0;
  for(const t of plan.tasks) {
    if (t.done || t.handoff) continue;
    const row=rows.get(t.key);
    if(t.key===plan.releaseKey) continue;
    if(t.due.certainty!=='confirmed'||row?.differenceDays==null) unknown++;
    else if(row.differenceDays>0){late++;days+=row.differenceDays;}
  }
  return {late:plan.releaseKey?late:null,days,unknown,wait:schedule.wait??null,date:schedule.calculated};
}
