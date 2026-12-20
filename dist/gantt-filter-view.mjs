import { filterGanttGroups, PHASE_NAMES, taskOwner, taskOwnerLabel, UNKNOWN_OWNER } from './gantt-filter-model.mjs';
import { mountGanttChart } from './gantt-chart.mjs';
import { ganttTemplate } from './gantt-template.mjs';

export function mountFilteredGantt(chart, input, result, milestone, options, { host, selection, search }) {
  const { groups, fold } = options;
  host.hidden = groups.length === 0;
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
    owner.add(new Option(taskOwnerLabel(name), String(index), false, name === selection.owner));
  }
  const empty = document.createElement('p');
  empty.className = 'gantt-filter-empty';
  empty.setAttribute('role', 'status');
  chart.before(empty);

  let controller, savedScroll = 0;
  const filteredFold = selection.filteredFold ??= { collapsed: false, parents: new Set() };
  function captureChart() {
    const state = controller.capture();
    if (!chart.classList.contains('gantt-no-results')) savedScroll = state.scroll;
    return { ...state, scroll: savedScroll };
  }
  function draw(previous, filterChanged = false) {
    const query = search?.value.trim() ?? '';
    const filtered = Boolean(query || selection.owner !== undefined || selection.phases.size !== PHASE_NAMES.length);
    const visible = filtered ? filterGanttGroups(groups, issues, query, selection.owner, selection.phases) : groups;
    const noMatches = groups.length > 0 && visible.length === 0;
    if (filterChanged && !noMatches && !chart.classList.contains('gantt-no-results')) {
      filteredFold.parents.clear();
      filteredFold.collapsed = false;
    }
    controller?.destroy();
    chart.classList.remove('goals-only');
    chart.classList.toggle('gantt-no-results', noMatches);
    empty.hidden = !noMatches;
    empty.textContent = noMatches ? '該当する作業はありません' : '';
    // The details dialog remains available when the filtered chart has no rows.
    chart.innerHTML = ganttTemplate;
    controller = mountGanttChart(chart, input, result, milestone, {
      ...options, groups: visible, fullGroups, unfilteredGroups: groups,
      fold: filtered ? filteredFold : fold, filterFocus: owner,
      onScale: scale => { options.scale = scale; options.onScale?.(scale); },
    });
    if (previous) controller.restore(previous);
  }
  function update() {
    draw(captureChart(), true);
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
      chart: captureChart(),
      filter: host.contains(document.activeElement) ? document.activeElement.dataset.ganttFilter : null,
    }),
    restore: previous => {
      savedScroll = previous.chart.scroll;
      controller.restore(previous.chart);
      [...host.querySelectorAll('[data-gantt-filter]')].find(control => control.dataset.ganttFilter === previous.filter)?.focus({ preventScroll: true });
    },
    destroy: () => controller?.destroy(),
  };
}
