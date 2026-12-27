import { dateDay, dayString, decimalMath, nextWeekday, position,
  startCoordinate, endCoordinate } from './milestone-schedule-math.mjs';
import { changePlan, compare, known, named, peopleFor, planOrder } from './gantt-simulation-people.mjs';
import { traceCritical } from './gantt-simulation-path.mjs';

const max = (a,b) => a > b ? a : b;
const unique = values => [...new Set(values)];
const reasonsFor = task => unique(task.reasons);
const dateDiff = (a,b) => a && b ? dateDay(a)-dateDay(b) : null;

function makeClock(input,tasks) {
  const base = dateDay(input.baseDate);
  if (base === null) return null;
  const values = tasks.map(t=>t.remainingPoints);
  for (const p of input.people ?? []) {
    values.push(p?.capacity,p?.assigned);
    if (Array.isArray(p?.blocked)) for (const b of p.blocked)
      values.push(b?.start?.fraction,b?.finish?.fraction);
  }
  const math = decimalMath(values);
  const origin = nextWeekday(base);
  const at = (x,finish=false)=>position(origin,x,math,finish,finish ? math.unit : 0n);
  return {base,origin,math,at,startDay:x=>dateDay(at(x).date),
    start:d=>BigInt(startCoordinate(origin,d))*math.unit,
    end:d=>BigInt(endCoordinate(origin,d))*math.unit};
}

function prepare(raw) {
  const tasks = raw.map(t=>({...t,done:t.done===true,slack:null,releaseSlack:null,parts:[],parents:[],reasons:[],prerequisiteWait:[],ownerWait:[]}));
  const byKey = new Map(tasks.map(t=>[t.key,t]));
  if (byKey.size!==tasks.length || tasks.some(t=>!named(t.key))) return null;
  for (const t of tasks) {
    if (t.done) continue;
    if (!known(t.remainingPoints)) t.reasons.push('残量不明');
    if (!known(t.order)) t.reasons.push('順序不足');
    if (dateDay(t.startDate)===null) t.reasons.push('開始条件不明');
    if (!['work','point','release'].includes(t.kind)) t.reasons.push('種別不明');
    if (t.kind==='point' && t.remainingPoints>0) t.reasons.push('節目の残量が不整合');
    if (!Array.isArray(t.predecessorKeys)) t.reasons.push('前提未取得');
    else for (const key of unique(t.predecessorKeys)) {
      const parent = byKey.get(key);
      if (!parent) t.reasons.push('前提不足');
      else if (!parent.done) t.parents.push(parent);
    }
  }
  tasks.sort(planOrder);
  return {tasks,byKey};
}

// Preserve the plan's priority among tasks whose prerequisites are placed.
// Unresolved work cannot silently free its owner's calendar.
function orderedTasks(tasks,workers) {
  const pending = new Set(tasks.filter(t=>!t.done));
  const ordered = [];
  while (pending.size) {
    const task = Array.from(pending).find(t=>t.parents.every(p=>!pending.has(p)));
    if (!task) break;
    pending.delete(task);
    ordered.push(task);
  }
  for (const task of pending) task.reasons.push('前提の循環またはその後続');
  for (const task of tasks) {
    if (task.done || task.remainingPoints===0) continue;
    const worker = workers.get(task.owner);
    if (worker) task.reasons.push(...worker.issues);
  }
  const busy = new Set();
  let changed;
  do {
    changed = false;
    for (const t of tasks) {
      if (t.done) continue;
      if (!t.reasons.length && t.parents.some(p=>p.reasons.length)) {
        t.reasons.push('前提未確定'); changed=true;
      }
      if (t.remainingPoints===0 || !named(t.owner)) continue;
      if (t.reasons.length && !busy.has(t.owner)) { busy.add(t.owner); changed=true; }
      if (!t.reasons.length && busy.has(t.owner)) { t.reasons.push('担当の空き不明'); changed=true; }
    }
  } while (changed);
  return ordered;
}

function interval(clock,start,end,keys) {
  return {start:clock.at(start),finish:clock.at(end,true),keys,days:clock.math.number(end-start)};
}

function place(task,workers,clock) {
  if (task.reasons.length) return;
  const day = Math.max(dateDay(task.startDate),clock.base);
  const floor = clock.start(day);
  const previous = task.parents.map(p=>p.parts.at(-1));
  if (previous.some(p=>!p)) { task.reasons.push('前提未確定'); return; }
  const ready = previous.reduce((d,p)=>max(d,p.point ? clock.start(p.day+1) : p.end),floor);
  const point = task.remainingPoints===0 && task.kind!=='work';
  const lag = task.kind==='release' ? 1 : 0;
  const pointDay = point ? previous.reduce((d,p)=>Math.max(d,p.day+lag),day) : null;
  const waitEnd = point ? previous.reduce((d,p)=>max(d,p.point ? clock.start(p.day) : p.end),floor) : ready;
  if (waitEnd>floor) {
    const keys = previous.filter(p=>(p.point ? clock.start(p.day+Number(!point)) : p.end)===waitEnd).map(p=>p.key);
    task.prerequisiteWait.push(interval(clock,floor,waitEnd,keys));
  }
  if (point) {
    task.parts.push({key:task.key,point,lag,day:pointDay});
    return;
  }
  if (!task.remainingPoints) {
    task.parts.push({key:task.key,start:ready,end:ready,day:clock.startDay(ready)});
    return;
  }
  const worker = workers.get(task.owner);
  const {period,bookings} = worker;
  if (worker.uncertain) { task.reasons.push('担当の空き不明'); return; }
  let cursor = max(ready,period.start);
  let left = clock.math.exact(task.remainingPoints);
  // Book gaps only; reservations in the future do not serialize an entire person.
  for (const slot of [...bookings,{start:period.end,end:period.end}]) {
    if (slot.end<=cursor) continue;
    if (cursor<slot.start) {
      const end = cursor+left < slot.start ? cursor+left : slot.start;
      // Keep a node per worked day, so a day of leave can split a later
      // placement of the same work when computing float backwards.
      const {unit} = clock.math;
      while (cursor<end) {
        const boundary = (cursor/unit+1n)*unit;
        const stop = end < boundary ? end : boundary;
        task.parts.push({key:task.key,start:cursor,end:stop,day:dateDay(clock.at(stop,true).date),period});
        left -= stop-cursor;
        cursor=stop;
      }
      if (!left) break;
    }
    if (slot.kind!=='leave' && cursor<slot.end) {
      const wait = interval(clock,cursor,slot.end,slot.key ? [slot.key] : []);
      task.ownerWait.push({...wait,kind:slot.kind ?? 'task'});
    }
    cursor=slot.end;
  }
  if (left) {
    task.parts = [];
    worker.uncertain=true;
    task.reasons.push('稼働期間不足');
    return;
  }
  bookings.push(...task.parts);
  bookings.sort((a,b)=>compare(a.start,b.start));
}

function taskResult(t,clock) {
  const segments = t.parts.map(p=>{
    if (p.point) return {start:{date:dayString(p.day)},finish:{date:dayString(p.day)},critical:p.critical ?? null};
    return {start:clock.at(p.start),finish:clock.at(p.end,p.end>p.start),critical:p.critical ?? null};
  });
  const start = segments[0]?.start ?? null;
  const finish = segments.at(-1)?.finish ?? null;
  const differenceDays = compareDate(finish?.date,t.due);
  return {key:t.key,owner:t.owner ?? null,remainingPoints:t.done ? 0 : t.remainingPoints ?? null,
    start,finish,segments,prerequisiteWait:t.prerequisiteWait,ownerWait:t.ownerWait,
    slack:t.slack,releaseSlack:t.releaseSlack,periodLimited:t.slack<t.releaseSlack,
    critical:t.releaseSlack==null ? null : t.releaseSlack===0,via:t.via ?? [],
    reasons:reasonsFor(t),differenceDays,tentative:t.due?.certainty==='tentative'};
}

function compareDate(date,note) {
  return ['confirmed','tentative'].includes(note?.certainty) && dateDay(note.date)!==null
    ? dateDiff(date,note.date) : null;
}

// Each occupied interval belongs to exactly one waiting row. Attribute the
// handoff to the worker who performed it and to the task it was created for.
function waitTotals(tasks,math) {
  const owner = new Map(), target = new Map(), incomplete = new Set();
  let total=0n, handoff=0n, complete=true, handoffsComplete=true;
  for (const task of tasks) {
    if (task.done) continue;
    if (!task.parts.length) {
      complete=false;
      incomplete.add(task.owner);
      if (task.handoff) handoffsComplete=false;
      continue;
    }
    const count=task.ownerWait.reduce((sum,w)=>sum+math.exact(w.days),0n);
    total+=count;
    owner.set(task.owner,(owner.get(task.owner) ?? 0n)+count);
    if (task.handoff) handoff+=count;
    const key=task.handoff ?? task.key;
    target.set(key,(target.get(key) ?? 0n)+count);
  }
  return {wait:complete ? math.number(total) : null,
    handoffWait:handoffsComplete ? math.number(handoff) : null,
    forOwner:id=>incomplete.has(id) ? null : math.number(owner.get(id) ?? 0n),
    forTask:key=>math.number(target.get(key) ?? 0n)};
}

function unavailable(reason,published=false) {
  return {tasks:[],loads:[],handoffs:[],published,wait:null,handoffWait:null,calculated:null,differenceDays:null,reasons:[reason]};
}

function schedule(input,raw) {
  const graph = prepare(raw);
  if (!graph) return unavailable('作業キー不明または重複');
  const {tasks,byKey} = graph;
  const release = byKey.get(input.releaseKey);
  const clock = makeClock(input,tasks);
  if (!clock) return unavailable('基準日不明',release?.done===true);
  const workers = peopleFor(input.people ?? [],tasks,clock);
  const ordered = orderedTasks(tasks,workers);
  for (const t of ordered) place(t,workers,clock);
  traceCritical(tasks,workers,release,clock);
  const calculated = dayStringOrNull(release?.parts.at(-1)?.day);
  const reasons = !release ? ['公開作業未指定または対象外'] : release.done ? ['公開済み'] : reasonsFor(release);
  const differenceDays = compareDate(calculated,input.planned);
  if (calculated && differenceDays===null) reasons.push('公開予定不明');
  const totals = waitTotals(tasks,clock.math);
  const loads = Array.from(workers.values(),w=>({
    id:w.id,wait:totals.forOwner(w.id),remainingPoints:w.issues.has('残量不明') ? null : clock.math.number(w.total),
    available:w.available===null ? null : clock.math.number(w.available),reasons:[...w.issues],
  })).sort((a,b)=>compare(a.id,b.id));
  return {published:release?.done===true,wait:totals.wait,handoffWait:totals.handoffWait,
    tasks:tasks.filter(t=>!t.handoff).map(t=>({...taskResult(t,clock),wait:t.parts.length ? totals.forTask(t.key) : null})),
    handoffs:tasks.filter(t=>t.handoff).map(t=>({...taskResult(t,clock),target:t.handoff})),
    loads,calculated,differenceDays,tentative:input.planned?.certainty==='tentative',reasons};
}

function dayStringOrNull(day) {
  return day==null ? null : dayString(day);
}

function affected(before,after) {
  const byKey = new Map(before.tasks.map(t=>[t.key,t]));
  const shape = t=>JSON.stringify([t.owner,t.start,t.finish,t.segments.map(s=>[s.start,s.finish]),
    t.ownerWait,t.prerequisiteWait,t.reasons]);
  return after.tasks.filter(t=>shape(t)!==shape(byKey.get(t.key))).map(t=>t.key);
}

// No ambient clock or storage. The caller supplies a complete, unfiltered plan.
export function simulateGantt(input) {
  const tasks = input.tasks;
  const before = schedule(input,tasks);
  const unchanged = {before,after:null,shiftDays:null,affectedKeys:[],reasons:[],shortfalls:[]};
  if (!input.change) return unchanged;
  if (!before.tasks.length) return {...unchanged,reasons:before.reasons};
  const plan = changePlan(tasks,input.change);
  if (plan.reasons) return {...unchanged,reasons:plan.reasons};
  const after = schedule(input,plan.tasks);
  const moved = after.tasks.find(t=>t.key===input.change.key);
  const issues = unique([...after.handoffs.flatMap(t=>t.reasons),...(moved?.reasons ?? after.reasons)]);
  if (issues.length) {
    const shortfalls = after.loads.filter(w=>w.available<0).map(w=>({id:w.id,points:-w.available}));
    return {...unchanged,reasons:issues,shortfalls};
  }
  return {before,after,shiftDays:dateDiff(after.calculated,before.calculated),
    affectedKeys:affected(before,after),reasons:[],shortfalls:[]};
}
