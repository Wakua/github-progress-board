import { taskPhase, filterGanttGroups, PHASE_NAMES, taskOwner, taskOwnerLabel, UNKNOWN_OWNER } from './gantt-filter-model.mjs';
import { mountGanttChart } from './gantt-chart.mjs';
import { ganttTemplate } from './gantt-template.mjs';
import { releaseDependencies } from './gantt-dependencies.mjs';

import { mountCountSummary } from './gantt-count-view.mjs';

function wideFilters(host, selection, update) {
  const search = host.querySelector('input[type=search]');
  const owner = host.querySelector('select');
  const phases = host.querySelector('.gantt-phases');
  const checks = [...phases.querySelectorAll('input')];
  const menu = document.createElement('button');
  menu.type = 'button';
  menu.className = 'phase-menu';
  menu.setAttribute('aria-label','工程');
  phases.popover = 'auto';
  menu.popoverTargetElement = phases;
  phases.addEventListener('beforetoggle', event => {
    if (event.newState !== 'open') return;
    const rect = menu.getBoundingClientRect();
    phases.style.left = Math.max(0,Math.min(rect.left,innerWidth-185))+'px';
    phases.style.top = Math.max(0,Math.min(rect.bottom,innerHeight-230))+'px';
  });
  host.append(menu);
  const modes = document.createElement('div');
  modes.className = 'segment modes';
  modes.innerHTML = '<button data-f="all">全体</button><button data-f="route"><span class="num">CP</span>クリティカルパス</button><button data-f="risk">要調整</button><button data-f="test">テストと前提</button>';
  modes.querySelector('[data-f=risk]').title = '担当の重複・期間外・未完了で日程未算出';
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.textContent = '解除';
  host.prepend(modes);
  host.append(clear);
  function reset() {
    owner.value = search.value = selection.query = '';
    selection.owner = undefined;
    selection.priority = undefined;
    selection.phases = new Set(PHASE_NAMES);
    for (const check of checks) check.checked = true;
  }
  for (const control of [...modes.children,clear]) {
    control.type = 'button';
    control.onclick = () => {
      selection.mode = control.dataset.f ?? 'all';
      if (['all','route'].includes(selection.mode)) reset();
      update();
    };
  }
  selection.mode ??= 'all';
  return () => {
    for (const control of modes.children) control.setAttribute('aria-pressed',String(selection.mode === control.dataset.f));
    const count = selection.phases.size;
    menu.textContent = count === PHASE_NAMES.length ? '全工程' : count === 1 ? [...selection.phases][0] : '工程 '+count+'件';
    clear.hidden = !selection.priority && selection.mode === 'all' && !search.value && !owner.value && count === PHASE_NAMES.length;
  };
}

// Group references to the same work. Keep the goal tree for totals and details.
function byPerson(rows, issues, staff, selected) {
  const groups = new Map();
  function visit(entries) {
    for (const entry of entries) {
      if (!entry.task) { visit(entry.children); continue; }
      const issue = issues.get(entry.key);
      for (const person of [taskOwner(issue), ...(issue.coOwners ?? [])]) {
        if (!entry.prerequisite && selected !== undefined && selected !== person) continue;
        if (!groups.has(person)) groups.set(person,[]);
        groups.get(person).push({...entry, person});
      }
    }
  }
  visit(rows);
  return [...groups].sort(([a],[b])=>taskOwnerLabel(a).localeCompare(taskOwnerLabel(b),'ja'))
    .map(([person,children])=>({
      key:person===null?'unassigned':'staff:'+person, title:taskOwnerLabel(person), children,
      activity:staff.find(a=>a.owner===person),
    }));
}

export function mountFilteredGantt(chart, input, result, milestone, options, { host, selection }) {
  const { groups, fold } = options;
  host.hidden = groups.length === 0;
  const issues = new Map(input.issues.map(issue => [issue.key, issue]));
  const dependencyData = releaseDependencies(input, result, milestone, groups);
  const wide = !options.plan && groups.length > 0;
  const incoming = new Map(), criticalIncoming = new Map();
  function connect(index, from, to) {
    if (!index.has(to)) index.set(to, new Set());
    index.get(to).add(from);
  }
  for (const { from, to, criticalByMilestone } of dependencyData.allEdges) {
    connect(incoming, from, to);
    if (wide && criticalByMilestone[milestone.key]) connect(criticalIncoming, from, to);
  }
  const dependencies = {
    incoming, tasks: new Map(result.tasks.map(task => [task.key, task])),
    searchIncoming: wide ? incoming : undefined,
  };
  const route = { ...dependencies, incoming: criticalIncoming };
  const fullGroups = new Map();
  const owners = new Set();
  function index(entries) {
    for (const entry of entries) {
      fullGroups.set(entry.key, entry);
      if (entry.task) {
        const issue = issues.get(entry.key);
        owners.add(taskOwner(issue));
        if (milestone.manual) for (const name of issue.coOwners ?? []) owners.add(name);
      }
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
  if (wide) {
    const card = chart.closest('.gantt');
    card.classList.add('gantt-wide');
    const theme = document.createElement('button');
    theme.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" aria-hidden="true"><path class="moon" d="M21 13a9 9 0 1 1-10-10 8 8 0 0 0 10 10Z"/><g class="sun"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5"/></g></svg>';
    theme.setAttribute('aria-label','ダークモード');
    theme.type = 'button';
    theme.className = 'wide-theme';
    const updateTheme = () => {
      card.classList.toggle('wide-dark', Boolean(selection.dark));
      theme.setAttribute('aria-pressed',String(Boolean(selection.dark)));
      theme.title = selection.dark ? 'ライトモード' : 'ダークモード';
    };
    theme.onclick = () => { selection.dark = !selection.dark; updateTheme(); };
    updateTheme();
    options.theme = theme;
    if (!milestone.manual) mountCountSummary(host,input,milestone,options,selection,update);
  }
  const search = host.querySelector('[type="search"]');
  if (wide) search.placeholder = '作業名を検索';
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
  const syncFilters = wide && wideFilters(host,selection,update);
  if (wide && milestone.manual) {
    host.querySelector('.phase-menu').remove();
    host.querySelector('.modes').remove();
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.textContent = '担当者別';
    toggle.title = options.editMilestones ? '担当者別の予定と稼働' : '担当者別の予定と保存時の稼働';
    toggle.className = 'staff-toggle';
    toggle.setAttribute('aria-pressed',String(!!selection.byOwner));
    toggle.onclick = () => {
      selection.byOwner = !selection.byOwner;
      toggle.setAttribute('aria-pressed',String(selection.byOwner));
      update();
    };
    host.prepend(toggle);
  }
  const conflict = new Set(result.overlaps.flatMap(entry=>entry.taskKeys));
  function include(entry,issue) {
    if (selection.priority && options.countRows?.get(entry.key)?.priority !== selection.priority) return false;
    if (selection.mode === 'test') return taskPhase(issue) === '検証';
    if (selection.mode === 'route') return milestone.criticalTaskKeys.includes(entry.key);
    if (selection.mode === 'risk') return conflict.has(entry.key) || entry.task.iterationOverflow ||
      (!entry.task.earliestStart && issue?.completion.value !== 'done');
    return true;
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
    const filtered = Boolean(selection.priority || (wide && selection.mode !== 'all') || query ||
      selection.phases.size !== PHASE_NAMES.length || selection.owner !== undefined);
    const keepPrerequisites = filtered && (wide || query || selection.phases.size !== PHASE_NAMES.length);
    const links = wide && selection.mode === 'route' ? route : dependencies;
    const visible = filtered
      ? filterGanttGroups(groups, issues, query, selection.owner, selection.phases, keepPrerequisites ? links : undefined, include)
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
    status.textContent = (selection.priority ? selection.priority+'・' : '') + (noMatches ? '該当する作業はありません' : filteredRows
      ? '一致 ' + filteredRows.matched + '件' + (filteredRows.prerequisites ? '・条件外の前提 ' + filteredRows.prerequisites + '件' : '')
      : '');
    // The details dialog remains available when the filtered chart has no rows.
    if (wide) {
      syncFilters();
      host.querySelector('.timeline-toolbar')?.remove();
    }
    const grouped = wide && milestone.manual && selection.byOwner;
    const display = grouped ? byPerson(visible,issues,milestone.staff,selection.owner) : visible;
    chart.innerHTML = ganttTemplate;
    controller = mountGanttChart(chart, input, result, milestone, {
      ...options, wide, selection, byOwner:grouped, groups: display, fullGroups, unfilteredGroups: groups, dependencyData,
      filteredRowKeys: keepPrerequisites ? filteredRows.keys : null,
      fold: grouped ? (selection.staffFold ??= {collapsed:false,parents:new Set()}) : filtered ? filteredFold : fold, filterFocus: owner,
      onScale: scale => { options.scale = scale; options.onScale?.(scale); },
    });
    if (wide && !noMatches) host.append(chart.querySelector('.timeline-toolbar'));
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
