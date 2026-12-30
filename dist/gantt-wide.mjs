import { releaseComparison } from './gantt-calendar.mjs';
import { deadlineBadge, deadlineLabel } from './gantt-manual-dates.mjs';

export function wideTask(item, owner, phase, progress, title, flags, critical, prerequisite, escape, { waiting, conflict, stage, priority, selected }) {
  const name = item.manualStatus ? title : title.replace(/^#\d+\s+/, '');
  const period = !item.earliestStart ? '' :
    [item.earliestStart,item.earliestFinish].map(x=>x.date.replaceAll('-','/')).join('–');
  const info = [title,deadlineLabel(item),item.dateConflict && '日程の矛盾',
    item.manualStatus ? item.iterationTitle : stage ?? phase,owner,progress,item.durationDisplay,
    period,flags,waiting && '前提待ち',conflict && '担当の重複'].filter(Boolean).join(' · ');
  const filterLabel = priority === selected ? 'の絞り込みを解除' : 'で絞り込み';
  const badge = ['P0','P1','P2'].includes(priority)
    ? '<button type="button" class="priority-tag" data-priority="'+priority+'" title="'+priority+filterLabel+
      '" aria-label="'+priority+'で絞り込み" aria-pressed="'+(selected === priority)+'">'+priority+'</button>' : '';
  return '<div class="name">'+badge+'<button class="task-button" type="button" data-task="'+escape(item.key)+
    '" aria-description="'+escape(info)+'" aria-label="'+escape(title)+'の詳細'+(item.durationDays===0?'、0日':'')+(critical?'、クリティカル':'')+'" title="'+escape(info)+'">'+
    (critical ? '<span class="critical-mark" aria-hidden="true">CP</span>' : '')+
    '<span class="gantt-phase-tag'+(item.manualStatus ? ' manual-status' : '')+(stage ? ' test-stage' : '')+(stage==='システムテスト' ? ' system' : '')+'" data-phase="'+phase+'">'+(item.manualStatus ? escape(item.manualStatus) : stage ? stage.replace('テスト','<wbr>テスト') : phase.replace('公開準備','公開<wbr>準備'))+'</span>'+
    (prerequisite ? '<span class="gantt-prerequisite">前提</span>' : '')+
    (item.iterationOverflow ? '<span class="warn">期間外</span>' : '')+
    '<span class="task-name">'+escape(name)+'</span>'+deadlineBadge(item)+
    (waiting ? '<span class="path-note">前提待ち</span>' : '')+
    '<span class="wide-owner"><span class="owner-name">'+escape(owner)+'</span>'+
    (conflict ? '<span class="owner-conflict">重複</span>' : '')+
    '</span></button></div>';
}

export function arrangeWideGantt(root, selection, baseDate, theme, publication, redraw, groups, manual) {
  const $ = selector=>root.querySelector(selector);
  $('.name-header').innerHTML = '<span>工程・作業</span><span>担当</span>';
  if (manual) $('.name-header').firstElementChild.textContent='状態・作業';
  for (const control of root.querySelectorAll('[data-parent]')) {
    const full = control.textContent;
    control.setAttribute('aria-label',full);
    control.textContent = manual ? full : full.replace(/^#\d+\s+/,'');
    control.title = full;
  }
  for (const owner of root.querySelectorAll('.wide-owner')) owner.title = manual ? '作業の詳細' : '担当と重複を確認（Alt + Enter）';
  const title = $('.title-row');
  title.querySelector('h2').insertAdjacentHTML('beforebegin','<span class="logo" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M4 6h7M9 12h11M6 18h8"/></svg></span>');
  title.querySelector('h2').after(theme);
  theme.insertAdjacentHTML('afterend','<span class="dateTop">基準日　'+baseDate.split('-').map(Number).join('/')+'</span>'+(manual ? '' : releaseComparison(publication,baseDate)));
  const evidence = document.createElement('div');
  evidence.className = 'schedule-evidence';
  $('.card').after(evidence);
  evidence.append($('.summary'),$('.gantt-relations'),$('[data-gantt="alerts"]'));
  const basis = $('[data-gantt="release-details"]');
  basis.textContent = manual ? '期間' : '計算・凡例';
  const tools = $('.timeline-toolbar');
  tools.insertAdjacentHTML('beforeend','<button type="button" class="density">行を詰める</button><button type="button" class="today">今日</button>');
  tools.append($('.scale-buttons'));
  const density = $('.density');
  const changeHeight = () => {
    root.classList.toggle('relax',Boolean(selection.relax));
    density.setAttribute('aria-pressed',String(!selection.relax));
  };
  changeHeight();
  density.onclick = () => {
    selection.relax = !selection.relax;
    changeHeight();
    redraw();
  };
  const timeline = $('.timeline-scroll');
  function moveTo(selector) {
    const line = $(selector);
    if (!line) return;
    const track = line.parentElement;
    const usable = timeline.clientWidth - track.offsetLeft;
    const flag = $(selector.replace('.pin.', '.mark.'));
    const left = Math.min(line.offsetLeft, flag?.offsetLeft ?? line.offsetLeft);
    const right = Math.max(line.offsetLeft, flag ? flag.offsetLeft + flag.offsetWidth : line.offsetLeft);
    timeline.scrollLeft = (left + right - usable)/2;
  }
  const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo'}).format(new Date());
  if (today !== baseDate) $('.today').textContent = '基準日';
  $('.today').onclick = () => moveTo('.pin.now');
  if (!selection.positioned && publication.planned && matchMedia('(max-width:610px)').matches) {
    requestAnimationFrame(() => {
      if (root.contains(timeline) && !timeline.scrollLeft) moveTo('.pin.release');
    });
  }
  selection.positioned = true;
  const footer = $('.legend');
  const fill = document.createElement('span');
  fill.className = 'key wide-fill';
  fill.textContent = '完了分';
  footer.insertAdjacentHTML('afterbegin','<span class="key remainder">残り</span>');
  footer.querySelector('.critical-mark').parentElement.lastChild.textContent = '太枠はクリティカルパス';
  footer.prepend(fill);
  const dueKey = footer.querySelector('.due-key');
  dueKey.parentElement.lastChild.textContent = 'マージ期限';
  if ($('.owner-conflict')) {
    const overlap = document.createElement('span');
    overlap.className = 'key wide-overlap';
    overlap.textContent = '担当の重複';
    footer.append(overlap);
  }
  if (manual) {
    footer.querySelector('.critical-mark').parentElement.remove();
    footer.querySelector('.point-key').parentElement.remove();
    footer.querySelector('.remainder').textContent = '割当期間';
    footer.querySelector('.remainder').insertAdjacentHTML('beforebegin','<span class="key manual-active">作業中</span>');
    fill.textContent = '完了';
  }
  footer.append($('[data-gantt="visible-range"]'));
  $('.card').append(footer);
  const all = document.createElement('button');
  all.type = 'button';
  all.className = 'wide-lines';
  all.textContent = '全前提線';
  all.setAttribute('aria-pressed', String(Boolean(selection.allLines)));
  root.classList.toggle('all-edges', Boolean(selection.allLines));
  all.onclick = () => {
    root.classList.toggle('all-edges', !selection.allLines);
    selection.allLines = !selection.allLines;
    all.setAttribute('aria-pressed', String(selection.allLines));
  };
  tools.insertBefore(all, density);
  const readout = document.createElement('div');
  readout.className = 'wide-readout';
  footer.prepend(readout);
  if (!$('.card').hidden) footer.append(basis);
  const rows = $('[data-gantt="rows"]');
  function countTasks(entries) {
    return entries.reduce((n,entry)=>n+(entry.task ? 1 : countTasks(entry.children)),0);
  }
  const total = countTasks(groups);
  root.style.setProperty('--table-lines', Math.max(1,rows.querySelectorAll('.row').length));
  const overview = ()=>'作業 '+new Set([...rows.querySelectorAll('.task-button:not([hidden] *)')].map(b=>b.dataset.task)).size+' / '+total+'件';
  let hover = null;
  let highlighted = null;
  function highlight() {
    const row = hover ?? rows.querySelector('.row:focus-within');
    highlighted?.classList.remove('wide-highlight');
    highlighted = row;
    highlighted?.classList.add('wide-highlight');
    const task = row?.querySelector('.task-button');
    const key = task?.dataset.task ?? row?.querySelector('[data-parent]')?.dataset.parent;
    readout.textContent = task?.title ?? overview();
    readout.classList.toggle('has-task', Boolean(task));
    for (const edge of root.querySelectorAll('path[data-pair]')) {
      edge.classList.toggle('incident', !!key && (edge.dataset.from === key || edge.dataset.to === key));
    }
  }
  rows.addEventListener('focusin', () => { hover = null; highlight(); });
  rows.addEventListener('focusout', () => { hover = null; queueMicrotask(highlight); });
  const chart = $('.chart');
  // Closing a dialog fires pointerover even when the pointer has not moved.
  chart.addEventListener('pointermove', event => {
    if (event.target.closest('path[data-pair]')) return;
    const row = event.target.closest('.row');
    if (row === hover) return;
    hover = row;
    highlight();
  });
  chart.addEventListener('pointerleave', () => { hover = null; highlight(); });
  return () => {
    const count = root.querySelectorAll('path[data-pair]').length;
    all.hidden = count === 0;
    root.classList.toggle('many-lines', count > 1);
    highlight();
  };
}
