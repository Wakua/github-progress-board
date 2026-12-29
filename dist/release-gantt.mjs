import { manualKey, manualGanttModel } from './manual-gantt.mjs';
import { recall, remember } from './entry-state.mjs';
import { bindTestLinks } from './entry-tests.mjs';
import { ganttProjects, releaseGanttModel } from './release-gantt-model.mjs';
import { releaseGoalGroups } from './gantt-groups.mjs';
import { releasePlanGantt } from './release-plan-gantt.mjs';
import { mountFilteredGantt } from './gantt-filter-view.mjs';
import { publicationDates } from './gantt-calendar.mjs';
import { addGanttExport } from './gantt-export.mjs';
import { githubPlan, milestoneSources } from './github-planning.mjs';
import { releaseLifecycle } from './release-lifecycle.mjs';
import { releaseAcceptance } from './release-acceptance.mjs';
import { releaseTaskCounts } from './release-task-counts.mjs';
import { itemButton } from './github-planning-view.mjs';
import { releaseSummaries } from './release.mjs';
import { todayInTokyo } from './engine.mjs';
import { renderStatusGantt } from './status-gantt-view.mjs';
const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);

function taskCountsMarkup(release, acceptance, expanded) {
  const counts = releaseTaskCounts(release.tasks);
  const labels = [[counts.done.length,'完了'],[counts.cancelled.length,'取り下げ'],
    [counts.ended.length,'終了'],[counts.open.length + counts.pending.length,'未完了']];
  const parts = labels.filter(([count]) => count).map(([count,label]) => '<span>'+label+' '+count+'件</span>');
  if (acceptance.requirements.length) {
    const rows = acceptance.requirements.map(({item}) =>
      '<li><a href="'+esc(item.url)+'">#'+item.number+' '+esc(item.title)+'</a></li>').join('');
    parts.push('<details data-pending-release="'+esc(release.url)+'"'+(expanded.has(release.url) ? ' open' : '')+
      '><summary>受入待ち '+acceptance.requirements.length+'件</summary><ul>'+rows+'</ul></details>');
  }
  if (!release.tasks.length) parts.unshift('<span>作業0件</span>');
  if (acceptance.unfetched) parts.push('<span class="muted">受入待ち未取得</span>');
  return '<div class="release-task-counts" aria-label="作業の内訳">'+parts.join('')+'</div>';
}

function releaseList(plan, repositoryUrl, selectedUrl, expanded) {
  const groups = [[], []];
  for (const m of plan.releases) {
    const { accepted, label, published } = releaseLifecycle(m);
    const due = m.dueOn ? `期日 <time datetime="${esc(m.dueOn.slice(0,10))}">${esc(m.dueOn.slice(0,10).replaceAll('-', '/'))}</time>` : '期日未設定';
    const version = published ? `<a href="${esc(published.url)}">${esc(published.tag)} 公開済み</a>` : '';
    groups[accepted ? 1 : 0].push(`<li>
      <button type="button" class="release-choose" data-release="${esc(m.url)}" aria-pressed="${m.url === selectedUrl}" aria-label="${esc(m.title)}の詳細">${esc(m.title)}</button>
      <span class="badge ${accepted ? 'done' : 'review'}">${esc(label)}</span>
      <span class="release-facts">${due}${version ? ' · ' + version : ''}</span>
      ${m.state === 'open' && m.tasks.length ? `<button type="button" class="text-button" data-release="${esc(m.url)}" data-show-all aria-label="${esc(m.title)}の全作業">全作業</button>` : ''}
      ${taskCountsMarkup(m, releaseAcceptance(plan.issues, published, repositoryUrl), expanded)}
    </li>`);
  }
  return `<div class="release-list">${groups.map((rows, index) => {
    const title = index ? '完了' : '未完了';
    return `<section aria-label="${title}"><h3>${title} <span class="count">${rows.length}件</span></h3>${rows.length ? '<ul>' + rows.join('') + '</ul>' : '<p class="empty-message">該当なし</p>'}</section>`;
  }).join('')}</div>`;
}

// 閉じたMilestoneの将来日程は計算せず、親から継承した子作業も含めて表示する。
function closedRelease(snapshot, selected) {
  const release = githubPlan(snapshot).releases.find(m => m.number === selected.number);
  const rows = release.tasks.map(task => `<li class="my-work-row">${itemButton(task)}<span class="github-state">${esc(task.item.state === 'closed' ? 'Closed' : 'Open')}</span></li>`);
  return `<section class="my-work-section" aria-label="${esc(selected.title)}"><h3>${esc(selected.title)}</h3><p class="footnote">GitHubでClosed・日程計算の対象外</p>${rows.length ? '<ul class="my-work-list">' + rows.join('') + '</ul>' : '<p class="empty-message">作業未登録</p>'}</section>`;
}

function planPicker(milestones, selected, expanded) {
  const labels = milestones.map(item => {
    const key = item.url.toLowerCase();
    return '<label><input type="checkbox" value="'+esc(key)+'"'+(selected.has(key) ? ' checked' : '')+'>'+
      esc(item.title)+(item.state === 'closed' ? '（終了）' : '')+'</label>';
  });
  return '<details class="release-plan-picker"'+(expanded ? ' open' : '')+'><summary>対象リリース '+selected.size+'件</summary>'+
    '<div>'+labels.join('')+'</div></details>';
}

function singleReleaseGroups(model, milestone) {
  const tasks = new Map(model.result.tasks.map(task => [task.key, task]));
  const ordered = model.input.issues.map(issue => tasks.get(issue.key)).filter(Boolean);
  return releaseGoalGroups(milestone, ordered, model.input.issues);
}

// UI selections are scoped to the local project and this session, never written to a snapshot.
export function createReleaseGantt(root, publicationByRelease = new Map()) {
  const selections = new Map();
  let manual, direct = false, currentCard, stopLinks;
  const releasePicker=document.createElement('select');
  releasePicker.setAttribute('aria-label','ガントのリリース');
  releasePicker.className='entry-release';
  releasePicker.hidden=true;
  document.querySelector('.entry-full')?.before(releasePicker);
  function present(active) {
    if (!active) releasePicker.hidden=true;
    document.body.classList.toggle('entry-chart', active);
    if (!active) document.body.classList.remove('entry-expanded');
    const toggle=document.querySelector('.entry-full');
    if (toggle && !active) { toggle.textContent='全画面'; toggle.setAttribute('aria-pressed','false'); }
  }
  function savePosition() {
    if (!direct || !controller || !currentCard) return;
    const key=currentCard.dataset.milestone, selection=selections.get((direct?'chart:':'list:')+projectId);
    const {owner, query, priority, mode, phases, dark, relax, allLines, byOwner}=selection.filters.get(key);
    const fold=selection.folds.get(key);
    const {chart}=controller.capture();
    const position = {
      release:selection.release, source:selection.selectedProjectId,
      task:chart.history.at(-1) ?? currentCard.dataset.returnTask,
      filterX:currentCard.querySelector('.gantt-filters').scrollLeft,
      scale:selection.scales[key], x:chart.scroll, y:window.scrollY,
      parents:[...fold.parents], collapsed:fold.collapsed,
      summary:currentCard.querySelector('.count-head [aria-expanded]')?.ariaExpanded==='true',
      filters:{owner,query,priority,mode,phases:[...phases],dark,relax,allLines,byOwner},
    };
    const storageKey = 'gantt.'+projectId;
    // 仮表示中の絞り込みも復元できるように、前回選んだリリースとは分けておく。
    remember(storageKey, selection.temporary
      ? {...recall(storageKey), pendingManual:position}
      : position);
  }
  window.addEventListener('pagehide',savePosition);
  let controller, mountedRelease, lastKey = '', snapshot, projectId, status = '', statusGantt, visibleStatus;
  const destroy = () => { stopLinks?.(); currentCard=null; controller?.destroy(); controller = null; };
  function draw() {
    const selection = selections.get((direct?'chart:':'list:')+projectId);
    const existingStatus = root.querySelector('.sg-scroll');
    if(visibleStatus && existingStatus) visibleStatus.scroll = existingStatus.scrollLeft;
    const showingStatus = !direct && statusGantt && !selection.status.detailed;
    if(showingStatus && existingStatus && visibleStatus===selection.status){
      root.querySelector('[data-local-github]').innerHTML = typeof status==='function' ? status(true) : status;
      renderStatusGantt(root,statusGantt.config,statusGantt.snapshots,selection.baseDate,selection.status);
      return;
    }
    visibleStatus = null;
    let saved = direct ? recall('gantt.'+projectId) : null;
    const hasManual = Boolean(manual?.data.tasks.length || manual?.data.milestones?.length);
    if (direct) {
      selection.overview = false;
      const open = githubPlan(snapshot)?.releases.filter(m=>m.state==='open' && m.tasks.length) ?? [];
      const initial = open.length === 1 ? open[0].url : !open.length && hasManual ? manualKey : '';
      if (hasManual) open.push({url:manualKey, title:'手動計画'});
      releasePicker.setAttribute('aria-label', hasManual ? 'ガントの表示対象' : 'ガントのリリース');
      // 取得待ちの仮表示は利用者の選択に含めず、取得後に選び直す。
      if (selection.temporary || !open.some(m=>m.url===selection.release)) {
        const restored = open.find(m=>m.url===saved?.release);
        selection.release = restored?.url ?? initial;
        selection.temporary = Boolean(manual?.waiting && !restored && initial === manualKey);
      }
      if (selection.temporary) saved = saved?.pendingManual;
      if (!selection.release) present(false);
      releasePicker.replaceChildren(new Option(hasManual ? '表示対象を選択' : 'リリースを選択',''),...open.map(m=>
        new Option(hasManual && m.url !== manualKey ? 'GitHub · '+m.title : m.title,m.url)));
      releasePicker.firstElementChild.disabled=true;
      releasePicker.value=selection.release;
      releasePicker.hidden=open.length<2;
      releasePicker.onchange=()=>{
        savePosition();
        selection.temporary=false;
        selection.release=releasePicker.value;
        selection.showAll=true;
        present(false);
        draw();
      };
    }
    if (direct && !selection.release) {
      destroy();
      root.innerHTML='<div data-local-github>'+(typeof status==='function' ? status(false) : status)+'</div>'+
        (hasManual ? '<p class="empty-message">手動計画かリリースを選択してください。</p>' : '<p class="empty-message">リリースを選択してください。</p>');
      return;
    }
    const view = selection.overview ? 'plan' : selection.release;
    const previous = mountedRelease === view ? controller?.capture() : null;
    destroy();

    root.innerHTML = '<div data-local-github'+(showingStatus?' data-status-gantt-sources':'')+'>' +
      (typeof status === 'function' ? status(Boolean(showingStatus)) : status) + '</div>';
    if (statusGantt && !direct) {
      root.insertAdjacentHTML('beforeend','<div class="status-gantt-switch" role="group" aria-label="リリースの表示">'+
        '<button class="button" type="button" data-status-view="overview" aria-pressed="'+Boolean(showingStatus)+'">開発とテスト</button>'+
        '<button class="button" type="button" data-status-view="details" aria-pressed="'+!showingStatus+'">リリース一覧・詳細ガント</button></div>');
      root.querySelector('.status-gantt-switch').onclick = event=>{
        const button = event.target.closest('[data-status-view]');
        if(!button || button.getAttribute('aria-pressed')==='true') return;
        selection.status.detailed = button.dataset.statusView==='details';
        draw();
        root.querySelector('.status-gantt-switch [aria-pressed=true]').focus();
      };
      if (showingStatus) {
        renderStatusGantt(root,statusGantt.config,statusGantt.snapshots,selection.baseDate,selection.status);
        visibleStatus=selection.status;
        return;
      }
    }
    const resume = saved && saved.release===selection.release && !previous;
    if (direct && selection.release === manualKey) {
      const model = manualGanttModel(manual.data, selection.baseDate);
      mount({model, milestone:model.milestone, selection, previous, resume, saved, view, releaseTasks:[]});
      return;
    }
    if (!snapshot?.planning) { root.insertAdjacentHTML('beforeend','<p class="empty-message">GitHubの計画情報は未取得です。</p>'); return; }
    const plan = githubPlan(snapshot);
    const milestones = plan.releases;
    if (!milestones.length) { root.insertAdjacentHTML('beforeend','<p class="empty-message">リリース（Milestone）がありません。</p>'); return; }
    const selected = milestones.find(m => m.url === selection.release);
    if (!selected) selection.release = '';
    const releaseKeys = new Set(milestones.map(item => item.url.toLowerCase()));
    selection.planReleases ??= new Set(milestones.filter(item => item.state === 'open').map(item => item.url.toLowerCase()));
    for (const key of selection.planReleases) if (!releaseKeys.has(key)) selection.planReleases.delete(key);
    selection.expandedPending ??= new Set();
    root.insertAdjacentHTML('beforeend','<div class="release-gantt-modes" role="group" aria-label="表示するガント">'+
      '<button type="button" data-mode="release" aria-pressed="'+!selection.overview+'">リリース別</button>'+
      '<button type="button" data-mode="plan" aria-pressed="'+Boolean(selection.overview)+'">計画全体</button></div>');
    const modes = root.querySelector('.release-gantt-modes');
    modes.onclick = event => {
      const button = event.target.closest('button[data-mode]');
      if (!button || button.getAttribute('aria-pressed') === 'true') return;
      selection.overview = button.dataset.mode === 'plan';
      draw();
      root.querySelector('.release-gantt-modes [aria-pressed="true"]').focus();
    };
    if (selection.overview) {
      root.insertAdjacentHTML('beforeend',planPicker(milestones, selection.planReleases, selection.planPickerOpen));
      const picker = root.querySelector('.release-plan-picker');
      picker.ontoggle = () => { if (picker.isConnected) selection.planPickerOpen = picker.open; };
      picker.onchange = event => {
        const { value, checked } = event.target;
        if (checked) selection.planReleases.add(value);
        else selection.planReleases.delete(value);
        selection.planPickerOpen = picker.open;
        // A different set of rows may remove the previous details target.
        destroy();
        draw();
        [...root.querySelectorAll('.release-plan-picker input')].find(input => input.value === value)?.focus();
      };
      if (!selection.planReleases.size) {
        root.insertAdjacentHTML('beforeend','<p class="empty-message">表示するリリースを選択</p>');
        return;
      }
    } else {
      root.insertAdjacentHTML('beforeend', releaseList(plan, snapshot.repositoryUrl, selection.release, selection.expandedPending));
      const list = root.querySelector('.release-list');
      for (const details of list.querySelectorAll('details[data-pending-release]')) details.ontoggle = () => {
        if (!details.isConnected) return;
        if (details.open) selection.expandedPending.add(details.dataset.pendingRelease);
        else selection.expandedPending.delete(details.dataset.pendingRelease);
      };
      list.onclick = event => {
        const button = event.target.closest('button[data-release]');
        if (!button) return;
        if (button.dataset.release === selection.release && !button.hasAttribute('data-show-all')) {
          focusRelease();
          return;
        }
        selection.showAll = button.hasAttribute('data-show-all');
        selection.release = button.dataset.release;
        draw();
        focusRelease();
      };
      if (!selected) return;
      if (selected.state === 'closed') { root.insertAdjacentHTML('beforeend', closedRelease(snapshot, selected)); return; }
    }
    const issues = snapshot.planning.issues;
    const sources = milestoneSources(snapshot.repositoryUrl, issues);
    if (!selection.overview && !issues.some(i => i.childCount === 0 && sources.get(i.number)?.milestoneNumber === selected.number)) {
      root.insertAdjacentHTML('beforeend','<section class="gantt"><h2>'+esc(selected.title)+'</h2><p>作業未登録</p><p>'+(selected.dueOn?'期日 '+esc(selected.dueOn.slice(0,10)):'期日未設定')+'</p></section>'); return;
    }
    const choices = ganttProjects(snapshot);
    if (resume && choices.some(c=>c.id===saved.source) && !selection.selectedProjectId) selection.selectedProjectId=saved.source;
    const selectedProjectId = selection.selectedProjectId === undefined && choices.length === 1
      ? choices[0].id : selection.selectedProjectId;
    const model = releaseGanttModel(snapshot, {...selection, selectedProjectId});
    if ((!direct && !selection.overview) || choices.length > 1 || (!model.result && choices.length === 1)) {
      root.insertAdjacentHTML('beforeend','<label class="gantt-source">計算に使うProject <select aria-label="計算に使うProject"><option value="">選択してください</option>'+choices.map(p=>'<option value="'+esc(p.id)+'"'+(p.id===model.selectedProjectId?' selected':'')+'>'+esc(p.title)+'</option>').join('')+'</select></label>');
      const picker = root.querySelector('[aria-label="計算に使うProject"]');
      picker.onchange = () => {
        selection.selectedProjectId = picker.value || null;
        draw();
        focusRelease();
      };
    }
    if (!model.result) { if (!choices.length) root.insertAdjacentHTML('beforeend','<p class="empty-message">Projectの計画情報を取得してください。</p>'); return; }
    const overview = selection.overview ? releasePlanGantt(snapshot, model, selection.planReleases) : null;
    if (overview && !overview.groups.length) {
      root.insertAdjacentHTML('beforeend','<p class="empty-message">選んだリリースに作業の登録なし</p>');
      return;
    }
    const milestone = overview?.milestone ?? model.result.milestones.find(m => m.key === selected.url.toLowerCase());
    if (!milestone) {
      root.insertAdjacentHTML('beforeend','<p class="empty-message">日程を計算できません。</p>');
      return;
    }
    const summaries = overview ? [] : releaseSummaries(snapshot,selection.baseDate);

    const summary = summaries.find(s => s.number === selected?.number);
    const releaseTasks = overview ? plan.tasks : selected.tasks;
    mount({model, milestone, selection, previous, resume, saved, view, releaseTasks, overview, selected, summary});
  }
  function mount({model, milestone, selection, previous, resume, saved, view, releaseTasks, overview, selected, summary}) {
    const card = document.createElement('section'); card.className = 'gantt'; card.dataset.milestone = milestone.key;
    card.setAttribute('aria-label', overview || milestone.manual ? milestone.title : selected.title);
    card.innerHTML = '<div class="gantt-filters"></div><div class="gantt-chart-view"></div>';
    root.append(card);
    if (summary?.attention) card.insertAdjacentHTML('beforeend','<button class="text-button" data-view-go="attention">要対応 '+summary.attention+'件'+(summary.overdue?'（期限切れ '+summary.overdue+'件）':'')+' →</button>');
    if (!selection.folds.has(milestone.key)) selection.folds.set(milestone.key, { collapsed:false, parents:new Set(), known:new Set() });
    const groups = overview?.groups ?? singleReleaseGroups(model, milestone);
    const fold = selection.folds.get(milestone.key);
    for (const group of groups) {
      if (!fold.known.has(group.key)) { fold.known.add(group.key); fold.parents.add(group.key); }
    }
    if (direct && !selection.filters.has(milestone.key)) {
      if (resume && Array.isArray(saved.filters?.phases) && Array.isArray(saved.parents)) {
        const f = saved.filters;
        selection.filters.set(milestone.key, {
          query:typeof f.query==='string'?f.query:'', owner:f.owner===null || typeof f.owner==='string'?f.owner:undefined,
          priority:typeof f.priority==='string'?f.priority:undefined,
          mode:['risk','test','route'].includes(f.mode)?f.mode:'all', phases:new Set(f.phases),
          byOwner:!!f.byOwner, dark:!!f.dark, relax:!!f.relax, allLines:!!f.allLines,
        });
        fold.parents=new Set(saved.parents.filter(key=>fold.known.has(key)));
        fold.collapsed=!!saved.collapsed;
        if (['day','week','month'].includes(saved.scale)) selection.scales[milestone.key]=saved.scale;
      } else selection.showAll=true;
    }
    if (!overview && selection.showAll && groups.length) {
      fold.parents.clear();
      fold.collapsed = false;
      const dark = selection.filters.get(milestone.key)?.dark;
      selection.filters.set(milestone.key, { dark });
      selection.scales[milestone.key] ??= 'week';
      selection.showAll = false;
    }
    const chartOptions = {
      editMilestones: Boolean(milestone.manual), editTeam: manual?.editTeam,
      publication: overview || milestone.manual ? undefined : publicationDates(publicationByRelease.get(selected.url)),
      arrowId:'gantt-arrow-'+(overview ? 'plan' : selected?.number ?? manualKey), releaseSummary:summary, groups, fold, plan:overview, allAcceptancePending:!overview && releaseTaskCounts(releaseTasks).allPending, tasksByKey:new Map(releaseTasks.map(task => [task.item.url.toLowerCase(),task])),
      scale:selection.scales[milestone.key], onScale:scale=>{ chartOptions.scale = scale; selection.scales[milestone.key] = scale; },
      onSourceProject:(key,id)=>{ selection.sourceProjectIds[key] = id || null; draw(); } };
    if (!selection.filters.has(milestone.key)) selection.filters.set(milestone.key, {});
    if (direct) {
      present(groups.length>0);
      releasePicker.hidden=releasePicker.options.length<3;
    }
    controller = mountFilteredGantt(card.querySelector('.gantt-chart-view'), model.input, model.result, milestone, chartOptions, {
      host: card.querySelector('.gantt-filters'), selection: selection.filters.get(milestone.key),
    });
    addGanttExport(card, model.input, model.result, milestone, chartOptions);
    mountedRelease = view;
    if (previous) controller.restore(previous);
    if (direct && groups.length) {
      currentCard=card;
      if (!((resume || previous) && saved?.summary)) card.querySelector('.count-head [aria-expanded="true"]')?.click();
      if (resume) {
        const state=controller.capture();
        card.querySelector('.gantt-filters').scrollLeft=Number(saved.filterX)||0;
        state.chart.scroll=Number(saved.x)||0;
        controller.restore(state);
        requestAnimationFrame(()=>{
          if (currentCard!==card) return;
          window.scrollTo(0,Number(saved.y)||0);
          const task=[...card.querySelectorAll('button[data-task]')].find(b=>b.dataset.task===saved.task);
          if (task) {
            task.focus({preventScroll:true});
            task.classList.add('entry-return');
            task.addEventListener('blur',()=>task.classList.remove('entry-return'),{once:true});
          }
        });
      }
      card.addEventListener('focusin',event=>{
        const key=event.target.closest('[data-task]')?.dataset.task;
        if (key) card.dataset.returnTask=key;
      });
      if (!milestone.manual) stopLinks=bindTestLinks(card,()=>controller.capture().chart.history.at(-1));
    }
  }
  function focusRelease() {
    const chart = root.querySelector('.gantt-wide');
    const entry = chart?.querySelector('.wide-theme') ?? chart?.querySelector('.wide-fold');
    if (entry) {
      entry.focus({ preventScroll: true });
      chart.scrollIntoView({ block: 'start' });
    } else {
      (root.querySelector('.gantt-source select') ?? root.querySelector('.release-choose[aria-pressed="true"]'))?.focus();
    }
  }
  return {
    savePosition,
    update(nextSnapshot, nextProjectId, visible, localStatus = '', nextStatusGantt = null, nextDirect = false, nextManual = null) {
      // 呼出側でパネルを隠す前に位置を記録する。
      if (!visible || nextProjectId!==projectId || direct!==nextDirect) {
        destroy(); lastKey=''; present(false);
      }
      direct = nextDirect;
      const slot = nextDirect ? 'chart:'+nextProjectId : 'list:'+nextProjectId;
      if (!visible) { destroy(); lastKey=''; return; }
      const date = todayInTokyo();
      const nextKey = JSON.stringify([nextProjectId,date,nextSnapshot,nextStatusGantt,nextManual]);
      manual = nextManual;
      if (projectId !== nextProjectId) { destroy(); lastKey = ''; }
      snapshot = nextSnapshot; projectId = nextProjectId; status = localStatus; statusGantt = nextStatusGantt;
      if(!selections.has(slot)) selections.set(slot,{release:'',sourceProjectIds:{},scales:{},folds:new Map(),filters:new Map(),baseDate:date,status:{detailed:false,expanded:new Set(),scroll:null}});
      selections.get((direct?'chart:':'list:')+projectId).baseDate = date;
      if(nextKey !== lastKey) {
        if (direct && currentCard) savePosition();
        const releaseFocus = root.contains(document.activeElement) && document.activeElement.dataset.release;
        lastKey = nextKey;
        draw();
        // 更新で日程が計算できなくなっても、通常の操作部へ戻れるようにする。
        if (direct && !currentCard) {
          present(false);
          releasePicker.hidden=releasePicker.options.length<3;
        }
        if (releaseFocus) {
          const buttons = [...root.querySelectorAll('button[data-release]')];
          (buttons.find(button => button.dataset.release === releaseFocus) || buttons[0])?.focus();
        }
      }
      else controller?.redraw();
    },
    destroy,
  };
}
