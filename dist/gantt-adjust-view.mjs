import { indexByKey, makePlan, runAdjustment } from './gantt-adjustment.mjs';
import { compareDates } from './gantt-date-model.mjs';

const certainty = {confirmed:'確定',tentative:'仮置き',unknown:'不明'};
const coordinate = p=>p && (p.fraction==null ? {...p,fraction:0,boundary:'start'} : p);

export function adjustmentState(scenario) {
  const {seed,settings,history}=scenario;
  if (!settings?.enabled) return null;
  const original=makePlan(seed,settings);
  if(!original)return null;
  const changes=indexByKey(history.at(-1) ?? []);
  const current=runAdjustment(original,settings,changes);
  return {original,settings,changes,current};
}

// Project onto copies only. The regular schedule and the exported source remain the undo baseline.
export function adjustmentView(input,result,milestone,options,state) {
  if (!state) return [input,result,milestone,options];
  const {current,changes}=state;
  const {rows,schedule}=current;
  const registration=options.dates;
  const saved=indexByKey(registration.rows);
  const finishes=new Map(schedule.tasks.map(t=>[t.key,t.finish?.date]));
  const dates=compareDates(registration.rows,[],{
    release:registration.release,shipKey:registration.shipKey,missingShip:registration.missingShip,
    note(key) {
      const note=saved.get(key)?.note;
      const edit=changes.get(key);
      if (!edit || edit.due.date===(note?.date??null) && certainty[edit.due.certainty]===(note?.certainty??'不明')) return note;
      return {date:edit.due.date,certainty:certainty[edit.due.certainty],reason:'調整案で変更'};
    }
  },{finishes});
  for (const row of dates.rows) {
    row.done=saved.get(row.key).done;
    if(row.done) row.pending=false;
    row.reasons=rows.get(row.key)?.reasons;
  }
  dates.pending=dates.rows.filter(r=>r.pending).length;
  const projected=input.issues.map(issue=>{
    const change=changes.get(issue.key);
    return !change ? issue : {...issue,planning:{...issue.planning,owner:{value:change.owner,problem:null}}};
  });
  const tasks=result.tasks.map(task=>{
    const row=rows.get(task.key);
    if (!row || task.completion.value==='done') return task;
    const points=row.remainingPoints;
    return {...task,earliestStart:coordinate(row.start),earliestFinish:coordinate(row.finish),
      remainingPoints:points,durationDays:points,durationDisplay:points==null?'未算出':points+'日',
      iterationOverflow:null,simulation:row};
  });
  const lookup=indexByKey(tasks);
  const groups=list=>list.map(g=>g.task?{...g,task:lookup.get(g.key)??g.task}:{...g,children:groups(g.children)});
  const critical=schedule.tasks.filter(t=>t.critical).map(t=>t.key);
  const edges=result.edges.map(edge=>({...edge,criticalByMilestone:{...edge.criticalByMilestone,
    [milestone.key]:rows.get(edge.to)?.via.some(p=>p.key===edge.from)??false}}));
  const reverse=milestone.tasks.map(t=>{
    const row=rows.get(t.key);
    return row?{...t,critical:row.critical,slackDisplay:row.slack==null?'未算出':row.slack+'日'}:t;
  });
  return [{...input,issues:projected},{...result,tasks,edges},
    {...milestone,tasks:reverse,criticalTaskKeys:critical},
    {...options,dates,groups:groups(options.groups),publication:{...options.publication,published:schedule.published,calculated:schedule.calculated??undefined}}];
}
