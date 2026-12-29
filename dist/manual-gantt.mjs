import { availability, assignmentWarnings, activityNames, intakeNames } from './manual-availability.mjs';
import { orderedTasks, statusLabel, taskOwner, taskTiming } from './engine.mjs';

export const manualKey = 'manual';
const read = value => ({value, problem:null});
const links = keys => ({keys, complete:true});
const keyOf = id => 'local:' + id;

// 表示に必要な項目だけを渡す。任意のIssue番号は、行の識別にも関連付けにも使わない。
export function manualGanttModel(data, baseDate) {
  const children = new Map();
  const issues = [];
  const tasks = [];
  const ordered = orderedTasks(data);
  for (const row of [...data.parentIssues, ...ordered]) {
    const parent = row.parentId ?? row.goalId;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(keyOf(row.id));
  }
  for (const row of [...data.goals, ...data.parentIssues, ...ordered]) {
    const key = keyOf(row.id);
    const parent = row.parentId ?? row.goalId;
    const completion = read(row.status === 'done' ? 'done' : 'not-done');
    issues.push({
      key, title:row.title, coOwners:row.coOwners ?? [], parent:read(parent ? keyOf(parent) : null),
      children:links(children.get(row.id) ?? []), blockedBy:links((row.deps ?? []).map(keyOf)),
      completion, projects:[],
      planning:{owner:read(taskOwner(row)), estimatePoints:read(row.estimatePoints ?? null),
        phase:read(null), workProgressPercent:read(null)},
    });
  }
  // 極端な日付でも日単位の目盛りが画面を固めないよう、期間は詳細に残す。
  const inRange = date => Math.abs(Date.parse(date)-Date.parse(baseDate)) <= 3660 * 86400000;
  // 棒は割当期間を示す。見積から作業日数や公開見込みを推測しない。
  for (const row of ordered) {
    const {iteration, startDate, endDate} = taskTiming(data, row, baseDate);
    const scheduled = startDate && endDate && inRange(startDate) && inRange(endDate);
    const gap = !iteration ? '未割当' : !startDate ? '期間未設定' : '表示範囲外';
    tasks.push({
      key:keyOf(row.id), completion:read(row.status === 'done' ? 'done' : 'not-done'),
      manualStatus:statusLabel(row.status), iterationTitle:iteration?.title ?? '未割当',
      period:startDate ? startDate+' ～ '+endDate : gap,
      earliestStart:scheduled ? {date:startDate, fraction:0, boundary:'start'} : null,
      earliestFinish:scheduled ? {date:endDate, fraction:1, boundary:'end'} : null,
      durationDisplay:scheduled ? iteration.durationDays+'日間' : gap, diagnosticIds:[],
    });
  }
  const checkpoints = (data.milestones ?? []).map(({id,goalId,title,date})=>({
    id, goalKey:keyOf(goalId), title, date,
    inRange:inRange(date),
  })).sort((a,b)=>a.date.localeCompare(b.date));
  const staff = availability(data,baseDate).map(({owner,state,taskIds,recordedAt,intake})=>({
    intake:{...intake,label:intakeNames[intake.state]},
    owner, state, label:activityNames[state], keys:taskIds.map(keyOf), recordedAt,
  }));
  const warnings = assignmentWarnings(data);
  const undated = new Set(warnings.filter(w=>w.reason==='undated').map(w=>w.taskIds[0]));
  const overlapUnchecked = [...undated].map(id=>({key:keyOf(id),reasons:['schedule-unknown']}));
  const overlaps = warnings.filter(w=>w.reason==='overlap').map(w=>({
    owner:w.owner, taskKeys:w.taskIds.map(keyOf), start:{date:w.start,boundary:'start',fraction:0},
    finish:{date:w.end,boundary:'end',fraction:1},
  }));
  const taskKeys = tasks.map(t=>t.key);
  const milestone = {key:manualKey, title:'手動計画', manual:true, checkpoints, staff, taskKeys,
    targetTaskKeys:taskKeys, diagnosticIds:[], criticalTaskKeys:[]};
  return {
    milestone,
    input:{baseDate, issues, milestones:[{key:manualKey, title:milestone.title, tasks:links(taskKeys)}]},
    result:{tasks, calculationStartDate:baseDate, edges:[], relations:[], diagnostics:[],
      cycles:[], overlaps, overlapUnchecked},
  };
}
