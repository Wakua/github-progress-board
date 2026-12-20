import { filterGanttGroups, PHASE_NAMES, taskOwner, taskOwnerLabel, UNKNOWN_OWNER } from './gantt-filter-model.mjs';
import { mountGanttChart } from './gantt-chart.mjs';
import { ganttTemplate } from './gantt-template.mjs';
import { releaseDependencies } from './gantt-dependencies.mjs';

export function mountFilteredGantt(chart, input, result, milestone, options, { host, selection }) {
  const { groups, fold } = options;
  host.hidden = groups.length === 0;
  const issues = new Map(input.issues.map(issue => [issue.key, issue]));
  const dependencyData = releaseDependencies(input, result, milestone, groups);
  const incoming = new Map();
  for (const { from, to } of dependencyData.allEdges) {
    if (!incoming.has(to)) incoming.set(to, new Set());
    incoming.get(to).add(from);
  }
  const dependencies = { incoming, tasks: new Map(result.tasks.map(task => [task.key, task])) };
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
  const retainOwner = selection.owner !== undefined && !owners.has(selection.owner);
  if (retainOwner) ownerNames.push(selection.owner);
  selection.phases ??= new Set(PHASE_NAMES);

  host.innerHTML = '<label class="gantt-search">作業名 <input type="search" data-gantt-filter="search" autocomplete="off"></label>' +
    '<fieldset class="gantt-phases"><legend>工程</legend><div></div></fieldset>' +
    '<label class="gantt-owner">担当 <select data-gantt-filter="owner"><option value="">すべて</option></select></label>';
  const search = host.querySelector('[type="search"]');
  search.value = selection.query ?? '';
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
  const retainedOwnerOption = retainOwner ? owner.lastElementChild : null;
  const status = document.createElement('p');
  status.className = 'gantt-filter-empty';
  status.setAttribute('role', 'status');
  chart.before(status);
  function selectedRows(entries) {
    const keys = new Set();
    let matched = 0, prerequisites = 0;
    function visit(rows) {
      for (const entry of rows) {
        keys.add(entry.key);
        if (!entry.task) visit(entry.children);
        else if (entry.prerequisite) prerequisites++;
        else matched++;
      }
    }
    visit(entries);
    return { keys, matched, prerequisites };
  }

  let controller, savedScroll = 0;
  const filteredFold = selection.filteredFold ??= { collapsed: false, parents: new Set() };
  function captureChart() {
    const state = controller.capture();
    if (!chart.classList.contains('gantt-no-results')) savedScroll = state.scroll;
    return { ...state, scroll: savedScroll };
  }
  function draw(previous, filterChanged = false) {
    const query = search.value.trim();
    const keepPrerequisites = Boolean(query || selection.phases.size !== PHASE_NAMES.length);
    const filtered = keepPrerequisites || selection.owner !== undefined;
    const visible = filtered
      ? filterGanttGroups(groups, issues, query, selection.owner, selection.phases, keepPrerequisites ? dependencies : undefined)
      : groups;
    const filteredRows = filtered ? selectedRows(visible) : null;
    const noMatches = groups.length > 0 && visible.length === 0;
    if (filterChanged && !noMatches && !chart.classList.contains('gantt-no-results')) {
      filteredFold.parents.clear();
      filteredFold.collapsed = false;
    }
    controller?.destroy();
    chart.classList.remove('goals-only');
    chart.classList.toggle('gantt-no-results', noMatches);
    status.hidden = !filtered || groups.length === 0;
    status.textContent = noMatches ? '該当する作業はありません' : filteredRows
      ? '一致 ' + filteredRows.matched + '件' + (filteredRows.prerequisites ? '・条件外の前提 ' + filteredRows.prerequisites + '件' : '')
      : '';
    // The details dialog remains available when the filtered chart has no rows.
    chart.innerHTML = ganttTemplate;
    controller = mountGanttChart(chart, input, result, milestone, {
      ...options, groups: visible, fullGroups, unfilteredGroups: groups, dependencyData,
      filteredRowKeys: keepPrerequisites ? filteredRows.keys : null,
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
    if (target === search) return;
    if (target === owner) {
      selection.owner = target.value === '' ? undefined : ownerNames[Number(target.value)];
      if (retainedOwnerOption && !retainedOwnerOption.selected) retainedOwnerOption.remove();
    } else if (target.checked) selection.phases.add(target.dataset.ganttFilter);
    else selection.phases.delete(target.dataset.ganttFilter);
    update();
  };
  search.oninput = () => {
    selection.query = search.value;
    update();
  };
  draw();

  return {
    redraw: () => controller?.redraw(),
    capture: () => ({
      chart: captureChart(),
      filter: host.contains(document.activeElement) ? document.activeElement.dataset.ganttFilter : null,
      searchSelection: document.activeElement === search ? [search.selectionStart, search.selectionEnd] : null,
    }),
    restore: previous => {
      savedScroll = previous.chart.scroll;
      controller.restore(previous.chart);
      if (host.hidden) return;
      [...host.querySelectorAll('[data-gantt-filter]')].find(control => control.dataset.ganttFilter === previous.filter)?.focus({ preventScroll: true });
      if (previous.searchSelection) search.setSelectionRange(...previous.searchSelection);
    },
    destroy: () => controller?.destroy(),
  };
}
