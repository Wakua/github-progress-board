import { availability, assignmentWarnings, activityNames, intakeNames } from './manual-availability.mjs';
import { validWorkProgress } from './milestone-schedule.mjs';
import { manualDateConflict } from './gantt-manual-dates.mjs';
import { isTaskOverdue, orderedTasks, statusLabel, taskOwner, taskTiming } from './engine.mjs';

export const manualKey = 'manual';
const read = value => ({value, problem:null});
const links = keys => ({keys, complete:true});
const keyOf = id => 'local:' + id;

// The CLI reports each person's assignments. The chart counts each pair of tasks once.
function overlappingPairs(warnings, periods) {
  const pairs = new Map();
  for (const {reason, owner, taskIds, start, end} of warnings) {
    if (reason !== 'overlap') continue;
    const key = JSON.stringify(taskIds);
    if (!pairs.has(key)) {
      const [a,b] = taskIds.map(id=>periods.get(id));
      const handoff = a.endDate === b.startDate && a.startDate < b.startDate && a.endDate < b.endDate ||
        b.endDate === a.startDate && b.startDate < a.startDate && b.endDate < a.endDate;
      pairs.set(key, {
        kind:start !== end ? '複数日' : handoff ? '同日受渡' : '1日重複',
        owners:[], taskKeys:taskIds.map(keyOf), start:{date:start,boundary:'start',fraction:0},
        finish:{date:end,boundary:'end',fraction:1},
      });
    }
    pairs.get(key).owners.push(owner);
  }
  return [...pairs.values()];
}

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
        phase:read(null), workProgressPercent:read(validWorkProgress(read(row.workProgressPercent)) ? row.workProgressPercent : null)},
    });
  }
  // 極端な日付でも日単位の目盛りが画面を固めないよう、期間は詳細に残す。
  const inRange = date => Math.abs(Date.parse(date)-Date.parse(baseDate)) <= 3660 * 86400000;
  // 棒は割当期間を示す。見積から作業日数や公開見込みを推測しない。
  const timings = new Map(ordered.map(row=>[row.id, taskTiming(data, row, baseDate)]));
  for (const row of ordered) {
    const timing = timings.get(row.id);
    const {iteration, startDate, endDate} = timing;
    const scheduled = startDate && endDate && inRange(startDate) && inRange(endDate);
    const gap = !iteration ? '未割当' : !startDate ? '期間未設定' : '表示範囲外';
    tasks.push({
      key:keyOf(row.id), completion:read(row.status === 'done' ? 'done' : 'not-done'),
      manualState:row.status, manualStatus:statusLabel(row.status), iterationTitle:iteration?.title ?? '未割当',
      overdue:isTaskOverdue(row, timing), period:startDate ? startDate+' ～ '+endDate : gap,
      manualStart:startDate, manualEnd:endDate,
      dateConflict:row.deps?.some(id=>manualDateConflict(timings.get(id)?.endDate, startDate)) ?? false,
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
  const overlaps = overlappingPairs(warnings,timings);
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
