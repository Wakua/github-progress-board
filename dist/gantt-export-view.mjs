import { mountFilteredGantt } from './gantt-filter-view.mjs';

const { input, result, milestone, options } = JSON.parse(document.getElementById('gantt-data').textContent);
const { plan } = options;
const chart = document.getElementById('export-chart');
const search = document.getElementById('task-search');
search.closest('.export-filters').hidden = options.groups.length === 0;
const exportDate = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'short' }).format(new Date(input.fetchedAt));
document.getElementById('export-date').textContent = '取得 ' + exportDate + ' JST · 基準日 ' + input.baseDate;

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
  host: document.querySelector('.gantt-filters'), selection: {}, search,
});
