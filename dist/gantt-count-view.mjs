import { buildCountSummary, DEFAULT_RATES, validRates } from './gantt-count-model.mjs';

const key = 'gantt.status-rates.v1';
const labels = { review:'確認待ち', active:'作業中', blocked:'止まっている', todo:'未着手', unknown:'状態未確認', done:'完了' };
function loadRates() {
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (validRates(saved)) return saved;
  } catch { /* Storage is optional. */ }
  return DEFAULT_RATES;
}

function element(tag, text, name) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (name) node.className = name;
  return node;
}

function editRates(panel, rates, apply) {
  const dialog = element('dialog', null, 'count-settings');
  dialog.setAttribute('aria-label','Status別の進捗率');
  const form = element('form');
  form.append(element('strong','進捗率が未入力の作業'));
  const fields = {};
  for (const status of Object.keys(DEFAULT_RATES)) {
    const label = element('label',status);
    const field = fields[status] = element('input');
    Object.assign(field, { type:'number', value:rates[status], required:true, min:0, max:100, step:1 });
    label.append(field,'%');
    form.append(label);
  }
  const reset = element('button','既定値');
  const cancel = element('button','取消');
  reset.type = cancel.type = 'button';
  reset.onclick = () => {
    for (const status of Object.keys(fields)) fields[status].value = DEFAULT_RATES[status];
  };
  cancel.onclick = () => dialog.close();
  const actions = element('div');
  actions.append(reset,cancel,element('button','このブラウザに保存'));
  form.append(actions);
  form.onsubmit = event => {
    event.preventDefault();
    const next = Object.fromEntries(Object.entries(fields).map(([name, field]) => [name,field.valueAsNumber]));
    if (!validRates(next)) return;
    let saved = false;
    try { localStorage.setItem(key,JSON.stringify(next)); saved = true; } catch { /* Only use this view. */ }
    dialog.close();
    apply(next,saved);
  };
  dialog.append(form);
  dialog.onclose = () => dialog.remove();
  panel.append(dialog);
  dialog.showModal();
}

function dateLabel(date, base) {
  if (!date) return '未設定';
  return (date.startsWith(base.slice(0,4)) ? date.slice(5) : date).replaceAll('-','/');
}

function forecast(summary, base, due) {
  const { predicted, recent, total, done } = summary;
  const late = due && predicted && predicted > due;
  const line = element('span',null,'count-forecast');
  const reason = total && total === done ? '完了' : '予測保留';
  const prediction = element('b', predicted ? '予測 '+dateLabel(predicted,base) : reason);
  line.title = '直近14日で終了 '+recent+'件'+(recent<3?'（3件から予測）':'・'+summary.rate+'件／平日');
  line.append(element('span','期日 '+dateLabel(due,base)),prediction);
  if (late) {
    const days = (a,b) => (Date.parse(b)-Date.parse(a))/86400000;
    const stripe = element('span',null,'count-hatch');
    const over = days(due,predicted);
    stripe.style.setProperty('--late',Math.min(100,100*over/days(base,predicted))+'%');
    prediction.append(' 超過');
    line.append(stripe);
    line.title += '・期日超過 '+over+'日';
  }
  return line;
}

function priorityGroup(group) {
  const details = element('details');
  const head = element('summary');
  const { priority, counts, percent, rows, done, total } = group;
  head.title = priority+'の作業を状態順に表示';
  const meter = element('span', null,'count-meter');
  meter.style.setProperty('--fill',(percent ?? 0)+'%');
  head.append(element('strong',priority),meter,element('b',percent === null ? '—' : percent+'%'),
    element('span','完了 '+done+'/'+total));
  for (const state of ['review','active','todo']) {
    const item = element('span',labels[state]+' ');
    item.append(element('b',counts[state]));
    head.append(item);
  }
  const rest = [counts.blocked && '止まっている '+counts.blocked, counts.unknown && '状態未確認 '+counts.unknown].filter(Boolean);
  if (rest.length) head.append(element('span',rest.join('・'),'count-other'));
  details.append(head);
  details.ontoggle = () => {
    if (!details.open || details.childElementCount > 1) return;
    const list = element('div',null,'count-list');
    if (!rows.length) list.append(element('span','該当なし'));
    for (const row of rows) {
      const line = element('div');
      const title = element(row.url ? 'a':'span','#'+row.number+' '+row.title);
      if (row.url) Object.assign(title,{href:row.url, target:'_blank',rel:'noopener noreferrer'});
      title.title = title.textContent;
      line.append(element('span',labels[row.state]),title);
      list.append(line);
    }
    details.append(list);
  };
  return details;
}

export function mountCountSummary(host, input, milestone, options, selection, update) {
  const snapshot = options.countSummary;
  const rates = snapshot ? DEFAULT_RATES : loadRates();
  const panel = element('section',null,'count-panel');
  panel.setAttribute('aria-label','全作業の進捗');
  const head = element('div',null,'count-head');
  const summary = options.countSummary = snapshot ?? buildCountSummary(input,milestone,options.tasksByKey,rates);
  const rows = summary.groups.flatMap(group => group.rows);
  options.countRows = new Map(rows.map(row => [row.key,row]));
  const toggle = element('button','開発完了率 '+(summary.percent === null ? '—' : summary.percent+'%'));
  toggle.type = 'button';
  toggle.title = '完了 '+summary.done+' / '+summary.total+'件・優先度別の表示切替';
  toggle.setAttribute('aria-expanded','true');
  const groups = element('div',null,'count-groups');
  toggle.onclick = () => {
    groups.hidden = !groups.hidden;
    toggle.setAttribute('aria-expanded',String(!groups.hidden));
  };
  head.append(toggle,element('span',summary.done+' / '+summary.total+'件','count-total'),
    forecast(summary,input.baseDate,milestone.dueDate));
  if (!snapshot) {
    const edit = element('button','換算');
    edit.type = 'button';
    edit.title = 'Status別の進捗率を変更';
    edit.onclick = () => editRates(panel,options.countRates, (next,saved) => {
      options.countRates = next;
      for (const row of rows) if (row.inferred) row.progress = next[row.status];
      edit.textContent = saved ? '換算' : '換算（未保存）';
      update();
    });
    options.countRates = rates;
    head.append(edit);
  }
  options.onPriority = (value,taskKey) => {
    selection.priority = selection.priority === value ? undefined : value;
    update();
    const card = host.closest('.gantt');
    const task = [...card.querySelectorAll('.task-button')].find(button => button.dataset.task === taskKey);
    const target = task?.previousElementSibling;
    if (target?.getClientRects().length) target.focus();
    else host.querySelector('[data-f=all]').focus();
  };
  groups.append(...summary.groups.map(priorityGroup));
  panel.append(head,groups);
  host.before(panel);
}
