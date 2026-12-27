import { releaseDependencies } from './gantt-dependencies.mjs';

export function exportData(input, result, milestone, options) {
  const { groups, plan, fold, tasksByKey, releaseSummary, allAcceptancePending, scale } = options;
  const required = new Set(milestone.taskKeys);
  const overlaps = result.overlaps.filter(overlap => overlap.taskKeys.some(key => required.has(key)));
  const keys = new Set([...required, ...milestone.targetTaskKeys, ...overlaps.flatMap(overlap => overlap.taskKeys)]);
  const rows = new Set();
  function addRows(entries) {
    for (const entry of entries) {
      rows.add(entry.key);
      if (entry.children) addRows(entry.children);
    }
  }
  addRows(groups);
  for (const key of rows) keys.add(key);

  const dependencies = releaseDependencies(input, result, milestone, groups);
  // Details can follow dependencies to work outside the selected release.
  const related = new Map();
  function connect(key, neighbors) {
    if (!related.has(key)) related.set(key, []);
    related.get(key).push(...neighbors);
  }
  for (const { from, to, registered } of dependencies.allEdges) {
    const endpoints = [from, to, ...registered.flatMap(edge => [edge.prerequisiteKey, edge.successorKey])];
    for (const key of new Set(endpoints)) connect(key, endpoints);
  }
  for (const issue of input.issues) {
    if (issue.children.keys.length) connect(issue.key, issue.children.keys.filter(key => !rows.has(issue.key) || rows.has(key)));
  }
  const relations = plan ? [...plan.relations].map(([id, relation]) => {
    const from = relation.from;
    if (from) keys.add(from.url.toLowerCase());
    return [id, { ...relation, from: from && { url: from.url, number: from.number, title: from.title } }];
  }) : [];
  for (const key of keys) for (const neighbor of related.get(key) ?? []) keys.add(neighbor);

  // A diagnosis can open the affected issue without exposing its dependency graph.
  const diagnosisOnly = new Set();
  if (!groups.length) {
    const diagnostics = new Set(milestone.diagnosticIds);
    for (const item of result.diagnostics) {
      if (diagnostics.has(item.id) && !keys.has(item.key)) diagnosisOnly.add(item.key);
    }
    for (const key of diagnosisOnly) keys.add(key);
  }

  const { baseDate, fetchedAt } = input;
  const issues = input.issues.filter(issue => keys.has(issue.key)).map(issue => {
    const saved = {
      ...issue,
      projects: [],
      children: { ...issue.children, keys: issue.children.keys.filter(key => keys.has(key)) },
    };
    if (diagnosisOnly.has(issue.key)) {
      const { parent, blockedBy } = issue;
      if (parent.value && !keys.has(parent.value)) saved.parent = { value: null, problem: 'not-fetched' };
      const prerequisites = blockedBy.keys.filter(key => keys.has(key));
      saved.blockedBy = {
        ...blockedBy, keys: prerequisites,
        complete: blockedBy.complete && prerequisites.length === blockedBy.keys.length,
      };
    }
    return saved;
  });
  const milestones = input.milestones.map(({ key, title, tasks }) => ({
    key, title, tasks: { keys: tasks.keys.filter(key => keys.has(key)) },
  })).filter(release => release.key === milestone.key || release.tasks.keys.length);
  const tasks = result.tasks.filter(task => keys.has(task.key));
  const diagnosticIds = new Set([...milestone.diagnosticIds, ...tasks.flatMap(task => task.diagnosticIds)]);
  const summary = releaseSummary && {
    iterations: releaseSummary.iterations,
    remainingPoints: releaseSummary.remainingPoints,
    overflow: releaseSummary.overflow.map(({ task, labels }) => ({ task: { item: { url: task.item.url } }, labels })),
  };
  return {
    input: { baseDate, fetchedAt, issues, milestones },
    result: {
      calculationStartDate: result.calculationStartDate,
      tasks,
      edges: result.edges.filter(edge => keys.has(edge.from) && keys.has(edge.to)),
      relations: result.relations.filter(relation => keys.has(relation.prerequisiteKey) && keys.has(relation.successorKey)),
      diagnostics: result.diagnostics.filter(diagnostic => diagnosticIds.has(diagnostic.id)),
      cycles: result.cycles.filter(cycle => diagnosticIds.has(cycle.diagnosticId)),
      overlaps,
      overlapUnchecked: result.overlapUnchecked.filter(item => keys.has(item.key)),
    },
    milestone: { ...milestone, title: milestone.title ?? milestones.find(release => release.key === milestone.key).title },
    options: {
      arrowId: 'export-gantt-arrow',
      groups, scale, allAcceptancePending, publication: options.publication,
      scenario: options.scenario?.settings?.enabled ? options.scenario : undefined,
      dates: options.dates && { ...options.dates, rows:options.dates.rows.filter(row=>rows.has(row.key)),
        shipKey:rows.has(options.dates.shipKey) ? options.dates.shipKey : undefined },
      releaseSummary: summary,
      fold: { collapsed: fold.collapsed, parents: [...fold.parents].filter(key => rows.has(key)) },
      taskCounts: [...tasksByKey].filter(([key]) => rows.has(key)).map(([key, task]) => {
        const { state, notPlanned, acceptancePending } = task.item;
        return [key, { item: { state, notPlanned, acceptancePending }, projects: task.projects.map(({ status }) => ({ status })) }];
      }),
      plan: plan && {
        relations, unobserved: plan.unobserved, byRow: [...plan.byRow],
        rowReleases: [...plan.rowReleases].map(([key, names]) => [key, [...names]]),
        closedWithoutSchedule: [...plan.closedWithoutSchedule].filter(key => keys.has(key)),
      },
    },
  };
}
