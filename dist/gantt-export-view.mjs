import { mountFilteredGantt } from './gantt-filter-view.mjs';

import { buildGanttHtml } from './gantt-file.mjs';

// Only emit the original data and the same two bundled assets, never live UI or extensions.
const runtime = document.currentScript.textContent;
const css = document.getElementById('gantt-css').textContent;
const data = JSON.parse(document.getElementById('gantt-data').textContent);
const initialHtml = buildGanttHtml(data, css, runtime);
const { input, result, milestone, options } = data;
const { plan } = options;
const chart = document.getElementById('export-chart');

if (!plan && options.groups.length) {
  const save = document.createElement('div');
  save.className = 'gantt-export';
  save.innerHTML = '<button type="button" aria-label="HTMLを保存">HTML保存</button>';
  save.firstChild.onclick = () => {
    const link = document.createElement('a');
    link.download = 'ガント-' + milestone.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0,80) + '.html';
    link.href = URL.createObjectURL(new Blob([initialHtml],{type:'text/html;charset=utf-8'}));
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  };
  chart.parentElement.prepend(save);
}

const exportDate = milestone.manual ? null : new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'short' }).format(new Date(input.fetchedAt));
document.getElementById('export-date').textContent = milestone.manual ? '手動計画 · 基準日 ' + input.baseDate + (milestone.staff?.length ? ' · 稼働・依頼可否は保存時点' : '') : '取得 ' + exportDate + ' JST · 基準日 ' + input.baseDate;

const view = {
  ...options,
  fold: { ...options.fold, parents: new Set(options.fold.parents) },
  tasksByKey: new Map(options.taskCounts),
  plan: plan && {
    ...plan,
    relations: new Map(plan.relations), byRow: new Map(plan.byRow),
    rowReleases: new Map(plan.rowReleases.map(([key, names]) => [key, new Set(names)])),
    closedWithoutSchedule: new Set(plan.closedWithoutSchedule),
  },
};

mountFilteredGantt(chart, input, result, milestone, view, {
  host: document.querySelector('.gantt-filters'), selection: {},
});
