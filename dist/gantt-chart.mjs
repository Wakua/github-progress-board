import { mountNameWidth } from './gantt-name-width.mjs';
import { deadlineBadge, deadlineLabel, dateConflictNotice } from './gantt-manual-dates.mjs';
import { publicationLabel, drawCalendar } from './gantt-calendar.mjs';
import { arrangeWideGantt, wideTask } from './gantt-wide.mjs';
import { axisFor, calendarPosition, positionText, diagnosticText, diagnosticReason, parseDate, monthDay, addDays } from './gantt-axis.mjs';
import { goalSchedule } from './gantt-groups.mjs';
import { releaseDependencies, projectDependencies } from './gantt-dependencies.mjs';
import { validWorkProgress } from './milestone-schedule.mjs';
import { incompleteForecast } from './gantt-forecast-judgment.mjs';
import { goalTaskCounts } from './release-task-counts.mjs';
import { taskOwner, taskOwnerLabel, taskPhase, testStage } from './gantt-filter-model.mjs';
import { planRelationLabels } from './release-plan-relations.mjs';

const boundFactors = { dependencies: '依存関係と開始条件', workload: '担当者の作業量', both: '依存関係と担当者の作業量' };
const planningGapLabels = {
  'source-unavailable':'出典Project未確定', 'outside-project':'対象Project外',
  'schedule-unknown':'日程未算出', 'completion-unknown':'完了状態未確認', 'remaining-work-unknown':'残作業量未算出',
};

function completionCount({total, remaining}, counts) {
  const done = counts ? counts.done.length : total - remaining;
  const complete = total > 0 && done === total;
  const label = complete ? total+'件すべて完了' : total+'件中'+done+'件完了';
  const other = [['cancelled','取り下げ'],['ended','終了']].filter(([key]) => counts?.[key].length)
    .map(([key,text]) => '<span>'+text+' '+counts[key].length+'件</span>').join('');
  return '<span aria-hidden="true"'+(complete ? ' class="goal-complete"' : '')+'>'+(complete ? '✓ ' : '')+done+'/'+total+'</span><span class="sr-only">'+label+'</span>'+other;
}
function progressDisplay(read) {
  if (validWorkProgress(read)) return { value: read.value, label: read.value + '%' };
  const reason = read.problem ?? (read.value === null ? 'missing-value' : 'invalid-value');
  return { value: null, label: diagnosticReason(reason) };
}
export function mountGanttChart(root, input, result, milestone, options = {}) {
const $ = selector => root.querySelector(selector.startsWith('#') ? '[data-gantt="'+selector.slice(1)+'"]' : selector);
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const fact = (name, value) => `<div><dt>${name}</dt><dd>${value}</dd></div>`;
let updateLines, calendarWidth, syncNameWidth;
let selectedScale = options.scale, scale, fittedWidth, fittedFontSize, opener, history = [];
const overlaps = result.overlaps.filter(item => item.taskKeys.some(key => milestone.taskKeys.includes(key)));
const manualOverlapGroups = milestone.manual ? ['複数日','1日重複','同日受渡']
  .map(kind => ({kind, pairs:overlaps.filter(pair => pair.kind === kind)}))
  .filter(group => group.pairs.length) : [];
const unchecked = result.overlapUnchecked.filter(item => milestone.taskKeys.includes(item.key));
const dialog = $('#details'), chart = $('#chart');
const dates = $('#dates'), timeline = $('.timeline-scroll');
const frame = $('.timeline-frame'), ruler = $('.timeline-ruler');
const fold = options.fold;
const scaleButtons = [...root.querySelectorAll('.scale-buttons button')];
const publication = options.publication ?? {};
const goalSchedules = new Map();
// Keep each checkpoint outside the collapsible task group, even on coincident dates.
const goalMarks = new Map();
if (milestone.manual) for (const mark of milestone.checkpoints ?? []) {
  if (!goalMarks.has(mark.goalKey)) goalMarks.set(mark.goalKey, []);
  goalMarks.get(mark.goalKey).push(mark);
}
const task = key => result.tasks.find(item => item.key === key);
const plan = options.plan;
const dependencyData = options.dependencyData ?? releaseDependencies(input,result,milestone,options.unfilteredGroups ?? options.groups);
const filteredRowKeys = options.filteredRowKeys;
// A registered prerequisite may have no row when its Issue has not been retrieved.
const displayedEdges = filteredRowKeys
  ? dependencyData.allEdges.filter(edge => filteredRowKeys.has(edge.to))
  : dependencyData.edges;
const displayedGaps = filteredRowKeys ? dependencyData.gaps.filter(key => filteredRowKeys.has(key)) : dependencyData.gaps;
const targets = new Set(milestone.targetTaskKeys);
const releaseByTask = new Map(input.milestones.flatMap(m => m.tasks.keys.map(k => [k,m.title])));
let projected = [];
const sources = new Map(input.issues.map(issue => [issue.key, issue]));
const source = key => sources.get(key);
const waiting = new Set(dependencyData.allEdges
  .filter(edge => source(edge.from)?.completion.value === 'not-done').map(edge => edge.to));
const conflicts = new Map();
for (const overlap of overlaps) {
  for (const key of overlap.taskKeys) {
    if (!conflicts.has(key)) conflicts.set(key, []);
    conflicts.get(key).push(overlap);
  }
}
const title = key => source(key)?.title || key;
const taskLink = key => `<button class="plain-action" data-follow="${escape(key)}">${escape(title(key))}</button>`;
const planningGapList = items => `<ul>${items.map(item => `<li>${taskLink(item.key)}<p>${item.reasons.map(reason => reason === 'owner-unknown' ? escape(taskOwnerLabel(taskOwner(source(item.key)))) : planningGapLabels[reason]).join('・')}</p></li>`).join('')}</ul>`;
function shortName(key) {
  const issue = source(key);
  if (milestone.manual) return title(key);
  if (!issue) return key.replace('https://github.com/','').replace('/issues/','#');
  return issue.external ? issue.title.split(' ')[0] : '#'+key.split('/').at(-1);
}
const diagnosticsById = new Map(result.diagnostics.map(issue => [issue.id, issue]));
function scheduleGap(key) {
  if (milestone.manual) return task(key)?.durationDisplay ?? '未割当';
  if (plan?.closedWithoutSchedule.has(key)) return 'リリース終了';
  const id = task(key)?.diagnosticIds[0];
  const why = diagnosticsById.get(id);
  return why ? shortName(why.key) + ' ' + diagnosticText(why) : shortName(key) + ' 日程情報なし';
}
function pairName(pair) {
  if (pair.internal) return shortName(pair.from)+' 親内の前提 '+pair.edges.length+'件';
  const label = key => {
    if (goalSchedules.has(key)) return shortName(key);
    if (!source(key)) return shortName(key)+'（Issue未取得）';
    if (!targets.has(key)) return shortName(key)+'（'+(releaseByTask.get(key) ?? 'リリース外')+'）';
    const parent = source(key)?.parent;
    return shortName(key)+(parent?.problem ? '（所属未確認）' : parent?.value ? '' : '（目標なし）');
  };
  return label(pair.from)+' → '+label(pair.to);
}
function relationButton(key,label) {
  return '<button type="button" class="plain-action" data-relation="'+escape(key)+'">'+escape(label)+'</button>';
}
function updateRelations() {
  projected = projectDependencies(displayedEdges,options.groups,fold.parents);
  if (plan) {
    const links = [];
    if (projected.length) links.push(relationButton('dependencies','着手の前提 '+projected.length+'組'));
    if (displayedGaps.length) links.push(relationButton('dependency-gaps','前提未確認 '+displayedGaps.length+'件'));
    $('#relations').hidden = links.length === 0;
    $('#relations').innerHTML = links.join('');
    return;
  }
  const compact = options.wide && projected.length > 3 &&
    options.groups.some(group => group.children && !fold.parents.has(group.key));
  const shown = compact ? [] : projected.slice(0,3);
  const links = shown.map(p => relationButton(p.key,pairName(p)));
  if (shown.length < projected.length) links.push(relationButton('dependencies',(compact ? '前提 ' : 'ほか')+(projected.length-shown.length)+'組'));
  if (displayedGaps.length) links.push(relationButton('dependency-gaps','前提未確認 '+displayedGaps.length+'件'));
  $('#relations').innerHTML = links.length ? (compact ? '' : '<span>子作業の前提 → 後続</span>')+links.join('') : '取得した範囲に依存の登録なし';
}
function dependencyDetail(pair) {
  return '<ul>'+pair.edges.map(edge => {
    const evidence=edge.registered.filter(r => r.prerequisiteKey!==edge.from || r.successorKey!==edge.to);
    const scope = key => releaseByTask.get(key) ?? (source(key)?.external ? '外部repository' : '所属リリース未確認');
    const fromScope = scope(edge.from), toScope = scope(edge.to);
    const state = source(edge.from)?.completion.value;
    const status = state === 'done' ? '前提完了' : state === 'not-done' ? '前提未完了' : '完了状態未確認';
    const unscheduled = [edge.from, edge.to].find(key => source(key)?.completion.value !== 'done' && !task(key)?.earliestStart);
    return '<li>'+taskLink(edge.from)+' → '+taskLink(edge.to)+'<p class="hint">'+status+' · '+escape(fromScope)+(fromScope===toScope ? '' : ' → '+escape(toScope))+
      (unscheduled ? ' · ' + escape(scheduleGap(unscheduled)) : '')+'</p>'+
      evidence.map(r=>'<p>登録された前提 → 後続　'+taskLink(r.prerequisiteKey)+' → '+taskLink(r.successorKey)+'</p>').join('')+'</li>';
  }).join('')+'</ul>';
}
function loadReleaseSummary() {
  const due = milestone.dueDate ? `期日 ${milestone.dueDate.replaceAll('-', '/')}` : '期日未設定';
  const releaseName = input.milestones.find(item => item.key === milestone.key).title;
  const forecast = incompleteForecast(result, milestone, sources);
  const bounds = milestone.completionBounds;
  let summary = ({ incomplete:forecast?.label, empty:'作業未登録', completed:'全作業完了' })[milestone.state];
  if (bounds?.bound && (!forecast || bounds.overdue)) {
    summary = bounds.bound.display.endsWith('未満')
      ? '完了まで残作業あり'
      : `完了まで少なくとも<strong>${bounds.bound.display}</strong>`;
    if (bounds.bound.days > 0) {
      const factor = boundFactors[bounds.factor] ?? '担当別の下限は未算出';
      const partial = bounds.workload && bounds.workloadPartial && bounds.factor !== 'dependencies' ? '（判明分）' : '';
      summary += ` <span class="hint">${factor}${partial}</span>`;
    }
    if (bounds.overdue) summary += ' <span class="warn">期日超過</span>';
  }
  $('#release-name').textContent = releaseName;
  $('#release-details').setAttribute('aria-label', releaseName + 'の計算根拠');
  $('#summary').innerHTML = `<span>${summary}</span><span>${due}</span>`;
  if (forecast) {
    const facts = [...forecast.causes, forecast.allocation].filter(Boolean);
    const evidence = facts.length ? '<p class="forecast-evidence">' + facts.map(escape).join(' ／ ') + '</p>' : '';
    if (options.allAcceptancePending && !bounds?.overdue) {
      $('#summary').innerHTML = '<span>受入待ち</span><span>'+due+'</span>';
      $('#summary').insertAdjacentHTML('afterend', '<details class="forecast-details"><summary>日程の内訳</summary><p>'+escape(forecast.label)+'</p>'+evidence+'</details>');
    } else if (evidence) {
      $('#summary').insertAdjacentHTML('afterend', evidence);
    }
  }
}
function rowProgress(key) {
  if (milestone.manual) {
    const item = task(key);
    if (item.completion.value === 'done') return {value:100, label:item.manualStatus};
    const {value} = progressDisplay(source(key).planning.workProgressPercent);
    return {value, label:item.manualStatus+' · 作業進捗率 '+(value === null ? '未入力' : value+'%')};
  }
  const row = options.countRows?.get(key);
  return row?.inferred ? { value:row.progress, label:row.progress+'%（'+row.status+' 換算）' }
    : progressDisplay(source(key).planning.workProgressPercent);
}
function load() {
  if (milestone.manual) {
    $('#release-name').textContent = milestone.title;
    $('#release-details').setAttribute('aria-label','手動計画の期間');
  } else if (plan) {
    $('#release-name').textContent = milestone.title;
    $('.title-row').hidden = true;
    $('#due-legend').hidden = true;
    $('.legend').querySelector('.critical-mark').closest('.key').hidden = true;
    if (plan.unobserved) $('#summary').textContent = '受け渡し・再利用 未取得 ' + plan.unobserved + '件';
  } else {
    loadReleaseSummary();
  }
  const diagnostics = milestone.diagnosticIds;
  const hasCycle = result.cycles.some(cycle => diagnostics.includes(cycle.diagnosticId));
  const overlapLabel = milestone.manual
    ? '担当の重複 ' + manualOverlapGroups.map(({kind,pairs}) => `<span>${kind} ${pairs.length}組</span>`).join(' ')
    : '担当調整 '+overlaps.length+'件';
  $('#alerts').innerHTML = [
    overlaps.length ? `<button class="plain-action warn" data-panel="overlaps">${overlapLabel}</button>` : '',
    diagnostics.length ? `<button class="plain-action warn" data-panel="diagnostics">${hasCycle ? '循環・情報不足' : '情報不足'} ${diagnostics.length}件</button>` : '',
    unchecked.length ? `<button class="plain-action warn" data-panel="unchecked">重複未確認 ${unchecked.length}件</button>` : '',
  ].join('');
  for (const button of $('#alerts').querySelectorAll('button')) button.onclick = () => openDetails(button.dataset.panel, button);
  const taskRow = (item, prerequisite, person) => {
    const prerequisiteLabel = prerequisite ? '<span class="gantt-prerequisite">条件外の前提</span>' : '';
    const critical = milestone.criticalTaskKeys.includes(item.key);
    const point = item.durationDays === 0;
    const warning = item.iterationOverflow ? '期間外' : '';
    const phase = taskPhase(source(item.key));
    const unavailable = !milestone.manual && item.completion.value === 'done' ? '完了' : scheduleGap(item.key);
    const row = options.countRows?.get(item.key);
    const issue = source(item.key);
    const team = issue?.coOwners ?? [];
    const main = taskOwner(issue);
    const assigned = options.byOwner ? person : main;
    const activity = options.byOwner ? milestone.staff.find(a=>a.owner===person) : null;
    const active = activity?.recordedAt && activity.keys.includes(item.key);
    const personText = options.byOwner
      ? (active ? '現在' : assigned===null ? '未定' : assigned===main ? '主担当' : '共同')
      : taskOwnerLabel(main) + (team.length ? ' ＋'+team.length : '');
    const conflict = options.byOwner ? conflicts.get(item.key)?.some(w=>w.owners?.includes(person) ?? w.owner===person) : conflicts.has(item.key);
    const role = active && (assigned===main ? '主担当' : '共同');
    const name = options.wide ? wideTask(item,personText,phase,
      rowProgress(item.key).label,title(item.key),
      [role,critical && 'クリティカル',warning,prerequisite && '条件外の前提'].filter(Boolean).join('・'),critical,prerequisite,escape,
      { priority:row?.priority, selected:options.selection?.priority, waiting:waiting.has(item.key), conflict, stage:testStage(source(item.key)) })
      : `<div class="name"><button class="plain-action task-button" data-task="${escape(item.key)}" aria-label="${escape(title(item.key))}の詳細${point ? '、0日' : ''}${critical ? '、クリティカル' : ''}">${critical ? '<span class="critical-mark" aria-hidden="true"></span>' : ''}<span class="task-name">${escape(title(item.key))}</span><span class="duration">${item.durationDisplay ?? ''}</span>${warning ? `<span class="warn row-warning">${warning}</span>` : ''}</button><span class="gantt-phase-tag" data-phase="${phase}">${phase}</span>${prerequisiteLabel}${releaseNames(item.key)}</div>`;
    const meter = row?.progress != null ? '<span class="count-progress" style="--fill:'+row.progress+'%">'+
      row.progress+'%'+(row.inferred?' 換算':'')+'</span>' : '';
    return `<div class="row">${name}<div class="track">${item.earliestStart ? `<span data-bar="${escape(item.key)}" data-phase="${phase}" class="bar${critical ? ' critical' : ''}${point ? ' point' : ''}" role="img"></span>` : `${meter}<span class="unavailable">${escape(unavailable)}</span>`}</div></div>`;
  };
  function planDetailsForRow(key) {
    const ids = plan?.byRow.get(key) ?? [];
    return ids.map(id => {
      const relation = plan.relations.get(id);
      const sourceLabel = relation.from ? '#' + relation.from.number + ' ' + relation.from.title : '#' + relation.sourceNumber + '（未取得）';
      return '<div class="gantt-plan-relation"><span>'+escape(sourceLabel)+' → '+escape(title(relation.receiver))+'</span> '+
        relationButton(id,planRelationLabels[relation.kind]+'　'+relation.name)+'</div>';
    }).join('');
  }
  function releaseNames(key) {
    const names = plan?.rowReleases.get(key);
    return names?.size ? '<span class="gantt-plan-release">'+escape([...names].join('・'))+'</span>' : '';
  }
  let groupIndex = 0;
  function groupProgress(group) {
    let points = 0, weighted = 0;
    function add(entry) {
      if (!entry.task) return entry.children.every(add);
      const fields = source(entry.key)?.planning;
      const estimate = fields?.estimatePoints;
      if (!estimate || estimate.problem || !Number.isFinite(estimate.value)) return false;
      const progress = entry.task.completion.value === 'done' ? 100 : progressDisplay(fields.workProgressPercent).value;
      if (progress === null) return false;
      points += estimate.value;
      weighted += estimate.value * progress;
      return true;
    }
    return add(group) && points > 0 ? weighted/points : null;
  }
  function scheduleTrack(key, range) {
    const { earliestStart, earliestFinish, scheduled, remaining, firstUnscheduled } = range;
    if (!scheduled) {
      const label = firstUnscheduled ? scheduleGap(firstUnscheduled) : '残作業なし';
      return '<div class="track"><span class="unavailable">'+escape(label)+'</span></div>';
    }
    const point = calendarPosition(earliestStart) === calendarPosition(earliestFinish);
    const expected = milestone.manual ? range.total : remaining;
    const partial = scheduled < expected;
    const first = monthDay(parseDate(earliestStart.date)), last = monthDay(parseDate(earliestFinish.date));
    const label = (partial ? '一部 '+scheduled+'/'+expected+'件 · ' : '') + (first === last && earliestStart.date === earliestFinish.date ? first : first+'–'+last);
    return `<div class="track"><span data-goal-bar="${escape(key)}" class="bar goal-bar${point ? ' point' : ''}${partial ? ' partial' : ''}" role="img"></span><span class="goal-period">${label}</span></div>`;
  }
  function checkpointRows(key) {
    return (goalMarks.get(key) ?? []).map(mark => {
      const date = escape(mark.date.replaceAll('-', '/'));
      const name = escape(mark.title);
      const label = `<span>${name}</span><time>${date}</time>`;
      const caption = options.editMilestones
        ? `<button type="button" data-action="milestone" data-id="${escape(mark.id)}" aria-label="中間マイルストーンを編集　${name}　${date}">${label}</button>`
        : `<span>${label}</span>`;
      const pin = mark.inRange
        ? `<span data-checkpoint-date="${escape(mark.date)}" aria-hidden="true">⚑</span>`
        : '<span class="unavailable">表示範囲外</span>';
      return `<div class="row checkpoint-row" title="中間マイルストーン　${name}　${date}"><div class="name">${caption}</div><div class="track">${pin}</div></div>`;
    }).join('');
  }
  function renderEntries(entries, depth, insideGoal = false) {
    return entries.map(entry => {
      if (entry.task) {
        const row = taskRow(entry.task, entry.prerequisite, entry.person);
        return plan && depth === 0 ? '<div class="gantt-plan-goal">'+row+planDetailsForRow(entry.key)+'</div>' : row;
      }
      const id = options.arrowId + '-group-' + groupIndex++;
      const expanded = !fold.parents.has(entry.key);
      const goal = depth === 0 && entry.key !== 'other-work';
      const fullEntry = options.fullGroups?.get(entry.key) ?? entry;
      const range = goal || insideGoal ? goalSchedule(fullEntry,{includeCompleted:milestone.manual}) : null;
      if (range && options.wide) {
        const progress = groupProgress(fullEntry);
        if (progress !== null) range.progress = progress;
      }
      const counts = !milestone.manual && options.tasksByKey ? goalTaskCounts(fullEntry, options.tasksByKey) : null;
      const metrics = range ? completionCount(range, counts) : '';
      const parentLink = !milestone.manual && goal && source(entry.key) && !source(entry.key).external
        ? '<a class="goal-issue" href="'+escape(entry.key)+'" target="_blank" rel="noopener noreferrer" aria-label="子Issueの追加はGitHubで">'+(options.wide ? "↗" : "子Issueの追加はGitHubで ↗")+'</a>' : '';
      const heading = `<div class="parent-heading ${goal?'goal-heading':entry.key==='other-work'?'other-heading':''}" style="--level:${Math.min(depth,3)}"><button type="button" class="fold-button" data-parent="${escape(entry.key)}" id="${id}-toggle" aria-expanded="${expanded}" aria-controls="${id}" ${range ? `aria-describedby="${id}-metrics"` : ''}>${escape(entry.title ?? title(entry.key))}</button>${range ? `<span class="goal-metrics" id="${id}-metrics">${metrics}</span>` : ''}${options.wide ? parentLink : ''}${releaseNames(entry.key)}</div>`;
      let row = heading;
      if (range) {
        goalSchedules.set(entry.key, range);
        row = `<div class="row gantt-goal-row">${heading}${scheduleTrack(entry.key,range)}</div>`;
      }
      const content = `${row}${checkpointRows(entry.key)}${planDetailsForRow(entry.key)}<div role="group" id="${id}" aria-labelledby="${id}-toggle" style="--level:${Math.min(depth+1,4)}"${expanded ? '' : ' hidden'}>${options.wide ? '' : parentLink}${renderEntries(entry.children, depth+1, goal || insideGoal)}</div>`;
      return plan && depth === 0 ? '<div class="gantt-plan-goal">'+content+'</div>' : content;
    }).join('');
  }
  $('#rows').innerHTML = renderEntries(options.groups, 0);
  if (options.byOwner) {
    const entries = new Map(options.groups.map(g=>[g.key,g]));
    for (const toggle of chart.querySelectorAll('[data-parent]')) {
      const activity = entries.get(toggle.dataset.parent)?.activity;
      if (!activity) continue;
      const label = document.createElement(options.editMilestones ? 'button' : 'span');
      label.className = 'staff-state';
      label.dataset.state = activity.state;
      const inferred = !activity.recordedAt && ['working','waiting'].includes(activity.state);
      label.textContent = activity.label + (inferred ? '（推定）' : '');
      const context = options.editMilestones ? '稼働を記録' : '保存時の稼働';
      label.title = activity.owner+'の'+context+' · '+label.textContent;
      if (options.editMilestones) {
        label.type = 'button';
        label.dataset.action = 'activity';
        label.dataset.owner = activity.owner;
        label.setAttribute('aria-label',label.title);
      }
      const intake = document.createElement(options.editMilestones ? 'button' : 'span');
      intake.className = 'staff-intake';
      intake.dataset.state = activity.intake.state;
      intake.textContent = '依頼'+activity.intake.label;
      const when = activity.intake.recordedAt
        ? new Date(activity.intake.recordedAt).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'})+'（日本時間）'
        : '有効な回答なし';
      intake.title = activity.owner+'への新規依頼 · '+activity.intake.label+' · '+when;
      if (options.editMilestones) {
        intake.type = 'button';
        intake.dataset.action = 'intake';
        intake.dataset.owner = activity.owner;
        intake.setAttribute('aria-label',intake.title);
      }
      toggle.after(label,intake);
    }
  }
  for (const button of chart.querySelectorAll('.gantt-plan-relation button')) {
    button.onclick = () => openDetails(button.dataset.relation, button);
  }
  $('.card').insertAdjacentHTML('afterbegin','<div class="gantt-relations" data-gantt="relations"></div>');
  $('#relations').onclick = event => {
    const button = event.target.closest('[data-relation]');
    if (button) openDetails(button.dataset.relation,button);
  };
  $('#connections').onclick = event => {
    const key = event.target.closest('[data-pair]')?.dataset.pair;
    if (!key) return;
    const links = [...$('#relations').querySelectorAll('[data-relation]')];
    openDetails(key,links.find(b=>b.dataset.relation===key) ?? links.find(b=>b.dataset.relation==='dependencies'));
  };
  if (options.wide) {
    for (const toggle of chart.querySelectorAll('[data-parent]')) {
      const key = toggle.dataset.parent;
      if (!goalSchedules.has(key) || !source(key)) continue;
      const button = document.createElement('button');
      button.className = 'group-details';
      button.type = 'button';
      button.textContent = '内訳 ›';
      button.setAttribute('aria-label',title(key)+'の内訳');
      button.dataset.panel = key;
      button.onclick = () => openDetails(key,button);
      toggle.before(button);
      if (options.editMilestones && toggle.closest('.goal-heading')) {
        const add = document.createElement('button');
        add.type = 'button';
        add.className = 'add-checkpoint';
        add.dataset.action = 'milestone';
        add.dataset.id = key.slice('local:'.length);
        add.textContent = '＋節目';
        add.setAttribute('aria-label',title(key)+'に中間マイルストーンを登録');
        toggle.after(add);
      }
    }
    for (const bar of chart.querySelectorAll('[data-bar]')) {
      bar.onclick = () => bar.closest('.row').querySelector('[data-task]').click();
    }
  }
  const parents = [...chart.querySelectorAll('[data-parent]')];
  const toggleAll = document.createElement('button');
  if (options.wide && parents.length) {
    toggleAll.type = 'button';
    toggleAll.className = 'wide-fold';
    $('.timeline-toolbar').prepend(toggleAll);
    toggleAll.onclick = () => {
      const hide = !parents.some(button=>button.getAttribute('aria-expanded')==='false');
      for (const button of parents) setFold(button,hide);
      if (!hide) root.closest('.gantt').scrollIntoView({block:'start'});
      updateOverview();
      drawDependencies();
    };
  }
  function setFold(button,hide) {
    const key = button.dataset.parent;
    document.getElementById(button.getAttribute('aria-controls')).hidden = hide;
    if (hide) fold.parents.add(key);
    else fold.parents.delete(key);
    button.setAttribute('aria-expanded',String(!hide));
  }
  function updateOverview() {
    toggleAll.textContent = parents.some(button=>button.getAttribute('aria-expanded')==='false') ? 'すべて展開' : '折りたたむ';
    updateRelations();
    root.classList.toggle('goals-only', options.groups.every(entry => fold.parents.has(entry.key)));
  }
  updateOverview();
  for (const button of parents) button.onclick = () => {
    setFold(button,button.getAttribute('aria-expanded')==='true');
    updateOverview();
    drawDependencies();
  };
  for (const tag of chart.querySelectorAll('.priority-tag')) tag.onclick = () => options.onPriority(tag.dataset.priority,tag.nextElementSibling.dataset.task);
  for (const button of chart.querySelectorAll('[data-task]')) button.onclick = event => {
    const key = button.dataset.task;
    openDetails(!milestone.manual && event.target.closest('.wide-owner') ? 'owner:'+key : key, button);
  };
  if (options.wide && !milestone.manual) for (const button of chart.querySelectorAll('[data-task]')) {
    button.setAttribute('aria-keyshortcuts','Alt+Enter');
    button.onkeydown = event => {
      if (!event.altKey || event.key !== 'Enter') return;
      event.preventDefault();
      openDetails('owner:'+button.dataset.task,button);
    };
  }
  const empty = options.groups.length === 0;
  $('.legend').hidden = empty;
  const releaseToggle = $('#release-toggle'), schedule = $('.card');
  schedule.id = options.arrowId + '-schedule';
  releaseToggle.setAttribute('aria-controls', schedule.id);
  releaseToggle.disabled = empty;
  function displayRelease() {
    schedule.hidden = empty || fold.collapsed;
    if (options.wide) {
      root.classList.toggle('wide-closed',schedule.hidden);
      (schedule.hidden ? $('.title-row') : $('.legend')).append($('#release-details'));
    }
    releaseToggle.setAttribute('aria-expanded', String(!schedule.hidden));
  }
  releaseToggle.onclick = () => { fold.collapsed = !fold.collapsed; displayRelease(); redraw(); };
  displayRelease();
  if (options.wide) updateLines = arrangeWideGantt(root, options.selection, input.baseDate, options.theme, publication, drawDependencies, options.unfilteredGroups, milestone.manual);
  if (options.wide) syncNameWidth = mountNameWidth(frame, options.selection, redraw);
  renderScale();
}
function openDetails(key, button) {
  opener = button; history = [];
  showDetails(key); dialog.showModal();
}
function showDetails(key) {
  history.push(key);
  $('#back').hidden = history.length < 2;
  let heading, body;
  dialog.classList.toggle('owner-summary',key.startsWith('owner:'));
  if (milestone.manual && key === 'release') {
    heading = milestone.title;
    body = '<p>棒は割り当てたイテレーションの開始日から終了日までを示します。前提線は登録した作業の順序です。</p>' +
      (goalMarks.size ? '<p>⚑ は目標に登録した中間マイルストーンです。作業の期間や件数に含みません。</p>' : '');
  } else if (key.startsWith('owner:')) {
    const taskKey = key.slice(6);
    const issue = source(taskKey);
    const item = task(taskKey);
    const progress = rowProgress(taskKey);
    const owner = taskOwnerLabel(taskOwner(issue));
    const busy = conflicts.get(taskKey) ?? [];
    const period = item?.earliestStart ? positionText(item.earliestStart)+' → '+positionText(item.earliestFinish) :
      issue.completion.value === 'done' ? '完了済み（実績日不明）' : '未算出';
    heading = title(taskKey);
    body = '<p>'+escape(testStage(issue) ?? taskPhase(issue))+'　'+escape(issue.category)+'　進捗 '+escape(progress.label)+'</p>'+
      '<dl class="facts">'+fact('担当',escape(owner))+fact('期間',period)+'</dl>';
    const unknown = unchecked.some(row=>row.key===taskKey) || !item?.earliestStart || !taskOwner(issue) || typeof taskOwner(issue) !== 'string';
    body += '<section class="busy"><h3>担当の重複</h3>'+
      (busy.length ? busy.map(group=>'<p>'+positionText(group.start)+' → '+positionText(group.finish)+'</p>'+
        group.taskKeys.filter(other=>other!==taskKey).map(taskLink).join(' ')).join('')
        : unknown ? '未確認' : '取得した範囲に重複なし')+'</section>'+
      '<button class="plain-action" data-follow="'+escape(taskKey)+'">作業の詳細</button>';
  } else if (key === 'release') {
    heading = input.milestones.find(item => item.key === milestone.key).title;
    const bounds = milestone.completionBounds;
    body = '<dl class="facts completion-facts">' + fact('基準日', input.baseDate) + fact('取得時点', input.fetchedAt)
      + fact('完了までの下限', bounds?.bound?.display ?? '未算出');
    if (options.wide) {
      body += fact('凡例','青緑は完了分、灰色は残り、◆は0日、CPと太枠はクリティカルパス。担当の強調は日程の重複。') +
        fact('公開予定',publicationLabel(publication.planned)) +
        fact('公開見込み（算出結果）',publicationLabel(publication.calculated)) +
        fact('マージ期限',milestone.dueDate ?? '未設定') +
        fact('日付の根拠','公開予定と見込みは受け取った日付のみ。空欄は未設定、未取得は不明。マージ期限はMilestoneの期日。');
    }
    if (bounds) {
      const { workload, workloadPartial, owners } = bounds;
      const label = workload && workloadPartial ? '担当者の作業量（判明分）' : '担当者の作業量';
      const ownerNames = owners.length ? '（' + escape(owners.join('、')) + '）' : '';
      body += fact('依存関係と開始条件', bounds.dependencies?.display ?? '未算出')
        + fact(label, workload ? workload.display + ownerNames : '未算出');
      if (bounds.overdue) {
        const excess = bounds.overdue.display.endsWith('未満') ? '期日超過' : '少なくとも' + bounds.overdue.display + '超過';
        body += fact('期日との差', excess);
      }
    }
    body += '</dl>';
    if (options.unfilteredGroups?.length === 0 && milestone.diagnosticIds.length) {
      body += '<h3>計算できない理由</h3>' + diagnosticsHtml(milestone.diagnosticIds);
    }
    if (bounds?.gaps.length) {
      body += '<h3>担当別に集計できなかった作業</h3>' + planningGapList(bounds.gaps);
    }
    if (bounds) {
      body += '<p>このリリースと前提の残作業を、担当者1人あたり1平日1ポイントで計算する。</p>';
      if (milestone.dueDate && bounds.bound && !bounds.overdue) body += '<p>期日までに完了できるかは未確定。</p>';
    }
    body += '<p>棒・クリティカルパス・余裕は、依存関係と開始条件で計算する。</p>'
      + '<p>親の件数は、このリリースに属する末端作業のうち完了した件数と総数。取り下げ・終了理由が不明な作業は、完了に含めず別に示す。</p>';
    const summary = options.releaseSummary;
    if (summary) {
      body += '<dl class="facts">'+fact('残りの期間', summary.iterations+'期間')+fact('未完了Estimate', summary.remainingPoints+'pt')+'</dl>';
      if (summary.overflow.length) body += '<h3>割当の見直し</h3><ul>'+summary.overflow.map(row=>'<li>'+taskLink(row.task.item.url.toLowerCase())+' '+escape(row.labels.join('・'))+'</li>').join('')+'</ul>';
    }
  } else if (key === 'dependencies') {
    heading = plan ? '着手の前提 → 後続' : '子作業の前提 → 後続';
    body = projected.map(p=>'<p>'+relationButton(p.key,pairName(p))+'</p>').join('');
  } else if (key === 'dependency-gaps') {
    heading = '前提を確認できない作業';
    body = '<ul>'+displayedGaps.map(k=>'<li>'+taskLink(k)+'　'+escape(diagnosticReason(source(k).blockedBy.problem ?? 'incomplete-list'))+'</li>').join('')+'</ul>';
  } else if (plan?.relations.has(key)) {
    const relation = plan.relations.get(key);
    const fromKey = relation.from?.url.toLowerCase();
    const from = fromKey
      ? (source(fromKey) ? taskLink(fromKey) : '<a href="'+escape(relation.from.url)+'" target="_blank" rel="noopener noreferrer">'+escape('#'+relation.from.number+' '+relation.from.title)+'</a>')
      : '提供元Issue #'+relation.sourceNumber+' 未取得';
    heading = planRelationLabels[relation.kind]+'　'+relation.name;
    body = '<section class="relation-evidence"><p>'+from+' → '+taskLink(relation.receiver)+'</p>'+
      '<p><a href="'+escape(relation.evidenceUrl)+'" target="_blank" rel="noopener noreferrer">根拠Issue #'+relation.receiver.split('/').at(-1)+' ↗</a></p></section>';
  } else if (key.startsWith('pair:')) {
    const pair = projected.find(p=>p.key===key);
    heading = pairName(pair);
    body = '<section class="relation-evidence"><p>先に必要な作業 → 後続の作業</p>'+dependencyDetail(pair)+'</section>';
  } else if (key === 'overlaps' && milestone.manual) {
    heading = '担当の重複';
    body = manualOverlapGroups.map(({kind,pairs})=>{
      return '<section><h3>'+kind+'　'+pairs.length+'組</h3>'+pairs.map(pair=>{
        const period = pair.start.date === pair.finish.date ? pair.start.date : pair.start.date+' ～ '+pair.finish.date;
        return '<p>'+escape(pair.owners.join('、'))+'　'+escape(period)+'<br>'+pair.taskKeys.map(taskLink).join(' ・ ')+'</p>';
      }).join('')+'</section>';
    }).join('');
  } else if (key === 'overlaps') {
    heading = '担当の重複';
    body = overlaps.map(item => `<section><h3>${escape(item.owner)}</h3><p>${positionText(item.start)} → ${positionText(item.finish)}</p><ul>${item.taskKeys.map(k => `<li>${taskLink(k)}</li>`).join('')}</ul></section>`).join('');
    body += '<p class="hint">担当の調整が必要。日程は自動で変更しない。</p>';
  } else if (key === 'diagnostics') {
    heading = '計算できない理由';
    body = diagnosticsHtml(milestone.diagnosticIds);
  } else if (key === 'unchecked') {
    heading = '重複を確認できない作業';
    body = planningGapList(unchecked);
  } else {
    const item = task(key), original = source(key);
    heading = title(key);
    const owner = escape(taskOwnerLabel(taskOwner(original)));
    if (milestone.manual && item) {
      const estimate = original.planning.estimatePoints.value;
      body = '<dl class="facts">'+fact('状態',escape(item.manualStatus))+fact('担当',owner)+
        (item.completion.value==='done' ? '' : fact('作業進捗率',rowProgress(key).value == null ? '未入力' : rowProgress(key).value+'%'))+
        (original.coOwners?.length ? fact('共同担当',escape(original.coOwners.join('、'))) : '')+
        fact('イテレーション',escape(item.iterationTitle))+fact('開始日 ～ 期限',escape(item.period)+deadlineBadge(item))+
        fact('見積',estimate == null ? '未入力' : estimate+'pt')+'</dl>'+taskDependencyDetails(key,original);
      for (const warning of conflicts.get(key) ?? []) {
        const period = warning.start.date === warning.finish.date ? warning.start.date : warning.start.date+' ～ '+warning.finish.date;
        body += '<p class="warn">'+warning.kind+'　'+escape(warning.owners.join('、'))+'　'+escape(period)+'　'+
          warning.taskKeys.filter(other=>other!==key).map(taskLink).join(' ')+'</p>';
      }
      if (options.editMilestones) body += '<button type="button" class="manual-team">担当を編集</button>';
    } else if (plan?.closedWithoutSchedule.has(key)) {
      const period = original.completion.value === 'done' ? '完了済み（実績日不明）' : 'リリース終了';
      body = '<dl class="facts">'+fact('期間',period)+fact('担当',owner)+'</dl>';
      body += taskDependencyDetails(key, original);
    } else if (milestone.manual && goalMarks.has(key) && !original?.children.keys.length) {
      body = '<p>作業未登録</p>';
    } else if (milestone.manual && original?.children.keys.length) {
      const group = options.fullGroups.get(key);
      const range = goalSchedule(group,{includeCompleted:true});
      const period = range.scheduled ? '<p>割当期間　'+range.earliestStart.date+' ～ '+range.earliestFinish.date+
        (range.scheduled < range.total ? '（'+range.scheduled+'/'+range.total+'件）' : '')+'</p>' : '';
      body = '<p>'+completionCount(range)+'</p>'+period+'<ul>'+
        group.children.map(child=>'<li>'+taskLink(child.key)+'</li>').join('')+'</ul>';
    } else if (options.wide && goalSchedules.has(key)) {
      const group = options.fullGroups.get(key);
      const range = goalSchedules.get(key);
      const counts = options.tasksByKey && goalTaskCounts(group,options.tasksByKey);
      body = '<p>'+completionCount(range,counts)+'</p><dl class="facts">'+
        fact('日程',positionText(range.earliestStart)+' → '+positionText(range.earliestFinish))+
        fact('算出済み',range.scheduled+' / '+range.remaining+'件')+
        fact('進捗',range.progress == null ? '不明' : Number(range.progress.toFixed(2))+'%（見積で加重）')+
        '</dl><ul>'+group.children.map(child=>'<li>'+taskLink(child.key)+'</li>').join('')+'</ul>';
    } else if (!item) {
      body = `<p>${original ? (original.state.value ?? '状態未取得') : 'Issue未取得'}・${original?.children.keys.length ? '集約Issue' : original?.completion.value === 'done' ? '完了済み' : '日程未算出'}</p><ul>${(original?.children.keys || []).map(k => `<li>${taskLink(k)}</li>`).join('')}</ul>`;
      if (original?.children.complete && original.children.totalCount === 0) {
        body += '<dl class="facts">'+fact('担当',owner)+'</dl>';
        body += taskDependencyDetails(key, original);
      }
    } else {
      const reverse = milestone.tasks.find(t => t.key === key);
      const progress = rowProgress(key);
      const progressText = escape(progress.label) + (progress.value === 100 && item.completion.value !== 'done' ? '・未完了' : '');
      const meter = progress.value === null ? '' : `<span class="progress-track" role="progressbar" aria-label="${escape(heading)}の作業進捗率" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress.value}"><span style="width:${progress.value}%"></span></span>`;
      body = `<dl class="facts">${fact('期間', item.completion.value === 'done' ? '完了済み（実績日不明）' : `${positionText(item.earliestStart)} →<br>${positionText(item.earliestFinish)}`)}${fact('残り', item.durationDisplay ?? '未算出')}${fact('作業進捗率', progressText+`（見積 ${original.planning.estimatePoints.value === null ? '未入力' : `${original.planning.estimatePoints.value}pt`}）${meter}`)}${fact('担当', owner)}${fact('余裕', item.completion.value === 'done' ? '対象外' : reverse?.slackDisplay ?? '未算出')}${fact('既存分類', escape(original.category))}</dl>`;
      if (options.wide) {
        body += '<p>工程　'+escape(testStage(original) ?? taskPhase(original))+'</p>';
        const stage = testStage(original);
        const path = reverse?.critical ? '<span class="detail-cp"> CP · クリティカルパス</span>' : '';
        if (stage || path) body += '<p>'+escape(stage ?? '')+path+'</p>';
        if (conflicts.has(key)) {
          body += '<section class="conflicts"><h3>担当の重複 · '+owner+'</h3>' +
            conflicts.get(key).map(group => '<p>'+positionText(group.start)+' → '+positionText(group.finish)+'</p>' +
              group.taskKeys.filter(other => other !== key).map(taskLink).join(' ')).join('') + '</section>';
        }
      }
      if (item.iterationOverflow) body += `<p class="warn">Iteration終了 ${original.planning.iteration.value.endDate} を${item.iterationOverflow.display}超過</p>`;
      if (item.diagnosticIds.length) body += `<h3>計算できない理由</h3>${diagnosticsHtml(item.diagnosticIds)}`;
      body += taskDependencyDetails(key, original);
    }
    if (goalMarks.has(key)) body += '<h3>中間マイルストーン</h3><ul>'+goalMarks.get(key)
      .map(mark=>'<li>'+escape(mark.date)+'　'+escape(mark.title)+'</li>').join('')+'</ul>';
    if (!milestone.manual) body += `<p><a href="${escape(key)}" target="_blank" rel="noopener noreferrer">GitHubで開く ↗</a></p>`;
  }
  const original = source(key);
  if (original?.projects.length && (original.external || !original.projects.some(p => p.id === input.selectedProjectId) || original.projects.length > 1)) {
    body += '<label class="gantt-source">出典Project <select data-source-project aria-label="出典Project"><option value="">未指定</option>' + original.projects.map(p => '<option value="'+escape(p.id)+'"'+(p.id===original.planning.sourceProjectId?' selected':'')+'>'+escape(p.title)+'</option>').join('')+'</select></label>';
  }
  $('#details-title').textContent = heading;
  $('#details-body').innerHTML = body;
  const editTeam = $('#details-body').querySelector('.manual-team');
  if (editTeam) editTeam.onclick = () => {
    dialog.close();
    restoreDetailsFocus();
    options.editTeam(key.slice('local:'.length));
  };
  const sourcePicker = dialog.querySelector('[data-source-project]');
  if (sourcePicker) sourcePicker.onchange = () => options.onSourceProject?.(key, sourcePicker.value);
  $('#details-body').scrollTop = 0;
  dialog.scrollTop = 0;
  for (const button of dialog.querySelectorAll('[data-relation]')) button.onclick = () => { showDetails(button.dataset.relation); $('#details-title').focus(); };
  for (const button of dialog.querySelectorAll('[data-follow]')) button.onclick = () => { showDetails(button.dataset.follow); $('#details-title').focus(); };
}
function hierarchyHtml(key, seen = new Set()) {
  if (seen.has(key)) return '';
  seen = new Set([...seen,key]);
  const children = source(key)?.children.keys || [];
  return `<ul>${children.map(k => `<li>${milestone.criticalTaskKeys.includes(k) ? '<span class="critical-mark" role="img" aria-label="クリティカル"></span> ' : ''}${taskLink(k)}${source(k)?.children.keys.length ? hierarchyHtml(k, seen) : `<span class="hint"> ${task(k)?.earliestFinish ? positionText(task(k).earliestFinish) : task(k)?.completion.value === 'done' ? '完了' : '未算出'}</span>`}</li>`).join('')}</ul>`;
}
function descendants(key, seen = new Set()) { if(seen.has(key)) return []; seen = new Set([...seen,key]); return (source(key)?.children.keys || []).flatMap(k => [k, ...descendants(k,seen)]); }
function taskDependencyDetails(key, original) {
  const incoming = dependencyData.allEdges.filter(edge => edge.to === key);
  const outgoing = dependencyData.allEdges.filter(edge => edge.from === key);
  const aggregates = [...new Set(incoming.flatMap(edge => edge.registered.map(relation => relation.prerequisiteKey)))]
    .filter(key => source(key)?.children.keys.length);
  const leaves = new Set(aggregates.flatMap(key => descendants(key)));
  const unlisted = incoming.filter(edge => !leaves.has(edge.from));
  let body = '';
  if (aggregates.length) {
    body += '<h3>開始条件</h3><p>親の開閉にかかわらず、配下の作業の完了を待つ。</p>';
    body += aggregates.map(key => `<details open><summary>${escape(title(key))} · ${source(key).state.value === 'closed' ? 'Closed' : 'Open'}</summary>${hierarchyHtml(key)}</details>`).join('');
  }
  if (!aggregates.length || unlisted.length || !original.blockedBy.complete) {
    body += `<h3>${options.wide && waiting.has(key) ? '前提待ち' : '前提'}</h3>${relationsHtml(unlisted, 'from', !original.blockedBy.complete)}`;
  }
  return body+`<h3>後続</h3>${relationsHtml(outgoing, 'to')}`;
}
function diagnosticsHtml(ids) {
  return `<ul>${ids.map(id => diagnosticsById.get(id)).filter(Boolean).map(item => `<li>${source(item.key) && item.code !== 'dependency-cycle' ? taskLink(item.key) : ''}<span>${escape(diagnosticText(item))}</span>${item.code === 'dependency-cycle' ? `<ul>${result.cycles.find(c => c.diagnosticId === item.id)?.taskKeys.map(k => `<li>${taskLink(k)}</li>`).join('') || ''}</ul>` : ''}</li>`).join('')}</ul>`;
}
function prerequisiteStatus(key) {
  const state = source(key)?.completion.value;
  return state === 'done' ? ' 完了' : state === 'not-done' ? ' 未完了' : ' 完了状態未確認';
}
function relationsHtml(edges, direction, incomplete = false) {
  const notice = edge => milestone.manual ? dateConflictNotice(task(edge.from),task(edge.to),escape) : '';
  return (edges.length ? `<ul>${edges.map(edge => `<li>${edge.criticalByMilestone[milestone.key] ? '<span class="critical-mark" role="img" aria-label="クリティカルな接続"></span> ' : ''}${taskLink(edge[direction])}<span class="hint">${options.wide && direction === 'from' ? prerequisiteStatus(edge.from) : ''} ${task(edge[direction])?.durationDisplay ?? '未算出'}</span>${notice(edge)}</li>`).join('')}</ul>` : (incomplete ? '' : '<p>取得した範囲に登録なし</p>')) + (incomplete ? '<p>前提の取得が不完全</p>' : '');
}
$('#back').onclick = () => { history.pop(); const previous = history.pop(); showDetails(previous); $('#details-title').focus(); };
$('#release-details').onclick = event => openDetails('release', event.currentTarget);
$('#close').onclick = () => { dialog.close(); restoreDetailsFocus(); };
function restoreDetailsFocus() {
  const target = opener?.getClientRects().length ? opener : options.filterFocus;
  target?.focus({ preventScroll: true });
}
dialog.addEventListener('cancel', event => {
  event.preventDefault();
  dialog.close();
  restoreDetailsFocus();
});

dialog.addEventListener('keydown', event => {
  if (event.key !== 'Tab') return;
  const controls = [...dialog.querySelectorAll('button:not([hidden]), summary, a[href], select')].filter(item => item.getClientRects().length);
  const first = controls[0], last = controls.at(-1);
  if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
});
function renderScale() {
  const fitToDeadline = Boolean(milestone.dueDate || plan) && (!selectedScale || selectedScale === 'month');
  chart.toggleAttribute('data-fit', fitToDeadline);
  frame.toggleAttribute('data-fit', fitToDeadline);
  syncNameWidth?.();
  if (fitToDeadline) frame.style.removeProperty('--axis-width');
  const width = fitToDeadline ? dates.clientWidth : null;
  if (width === 0) return;
  fittedWidth = width;
  const fontSize = fitToDeadline ? parseFloat(getComputedStyle(dates).fontSize) : null;
  fittedFontSize = fontSize;
  const axis = axisFor(result, milestone, selectedScale ?? (fitToDeadline ? 'fit' : 'day'), { width, fontSize, publication: options.wide && selectedScale ? publication : null });
  scale = axis.scale;
  const span = axis.end - axis.start;
  const percentage = timestamp => (timestamp - axis.start.getTime()) / span * 100;
  const labelSpacing = fontSize * 4.5;
  let nextMonthLabel = 0;
  dates.innerHTML = axis.ticks.map(({start, end}, index) => {
    let label;
    let monthLabel = false;
    if (scale === 'month' && fitToDeadline) {
      const left = percentage(start.getTime()) * width / 100;
      monthLabel = index === 0 || (left >= nextMonthLabel && width - left >= labelSpacing);
      if (monthLabel) nextMonthLabel = left + labelSpacing;
      label = monthLabel ? `${start.getUTCFullYear()}/${start.getUTCMonth()+1}` : '';
    } else if (scale === 'month') label = `${start.getUTCFullYear()}年${start.getUTCMonth()+1}月`;
    else if (scale === 'week') label = `${monthDay(start)}–${monthDay(addDays(end,-1))}`;
    else label = `${monthDay(start)}<span class="weekday">${'日月火水木金土'[start.getUTCDay()]}</span>`;
    const weekend = scale === 'day' && [0,6].includes(start.getUTCDay());
    return `<span class="${weekend ? 'weekend' : ''}" style="width:${(end-start)/span*100}%">${monthLabel ? `<span class="month-label">${label}</span>` : label}</span>`;
  }).join('');
  chart.dataset.scale = scale;
  if (options.wide) {
    const ticks = [...dates.children].map(tick=>tick.style.width);
    const grid = document.createElement('div');
    grid.className = 'wide-grid';
    grid.setAttribute('aria-hidden','true');
    grid.classList.toggle('week-grid', scale === 'week');
    for (const width of ticks) {
      const cell = document.createElement('span');
      cell.style.width = width;
      grid.append(cell);
    }
    chart.querySelector('.wide-grid')?.remove();
    chart.prepend(grid);
  }
  if (!fitToDeadline) frame.style.setProperty('--axis-width', `${options.wide && scale === 'week' ? Math.max(504, axis.ticks.length * 112) : axis.width}px`);
  if (options.wide) {
    calendarWidth = dates.clientWidth;
    drawCalendar(dates, chart, axis, input.baseDate, publication.planned);
  }
  for (const flag of chart.querySelectorAll('[data-checkpoint-date]')) {
    flag.style.left = percentage(+parseDate(flag.dataset.checkpointDate) + 43200000) + '%';
  }
  for (const bar of chart.querySelectorAll('[data-bar], [data-goal-bar]')) {
    const key = bar.dataset.goalBar ?? bar.dataset.bar;
    const range = goalSchedules.get(key);
    const item = range ?? task(key);
    const start = calendarPosition(item.earliestStart), end = calendarPosition(item.earliestFinish);
    bar.style.setProperty('--start', `${percentage(start)}%`);
    bar.style.setProperty('--span', `${(end-start)/span*100}%`);
    const expected = range && (milestone.manual ? range.total : range.remaining);
    const detail = range ? (range.scheduled < expected ? `、一部算出 ${range.scheduled}/${expected}件` : '') : `、${item.durationDisplay}`;
    if (options.wide && !range && item.durationDays === 0) {
      const badge = bar.nextElementSibling ?? document.createElement('span');
      badge.className = 'point-label';
      badge.textContent = monthDay(parseDate(item.earliestStart.date));
      badge.style.left = percentage(start)+'%';
      badge.classList.toggle('near-end',percentage(start)>90);
      bar.after(badge);
    }
    const progress = options.wide && !range ? rowProgress(key) : null;
    if (milestone.manual && !range) {
      bar.dataset.manualState = item.manualState;
      bar.classList.toggle('manual-progress', progress?.value != null && item.completion.value !== 'done');
    }
    if (range?.progress != null) bar.style.setProperty('--progress',range.progress+'%');
    if (progress?.value != null) bar.style.setProperty('--progress',progress.value+'%');
    const criticalLabel = bar.classList.contains('critical') ? '、クリティカル' : '';
    const description = `${title(key)}、${positionText(item.earliestStart)}から${positionText(item.earliestFinish)}${detail}${criticalLabel}${progress ? (milestone.manual ? "、" : "、進捗")+progress.label : ""}`;
    const deadline = deadlineLabel(item);
    if (deadline) bar.classList.add('manual-overdue-bar');
    bar.title = deadline ? description+'、'+deadline : description;
    bar.setAttribute('aria-label', bar.title);
  }
  for (const button of scaleButtons) button.setAttribute('aria-pressed', String(button.dataset.scale === scale));
  const lastDay = addDays(axis.end, -1);
  $('#visible-range').textContent = `${axis.start.getUTCFullYear()}/${monthDay(axis.start)}–${lastDay.getUTCFullYear()}/${monthDay(lastDay)}`;
  const due = $('#due-marker');
  due.hidden = !milestone.dueDate || !milestone.taskKeys.length;
  $('#due-legend').hidden = due.hidden;
  if (milestone.dueDate) {
    const position = `calc(var(--name-width) + var(--column-gap) + (100% - var(--name-width) - var(--column-gap)) * ${percentage(parseDate(milestone.dueDate).getTime()+86400000)/100})`;
    due.style.left = fitToDeadline ? `min(${position}, 100% - 1px)` : position;
  }
  drawDependencies();
}
function redraw() {
  syncNameWidth?.();
  if ((options.wide && calendarWidth !== dates.clientWidth) || (chart.hasAttribute('data-fit') &&
    (dates.clientWidth !== fittedWidth || parseFloat(getComputedStyle(dates).fontSize) !== fittedFontSize))) renderScale();
  else drawDependencies();
}
function drawDependencies() {
  if ($('.card').hidden) return;
  const origin = chart.getBoundingClientRect();
  const bars = new Map([...chart.querySelectorAll('[data-bar],[data-goal-bar]')]
    .filter(bar=>!bar.closest('[hidden]')).map(bar=>[bar.dataset.bar ?? bar.dataset.goalBar,bar.getBoundingClientRect()]));
  const leafBars = new Map([...chart.querySelectorAll('[data-bar]')].map(bar=>[bar.dataset.bar,bar]));
  const axisWidth = dates.getBoundingClientRect().width;
  const axisLeft = origin.width - axisWidth;
  function leafX(key,finish) {
    const style = leafBars.get(key).style;
    const percent = parseFloat(style.getPropertyValue('--start')) + (finish ? parseFloat(style.getPropertyValue('--span')) : 0);
    return axisLeft + axisWidth * percent / 100;
  }
  const drawn = [];
  const paths = projected.filter(pair => pair.from !== pair.to && bars.has(pair.from) && bars.has(pair.to)).map(pair => {
    const edge = pair.edges.find(e => leafBars.has(e.from) && leafBars.has(e.to));
    if (!edge) return '';
    drawn.push(pairName(pair));
    const from = bars.get(pair.from), to = bars.get(pair.to);
    const x1 = edge.from === pair.from ? from.right-origin.left : leafX(edge.from,true);
    const x2 = edge.to === pair.to ? to.left-origin.left : leafX(edge.to,false);
    const y1 = from.top-origin.top+from.height/2, y2 = to.top-origin.top+to.height/2;
    const critical = edge.criticalByMilestone[milestone.key];
    const turn = x1 + Math.max(7, Math.min(14, (x2-x1)/2));
    const d = x2 < axisLeft+12
      ? `M ${x1} ${y1} H ${turn} V ${to.top-origin.top-8} H ${x2+Math.min(14,to.width/2)} V ${to.top-origin.top}`
      : x2-x1 > 16 ? `M ${x1} ${y1} H ${turn} V ${y2} H ${x2}` : `M ${x1} ${y1} H ${turn} V ${y2-(options.wide ? 10 : 22)} H ${x2-10} V ${y2} H ${x2}`;
    return `<path d="${d}" data-pair="${escape(pair.key)}" data-from="${escape(pair.from)}" data-to="${escape(pair.to)}" class="${critical ? 'critical-edge' : ''}" marker-end="url(#${options.arrowId})"><title>${escape(pairName(pair))}</title></path>`;
  }).join('');
  $('#connections').innerHTML = `<defs><marker id="${options.arrowId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 0 L 10 5 L 0 10 Z"/></marker></defs>`+paths;
  updateLines?.();
  $('#connections').setAttribute('aria-label', drawn.join('、') || 'この時間軸に描ける依存線なし');
}
let syncedRulerScroll = ruler.scrollLeft;
function syncRuler() {
  ruler.scrollLeft = timeline.scrollLeft;
  syncedRulerScroll = ruler.scrollLeft;
}
function syncTimeline() {
  // Ignore scroll events caused by copying the timeline's position.
  if (ruler.scrollLeft === syncedRulerScroll) return;
  timeline.scrollLeft = ruler.scrollLeft;
  syncRuler();
}
timeline.addEventListener('scroll', syncRuler, { passive: true });
ruler.addEventListener('scroll', syncTimeline, { passive: true });
const observer = new ResizeObserver(() => {
  timeline.style.setProperty('--ruler-height', `${ruler.offsetHeight}px`);
  redraw();
});
observer.observe(chart);
observer.observe(ruler);
for (const button of scaleButtons) button.onclick = () => {
  if (scale === button.dataset.scale) return;
  selectedScale = button.dataset.scale;
  options.onScale?.(selectedScale);
  renderScale();
  timeline.scrollLeft = 0;
  syncRuler();
};
load();

return {
  redraw,
  capture: () => ({
    scale, history: dialog.open ? [...history] : [], scroll: timeline.scrollLeft,
    opener: opener?.dataset.relation || opener?.dataset.task || opener?.dataset.panel || (opener ? 'release' : null),
    focusedRelation: root.contains(document.activeElement) ? document.activeElement.dataset.relation : null,
    focusedFold: root.contains(document.activeElement) ? document.activeElement.dataset.parent ||
      (document.activeElement === $('#release-toggle') ? 'release' : null) : null,
  }),
  restore: saved => {
    timeline.scrollLeft = saved.scroll;
    syncRuler();
    if (saved.focusedRelation) {
      const links = [...root.querySelectorAll('button[data-relation]')];
      (links.find(b=>b.dataset.relation===saved.focusedRelation) ?? links[0])?.focus({preventScroll:true});
    }
    if (saved.focusedFold) {
      const button = saved.focusedFold === 'release' ? $('#release-toggle') :
        [...root.querySelectorAll('[data-parent]')].find(el => el.dataset.parent === saved.focusedFold);
      if (button && !button.closest('[hidden]')) button.focus({preventScroll:true});
    }
    if (saved.history.length) {
      const valid = saved.history.filter(key => ['release','overlaps','diagnostics','unchecked','dependencies','dependency-gaps'].includes(key) ||
        projected.some(p=>p.key===key) || plan?.relations.has(key) || source(key) ||
        (key.startsWith('owner:') && source(key.slice(6))?.planning));
      if (valid.length) { history = []; for(const key of valid) showDetails(key); dialog.showModal();
        opener = [...root.querySelectorAll('button')].find(b => b.dataset.task === saved.opener || b.dataset.panel === saved.opener || b.dataset.relation === saved.opener) || $('[data-gantt="release-details"]');
      }
    }
  },
  destroy: () => {
    timeline.removeEventListener('scroll', syncRuler);
    ruler.removeEventListener('scroll', syncTimeline);
    observer.disconnect();
    if (dialog.open) dialog.close();
  }
};
}
