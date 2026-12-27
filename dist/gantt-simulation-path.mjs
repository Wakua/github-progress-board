import { compare } from './gantt-simulation-people.mjs';

// A point has a calendar date. Work uses exact weekday coordinates. The two
// coincide neither at a weekend nor at the boundary between working days.
function capFor(previous, next, limit, clock) {
  if (next.point) {
    const day = limit - next.lag;
    return previous.point ? day : clock.end(day);
  }
  const start = limit - (next.end-next.start);
  return previous.point ? clock.startDay(start)-1 : start;
}

// Back a whole segment out of a fixed reservation. An earlier position is
// always possible at its original slot, so no search past the horizon is needed.
function freeEnd(part, limit, capPeriod) {
  if (!part.period) return limit;
  let end = capPeriod && part.period.end < limit ? part.period.end : limit;
  for (let i=part.period.slots.length-1;i>=0;i--) {
    const block = part.period.slots[i];
    if (block.start < end && block.end > end-(part.end-part.start)) end = block.start;
  }
  return end;
}

function connect(next, prev, reason) {
  if (!next || !prev || next.edges.some(edge=>edge.prev===prev)) return;
  next.edges.push({prev,reason});
  prev.successors++;
}

export function traceCritical(tasks, workers, release, clock) {
  const parts = tasks.flatMap(t=>t.parts);
  for (const part of parts) Object.assign(part,{edges:[],successors:0});
  for (const task of tasks) {
    for (const p of task.parents) connect(task.parts[0],p.parts.at(-1),'predecessor');
    for (let i=1;i<task.parts.length;i++) connect(task.parts[i],task.parts[i-1],'self');
  }
  for (const {bookings} of workers.values()) {
    const ordered = bookings.filter(b=>b.key).sort((a,b)=>compare(a.start,b.start));
    for (let i=1;i<ordered.length;i++) connect(ordered[i],ordered[i-1],'owner');
  }
  const last = release?.parts.at(-1);
  if (!last) return;
  last.limit = last.point ? last.day : last.end;
  last.releaseLimit = last.limit;
  // Work backwards through the actual schedule, not the visible row order.
  // A predecessor shared by two paths must see both limits before propagating.
  const ready = parts.filter(p=>p.successors===0);
  while (ready.length) {
    const part = ready.pop();
    for (const edge of part.edges) {
      const {prev} = edge;
      if (part.limit !== undefined) {
        // Compare the same bookings with and without the end of the staffing
        // period. Carry both bounds back, including through predecessors.
        const cap = capFor(prev,part,part.limit,clock);
        const limit = prev.point ? cap : freeEnd(prev,cap,true);
        if (prev.limit === undefined || limit < prev.limit) prev.limit = limit;
        edge.cap = capFor(prev,part,part.releaseLimit,clock);
        const releaseLimit = prev.point ? edge.cap : freeEnd(prev,edge.cap,false);
        if (prev.releaseLimit === undefined || releaseLimit < prev.releaseLimit)
          prev.releaseLimit = releaseLimit;
      }
      if (!--prev.successors) ready.push(prev);
    }
  }
  for (const task of tasks) {
    const via = new Map();
    for (const p of task.parts) {
      if (p.limit === undefined) continue;
      const slack = p.point ? p.limit-p.day : clock.math.number(p.limit-p.end);
      task.slack = Math.min(task.slack ?? Infinity,slack);
      const releaseSlack = p.point ? p.releaseLimit-p.day : clock.math.number(p.releaseLimit-p.end);
      task.releaseSlack = Math.min(task.releaseSlack ?? Infinity,releaseSlack);
      p.critical = releaseSlack === 0;
      if (!p.critical) continue;
      for (const {prev,reason,cap} of p.edges) {
        const end = prev.point ? prev.day : prev.end;
        if (prev.key===task.key || end!==cap || prev.releaseLimit!==end) continue;
        if (!via.has(prev.key) || reason==='predecessor') via.set(prev.key,reason);
      }
    }
    task.via = Array.from(via,([key,reason])=>({key,reason}));
  }
}
