import { releaseDependencies } from './gantt-dependencies.mjs';

function exportData(input, result, milestone, options) {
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

  const { baseDate, fetchedAt } = input;
  const issues = input.issues.filter(issue => keys.has(issue.key)).map(issue => ({
    ...issue,
    projects: [],
    children: { ...issue.children, keys: issue.children.keys.filter(key => keys.has(key)) },
  }));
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
      groups, scale, allAcceptancePending,
      releaseSummary: summary,
      fold: { collapsed: fold.collapsed, parents: [...fold.parents] },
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

function buildGanttHtml(data, css, runtime) {
  const json = JSON.stringify(data).replaceAll('<', '\\u003c');
  const title = data.milestone.title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${title} | ガントチャート</title>
<style>${css}
:root{color-scheme:dark;font-family:'Yu Gothic UI',Meiryo,sans-serif;background:#171a20;color:#eef2f8}
body{margin:0;line-height:1.6}
main{max-width:1100px;margin:auto;padding:clamp(12px,4vw,28px)}
h1{margin:0;font-size:1.35rem;overflow-wrap:anywhere}
.export-meta{margin:4px 0 12px;color:#bbc7d8;font-size:.85rem}
.export-filters{display:flex;gap:8px 12px;flex-wrap:wrap;align-items:end}
.export-filters label{display:grid;gap:3px;max-width:100%;font-size:.9rem}
.export-filters input,.export-filters select{box-sizing:border-box;max-width:100%;min-height:38px;border:1px solid #829abb;border-radius:5px;padding:4px 8px;color:#eef2f8;background:#1d2533;font:inherit}
.export-filters :focus-visible{outline:3px solid #8dccff;outline-offset:2px}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
</style>
</head>
<body>
<main>
<h1>${title}</h1>
<p class="export-meta" id="export-date"></p>
<div class="export-filters">
<label>作業名<input id="task-search" type="search"></label>
<label>担当<select id="owner-filter"><option value="">すべて</option></select></label>
</div>
<p id="empty-filter" role="status" hidden>該当する作業はありません</p>
<section class="gantt" id="export-chart" aria-label="ガントチャート"></section>
</main>
<script id="gantt-data" type="application/json">${json}</script>
<script>${runtime.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>
`;
}

export function addGanttExport(card, input, result, milestone, options) {
  card.insertAdjacentHTML('afterbegin', '<div class="gantt-export"><button type="button">HTMLを保存</button><details hidden><summary>HTMLをコピー</summary><textarea readonly aria-label="書き出したHTML"></textarea></details><p role="status" hidden></p></div>');
  const controls = card.firstElementChild;
  const button = controls.querySelector('button');
  const copy = controls.querySelector('details');
  const status = controls.querySelector('[role="status"]');
  button.onclick = async () => {
    button.disabled = true;
    copy.hidden = true;
    copy.open = false;
    status.hidden = true;
    try {
      const data = exportData(input, result, milestone, options);
      const assets = await Promise.all(['gantt.css', 'gantt-export-view.bundle.mjs'].map(async name => {
        const response = await fetch(new URL(name, import.meta.url));
        if (!response.ok) throw new Error('Missing export asset: ' + name);
        return response.text();
      }));
      const html = buildGanttHtml(data, ...assets);
      copy.querySelector('textarea').value = html;
      copy.hidden = false;
      const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
      try {
        const download = document.createElement('a');
        download.href = url;
        const name = data.milestone.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 80);
        download.download = 'ガント-' + name + '.html';
        download.click();
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch {
      status.textContent = 'HTMLを保存できませんでした。もう一度お試しください。';
      status.hidden = false;
    } finally {
      button.disabled = false;
    }
  };
}
