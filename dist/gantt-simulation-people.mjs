// Capacity is a budget for one period. Reservations locate unavailable time;
// they must not be deducted from the budget a second time.
import { dateDay, nextWeekday, startCoordinate, endCoordinate } from './milestone-schedule-math.mjs';

export const known = n => Number.isFinite(n) && n >= 0;
export const named = value => typeof value === 'string' && value.trim() !== '';
export const compare = (a,b) => a < b ? -1 : a > b ? 1 : 0;
export const planOrder = (a,b) => compare(a.order,b.order) || compare(a.key,b.key);

function endpoint(value, end, clock) {
  const day = dateDay(value?.date ?? value);
  if (day === null || nextWeekday(day) !== day) return null;
  const part = typeof value === 'string' ? Number(end) : value.fraction;
  return known(part) && part <= 1 ? clock.start(day) + clock.math.exact(part) : null;
}

function reservations(person, clock, from, through) {
  const {math} = clock;
  if (!Array.isArray(person.blocked)) return null;
  const slots = [];
  for (const range of person.blocked) {
    const start = endpoint(range?.start,false,clock);
    const end = endpoint(range?.finish,true,clock);
    if (start === null || end === null || start < from || end > through || start >= end ||
        !['leave','assigned'].includes(range.kind)) return null;
    slots.push({start,end,kind:range.kind});
  }
  slots.sort((a,b)=>compare(a.start,b.start));
  let assigned = 0n, leave = 0n;
  for (const [i,s] of slots.entries()) {
    if (i && slots[i-1].end > s.start) return null;
    if (s.kind === 'leave') leave += s.end-s.start;
    else assigned += s.end-s.start;
  }
  if (assigned !== math.exact(person.assigned) || math.exact(person.capacity) > through-from-leave) return null;
  return slots;
}

function calendar(person, clock) {
  const from = dateDay(person.from), through = dateDay(person.through);
  if (from === null || through === null || from > through) return null;
  const start = BigInt(startCoordinate(clock.origin,from))*clock.math.unit;
  const end = BigInt(endCoordinate(clock.origin,through))*clock.math.unit;
  const slots = reservations(person,clock,start,end);
  return slots && {start,end,slots};
}

function canWork(roles, role) {
  if (roles.includes(role)) return true;
  const category = ['統合テスト','システムテスト','再テスト','実施'].includes(role) ? 'テスト'
    : ['修正','提供','修正版の提供'].includes(role) ? '開発' : role;
  return roles.includes(category) ||
    (roles.includes('兼任') && ['開発','テスト'].includes(category));
}

export function peopleFor(people,tasks,clock) {
  const {math} = clock;
  const workers = new Map();
  for (const person of people) {
    if (!named(person?.id)) continue;
    const {id,roles,capacity,assigned} = person;
    if (workers.has(id)) { workers.get(id).issues.add('担当の重複'); continue; }
    const issues = new Set();
    if (!Array.isArray(roles) || !roles.length || !roles.every(named)) issues.add('役割不明');
    const budget = known(capacity) && known(assigned) ? math.exact(capacity)-math.exact(assigned) : null;
    if (budget === null) issues.add('余力不明');
    const period = budget === null ? null : calendar(person,clock);
    workers.set(id,{id,issues,roles,budget,period,total:0n,bookings:period?.slots.slice() ?? []});
  }
  for (const task of tasks) {
    if (task.done || task.remainingPoints === 0) continue;
    const worker = workers.get(task.owner);
    if (!worker) { task.reasons.push(named(task.owner) ? '担当情報不足' : '担当未定'); continue; }
    if (!known(task.remainingPoints)) worker.issues.add('残量不明');
    else worker.total += math.exact(task.remainingPoints);
    if (task.handoff) continue;
    if (!named(task.role)) worker.issues.add('必要な役割が不明');
    else if (Array.isArray(worker.roles) && !canWork(worker.roles,task.role)) worker.issues.add('役割外');
  }
  for (const worker of workers.values()) {
    const {issues,period,budget,total} = worker;
    worker.available = issues.size ? null : budget-total;
    if (!period) issues.add('稼働区間不明');
    if (worker.available !== null && worker.available < 0n) issues.add('余力不足');
  }
  return workers;
}

// Handoffs on either side may refer to the same event. Keep one charge per person.
export function changePlan(tasks, change) {
  const task = tasks.find(t=>t.key===change.key);
  if (!task) return {reasons:['対象作業なし']};
  if (!named(change.owner)) return {reasons:['変更先未定']};
  if (!Array.isArray(task.predecessorKeys)) return {reasons:['前提未取得']};
  if (task.done===true || !known(task.remainingPoints) || !task.remainingPoints) return {reasons:['変更する残作業なし']};
  if (task.owner === change.owner) return {tasks};
  if (!Array.isArray(change.handoffs)) return {reasons:['引継ぎ不明']};
  const additions = [], seen = new Map();
  for (const h of change.handoffs) {
    if (!named(h?.id) || !named(h.owner) || ![task.owner,change.owner].includes(h.owner) || !known(h.points) || typeof h.included !== 'boolean')
      return {reasons:['引継ぎ不明']};
    const id = JSON.stringify([h.owner,h.id]);
    if (seen.has(id)) {
      const old = seen.get(id);
      if (old.points !== h.points || old.included !== h.included) return {reasons:['引継ぎの重複が不整合']};
      continue;
    }
    seen.set(id,h);
    if (h.included || !h.points) continue;
    additions.push({...task,key:'handoff:'+id,kind:'work',owner:h.owner,remainingPoints:h.points,
      handoff:task.key,due:null});
  }
  const replacement = {...task,owner:change.owner,
    predecessorKeys:[...task.predecessorKeys,...additions.map(h=>h.key)]};
  return {tasks:tasks.map(t=>t===task ? replacement : t).concat(additions)};
}
