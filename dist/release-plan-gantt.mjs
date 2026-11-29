import { groupGanttTasks } from './gantt-groups.mjs';

// Combine the visible rows. Each release and its prerequisites have already
// been calculated by the same engine used for the single-release chart.
export function releasePlanGantt(snapshot, model, selectedReleases) {
  const { input, result } = model;
  const selected = input.milestones.filter(item => selectedReleases.has(item.key));
  const selectedResults = result.milestones.filter(item => selectedReleases.has(item.key));
  const targetTaskKeys = [...new Set(selected.flatMap(item => item.tasks.keys))];
  const targets = new Set(targetTaskKeys);
  // Relationship details can open a task even when its release is hidden.
  const closed = new Set(input.milestones.filter(item => item.state === 'closed').flatMap(item => item.tasks.keys));
  const required = new Set(selectedResults.flatMap(item => item.taskKeys));
  const closedWithoutSchedule = new Set([...closed].filter(key => !required.has(key)));
  const releaseTaskTiming = selectedResults.flatMap(release => {
    const ownTasks = new Set(release.targetTaskKeys);
    return release.tasks.filter(task => ownTasks.has(task.key));
  });
  const taskByKey = new Map(result.tasks.map(task => [task.key, task]));
  const tasks = input.issues.filter(issue => targets.has(issue.key))
    .map(issue => closedWithoutSchedule.has(issue.key) || !taskByKey.has(issue.key)
      ? { key: issue.key, completion: issue.completion, closedRelease: closedWithoutSchedule.has(issue.key) }
      : taskByKey.get(issue.key));
  const groups = groupGanttTasks(tasks, input.issues);

  const releases = new Map(selected.flatMap(release => {
    const title = release.title+(release.state === 'closed' ? '（終了）' : '');
    return release.tasks.keys.map(key => [key,title]);
  }));
  const rowReleases = new Map(), taskRows = new Map(), relations = new Map(), byRow = new Map();
  function indexRows(entry, row) {
    if (entry.task) {
      taskRows.set(entry.key, row);
      const title = releases.get(entry.key);
      if (title) rowReleases.get(row).add(title);
    } else {
      entry.children.forEach(child => indexRows(child, row));
    }
  }
  for (const entry of groups) {
    rowReleases.set(entry.key, new Set());
    indexRows(entry, entry.key);
  }

  const byNumber = new Map(snapshot.items.filter(item => item.kind === 'issue').map(item => [item.number, item]));
  let unobserved = 0;
  for (const issue of snapshot.planning.issues) {
    const receiver = byNumber.get(issue.number).url.toLowerCase();
    const row = taskRows.get(receiver);
    if (!row) continue;
    if (!Object.hasOwn(issue, 'planRelations')) { unobserved++; continue; }
    for (const record of issue.planRelations) {
      const from = byNumber.get(record.sourceNumber);
      const id = 'plan-relation:' + JSON.stringify([issue.number, record.kind, record.sourceNumber, record.name]);
      relations.set(id, { ...record, id, from, receiver, evidenceUrl: byNumber.get(issue.number).url });
      if (!byRow.has(row)) byRow.set(row, []);
      byRow.get(row).push(id);
    }
  }
  return {
    groups, rowReleases, relations, byRow, unobserved, closedWithoutSchedule,
    milestone: {
      key: 'plan', title: '計画全体', state: 'overview', targetTaskKeys, dueDate: null,
      taskKeys: [...required],
      diagnosticIds: [...new Set(selectedResults.flatMap(item => item.diagnosticIds))],
      criticalTaskKeys: [], criticalEdgeIds: [], tasks: releaseTaskTiming,
    },
  };
}
