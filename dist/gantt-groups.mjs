import { calendarPosition } from './gantt-axis.mjs';

// Keep the calculated task set. Ancestors are headings, never extra schedule rows.
export function groupGanttTasks(tasks, issues) {
  const parents = new Map(issues.filter(issue => issue.parent.problem === null).map(issue => [issue.key, issue.parent.value]));
  // If the child's parent was not fetched, a known child link still identifies it.
  const fromChildren = new Map();
  for (const issue of issues) {
    for (const child of issue.children.keys) {
      if (parents.has(child)) continue;
      const previous = fromChildren.get(child);
      fromChildren.set(child, previous === undefined || previous === issue.key ? issue.key : null);
    }
  }
  for (const [child,parent] of fromChildren) parents.set(child,parent);
  const groups = new Map();
  const roots = [];
  for (const task of tasks) {
    const chain = [];
    let parent = parents.get(task.key);
    const visited = new Set([task.key]);
    while (parent && !groups.has(parent)) {
      if (visited.has(parent)) { chain.length = 0; parent = null; break; }
      visited.add(parent);
      chain.push(parent);
      parent = parents.get(parent);
    }
    let entries = groups.get(parent) ?? roots;
    for (const key of chain.reverse()) {
      const children = [];
      entries.push({ key, children });
      groups.set(key, children);
      entries = children;
    }
    entries.push({ key: task.key, task });
  }
  return roots;
}

export function releaseGoalGroups(milestone, tasks, issues) {
  const targets = new Set(milestone.targetTaskKeys);
  const required = new Set(milestone.taskKeys);
  const groups = groupGanttTasks(tasks.filter(task => targets.has(task.key)), issues);
  const roots = new Set(issues.filter(issue => !issue.external && issue.parent.problem === null && issue.parent.value === null).map(issue => issue.key));
  let goals = groups.filter(group => group.children && roots.has(group.key));
  if (milestone.manual && milestone.checkpoints?.length) {
    const byKey = new Map(goals.map(goal => [goal.key, goal]));
    for (const {goalKey} of milestone.checkpoints) {
      if (!byKey.has(goalKey)) byKey.set(goalKey, {key:goalKey, children:[]});
    }
    goals = [...roots].filter(key => byKey.has(key)).map(key => byKey.get(key));
  }
  const others = [];
  const ungrouped = groups.filter(group => group.task || !roots.has(group.key));
  if (ungrouped.length) others.push({key:'ungrouped', title:'目標のない・特定できない作業', children:ungrouped});
  const prerequisites = tasks.filter(task => required.has(task.key) && !targets.has(task.key));
  if (prerequisites.length) others.push({key:'prerequisites', title:'リリース外の前提', children:prerequisites.map(task => ({key:task.key, task}))});
  if (others.length) goals.push({key:'other-work', title:'その他の作業', children:others});
  return goals;
}

// Only leaf tasks in this release count toward the parent.
function leafTasks(entry) {
  return entry.task ? [entry.task] : entry.children.flatMap(leafTasks);
}

export function goalSchedule(group, { includeCompleted = false } = {}) {
  let earliestStart = null, earliestFinish = null, scheduled = 0;
  const leaves = leafTasks(group);
  const remaining = leaves.filter(task => task.completion.value !== 'done');
  let firstUnscheduled = null;
  for (const task of includeCompleted ? leaves : remaining) {
    if (!task.earliestStart || !task.earliestFinish) {
      if (!firstUnscheduled || (firstUnscheduled.closedRelease && !task.closedRelease)) firstUnscheduled = task;
      continue;
    }
    scheduled++;
    if (!earliestStart || calendarPosition(task.earliestStart) < calendarPosition(earliestStart)) earliestStart = task.earliestStart;
    if (!earliestFinish || calendarPosition(task.earliestFinish) > calendarPosition(earliestFinish)) earliestFinish = task.earliestFinish;
  }
  return {earliestStart, earliestFinish, scheduled, total:leaves.length, remaining:remaining.length, firstUnscheduled:firstUnscheduled?.key ?? null};
}
