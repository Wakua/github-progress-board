import { mountGanttChart } from './gantt-chart.mjs';
import { ganttTemplate } from './gantt-template.mjs';

const { input, result, milestone, options } = JSON.parse(document.getElementById('gantt-data').textContent);
const chart = document.getElementById('export-chart');
const search = document.getElementById('task-search');
const owner = document.getElementById('owner-filter');
const empty = document.getElementById('empty-filter');
const source = new Map(input.issues.map(issue => [issue.key, issue]));
const { groups, fold, plan } = options;
const owners = new Set();
const groupByKey = new Map();

function index(entries) {
  for (const group of entries) {
    groupByKey.set(group.key, group);
    if (group.task) owners.add(source.get(group.key)?.planning.owner.value ?? null);
    else index(group.children);
  }
}
index(groups);

const ownerNames = [...owners].filter(name => name !== null).sort((a, b) => a.localeCompare(b, 'ja'));
if (owners.has(null)) ownerNames.push(null);
for (const [index, name] of ownerNames.entries()) owner.add(new Option(name ?? '担当不明', String(index)));

const exportDate = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'short' }).format(new Date(input.fetchedAt));
document.getElementById('export-date').textContent = '取得 ' + exportDate + ' JST · 基準日 ' + input.baseDate;

const mainFold = { ...fold, parents: new Set(fold.parents) };
const filteredFold = { collapsed: false, parents: new Set() };
const view = {
  ...options,
  tasksByKey: new Map(options.taskCounts),
  fullGroups: groupByKey,
  plan: plan && {
    ...plan,
    relations: new Map(plan.relations), byRow: new Map(plan.byRow),
    rowReleases: new Map(plan.rowReleases.map(([key, names]) => [key, new Set(names)])),
    closedWithoutSchedule: new Set(plan.closedWithoutSchedule),
  },
};

function matchingGroups(entries, query, ownerIndex) {
  const matches = [];
  for (const entry of entries) {
    if (entry.task) {
      const issue = source.get(entry.key);
      const taskOwner = issue?.planning.owner.value ?? null;
      const ownerMatches = ownerIndex === '' || taskOwner === ownerNames[Number(ownerIndex)];
      if (ownerMatches && (issue?.title ?? entry.key).toLocaleLowerCase('ja').includes(query)) matches.push(entry);
    } else {
      const children = matchingGroups(entry.children, query, ownerIndex);
      if (children.length) matches.push({ ...entry, children });
    }
  }
  return matches;
}

let controller;
function draw() {
  const query = search.value.trim().toLocaleLowerCase('ja');
  const filtered = Boolean(query || owner.value !== '');
  const visible = filtered ? matchingGroups(groups, query, owner.value) : groups;
  controller?.destroy();
  controller = null;
  chart.classList.remove('goals-only');
  empty.hidden = Boolean(visible.length);
  chart.hidden = !visible.length;
  if (!visible.length) {
    chart.replaceChildren();
    return;
  }
  chart.innerHTML = ganttTemplate;
  controller = mountGanttChart(chart, input, result, milestone, {
    ...view,
    groups: visible,
    fold: filtered ? filteredFold : mainFold,
    onScale: scale => { view.scale = scale; },
  });
}

function updateFilters() {
  filteredFold.parents.clear();
  filteredFold.collapsed = false;
  draw();
}
search.addEventListener('input', updateFilters);
owner.addEventListener('change', updateFilters);
draw();
