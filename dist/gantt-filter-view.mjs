import { filterGanttGroups, PHASE_NAMES, taskOwner, UNKNOWN_OWNER } from './gantt-filter-model.mjs';
import { mountGanttChart } from './gantt-chart.mjs';
import { ganttTemplate } from './gantt-template.mjs';

export function mountFilteredGantt(chart, input, result, milestone, options, { host, selection, search }) {
  const { groups, fold } = options;
  const issues = new Map(input.issues.map(issue => [issue.key, issue]));
  const fullGroups = new Map();
  const owners = new Set();
  function index(entries) {
    for (const entry of entries) {
      fullGroups.set(entry.key, entry);
      if (entry.task) owners.add(taskOwner(issues.get(entry.key)));
      else index(entry.children);
    }
  }
  index(groups);
  const ownerNames = [...owners].filter(name => typeof name === 'string').sort((a, b) => a.localeCompare(b, 'ja'));
  if (owners.has(null)) ownerNames.push(null);
  if (owners.has(UNKNOWN_OWNER)) ownerNames.push(UNKNOWN_OWNER);
  if (selection.owner !== undefined && !owners.has(selection.owner)) selection.owner = undefined;
  selection.phases ??= new Set(PHASE_NAMES);

  host.innerHTML = '<fieldset class="gantt-phases"><legend>工程</legend><div></div></fieldset>' +
    '<label class="gantt-owner">担当 <select data-gantt-filter="owner"><option value="">すべて</option></select></label>';
  const phases = host.querySelector('.gantt-phases div');
  for (const name of PHASE_NAMES) {
    const label = document.createElement('label');
    label.dataset.phase = name;
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.dataset.ganttFilter = name;
    checkbox.checked = selection.phases.has(name);
    label.append(checkbox, document.createTextNode(name));
    phases.append(label);
  }
  const owner = host.querySelector('select');
  for (const [index, name] of ownerNames.entries()) {
    const title = name === UNKNOWN_OWNER ? '担当不明' : name ?? '担当未定';
    owner.add(new Option(title, String(index), false, name === selection.owner));
  }
  const empty = document.createElement('p');
  empty.className = 'gantt-filter-empty';
  empty.setAttribute('role', 'status');
  chart.before(empty);

  let controller;
  const filteredFold = { collapsed: false, parents: new Set() };
  function draw(previous) {
    const query = search?.value.trim() ?? '';
    const filtered = Boolean(query || selection.owner !== undefined || selection.phases.size !== PHASE_NAMES.length);
    const visible = filtered ? filterGanttGroups(groups, issues, query, selection.owner, selection.phases) : groups;
    controller?.destroy();
    controller = null;
    chart.classList.remove('goals-only');
    chart.hidden = !visible.length;
    empty.hidden = Boolean(visible.length);
    empty.textContent = visible.length ? '' : '該当する作業はありません';
    chart.innerHTML = visible.length ? ganttTemplate : '';
    if (visible.length) {
      controller = mountGanttChart(chart, input, result, milestone, {
        ...options, groups: visible, fullGroups, unfilteredGroups: groups,
        fold: filtered ? filteredFold : fold,
        onScale: scale => { options.scale = scale; options.onScale?.(scale); },
      });
      if (previous) controller.restore(previous);
    }
  }
  let lastScroll;
  function update() {
    lastScroll = controller?.capture() ?? lastScroll;
    filteredFold.parents.clear();
    filteredFold.collapsed = false;
    draw(lastScroll);
  }
  host.onchange = event => {
    const { target } = event;
    if (target === owner) selection.owner = target.value === '' ? undefined : ownerNames[Number(target.value)];
    else if (target.checked) selection.phases.add(target.dataset.ganttFilter);
    else selection.phases.delete(target.dataset.ganttFilter);
    update();
  };
  if (search) search.oninput = update;
  draw();

  return {
    redraw: () => controller?.redraw(),
    capture: () => ({
      chart: controller?.capture() ?? lastScroll,
      filter: host.contains(document.activeElement) ? document.activeElement.dataset.ganttFilter : null,
    }),
    restore: previous => {
      lastScroll = previous.chart;
      if (previous.chart) controller?.restore(previous.chart);
      [...host.querySelectorAll('[data-gantt-filter]')].find(control => control.dataset.ganttFilter === previous.filter)?.focus({ preventScroll: true });
    },
    destroy: () => controller?.destroy(),
  };
}
