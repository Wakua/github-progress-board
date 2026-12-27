import {scenario} from './release-scenario-model.mjs';

function node(tag,text,cls) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}
const time = value=>value ? value.replace('T',' ') : '見込み未入力';
const stages = {fix:'修正',provide:'提供',retest:'再テスト'};

function balance(member) {
  if (!member) return '余力不明';
  if (member.excess!=null) return '過負荷 '+(member.remaining.missing || member.other==null?'少なくとも':'')+member.excess+'pt';
  return member.margin==null?'余力不明':'余力 '+member.margin+'pt';
}

function timing(result) {
  const text = result.deadline.decision;
  return result.unfit ? '割当不可 '+result.unfit+'件 · '+text : text;
}

function line(name,before,after) {
  const row = node('div',null,'scenario-line');
  row.append(node('b',name),node('span',before),node('strong',after));
  return row;
}

function choices(row,byId) {
  const report = byId.get(row.reportId);
  const title = row.reportId ? [(report?.github?.number ? '#'+report.github.number : row.reportId),report?.title].filter(Boolean).join(' ') :
    [row.caseId,row.caseTitle,row.condition || row.envId].join(' · ');
  return (row.initialRun ? '実施' : stages[row.stage])+'　'+(report?.rank ? report.rank+' · ' : '')+title+
    (row.points==null ? row.stage==='provide'?'':' · 残pt不明' : ' · '+row.points+'pt');
}

export function openScenario(root,items,data,byId,selectedKey) {
  const before = scenario(items,data,byId);
  const tasks = before.rows.filter(row=>row.stage!=='publish');
  if (!tasks.length) return;
  const changes = new Map();
  const names = new Map(before.load.members.map(m=>[m.name,m]));
  for (const row of tasks) if (row.assignee && !names.has(row.assignee)) names.set(row.assignee,null);
  const dialog = node('dialog',null,'scenario-dialog');
  dialog.setAttribute('aria-label','担当の試算');
  const head = node('div',null,'scenario-head');
  const cancel = node('button','試算を取り消す','quiet');
  cancel.type = 'button';
  cancel.onclick = ()=>dialog.close();
  head.append(node('h3','担当の試算'),cancel);
  const target = node('select');
  target.setAttribute('aria-label','試算する作業');
  const original = node('div',null,'scenario-original');
  const fields = node('div',null,'scenario-fields');
  const who = node('label','仮の担当');
  const when = node('label','仮の完了見込み（日本時間）');
  const person = node('select');
  person.append(new Option('担当未定',''));
  for (const [name,m] of names) person.append(new Option(name+'（'+(m?.role || '役割未入力')+'）',name));
  const at = node('input');
  at.type = 'datetime-local';
  at.min = '1000-01-01T00:00';
  at.max = '9999-12-31T23:59';
  who.append(person);
  when.append(at);
  fields.append(who,when);
  const notes = node('div',null,'scenario-notes');
  const comparison = node('div',null,'scenario-result');
  comparison.setAttribute('aria-live','polite');
  const scope = node('div',data.scope.candidateBuild+' · 公開予定 '+(data.publishAt?time(data.publishAt):'未入力'));
  dialog.append(head,scope,target,original,fields,notes,comparison);
  root.append(dialog);
  tasks.forEach((row,i)=>target.append(new Option(choices(row,byId),String(i))));
  if(selectedKey)target.selectedIndex=Math.max(0,tasks.findIndex(row=>row.key===selectedKey));
  function render() {
    const after = scenario(items,data,byId,changes);
    const selected = tasks[target.selectedIndex];
    const issues = after.constraints.get(selected.key);
    const delta = after.deadline.comparisons.get(selected.key)?.delta;
    notes.textContent = [...issues,delta].filter(Boolean).join(' · ');
    comparison.replaceChildren(line('比較','現在','試算後'),
      line('日程',timing(before),timing(after)));
    const updated = new Map(after.load.members.map(m=>[m.name,m]));
    for (const [name,m] of names) comparison.append(line(name,balance(m),balance(updated.get(name))));
    for (const [i,row] of tasks.entries()) {
      const changed = changes.get(row.key);
      const name = choices(row,byId);
      target.options[i].textContent = (changed?'変更中 · ':'')+name;
      if (!changed) continue;
      const from = (row.assignee||'担当未定')+' · '+time(row.at);
      const to = [(changed.assignee||'担当未定'),time(changed.at),...after.constraints.get(row.key)].join(' · ');
      comparison.append(line(name,from,to));
    }
  }
  function show() {
    const row = tasks[target.selectedIndex];
    original.textContent = '現在　'+(row.assignee||'担当未定')+' · '+time(row.at);
    const value = changes.get(row.key) ?? row;
    person.value = value.assignee ?? '';
    at.value = value.at ?? '';
    render();
  }
  function update() {
    const row = tasks[target.selectedIndex];
    const assignee = person.value || null;
    const value = at.validity.valid && at.value ? at.value : null;
    if (row.assignee===assignee && row.at===value) changes.delete(row.key);
    else changes.set(row.key,{assignee,at:value});
    render();
  }
  target.onchange = show;
  person.onchange = at.oninput = update;
  dialog.onclose = ()=>dialog.remove();
  show();
  dialog.showModal();
  target.focus();
  // 根拠が変わった場合も、開いた画面から取り消して一覧へ戻れるようにする。
  return ()=>{
    if (!dialog.open) return;
    notes.textContent = '報告か予定が変わりました。試算を取り消して一覧を再取得してください。';
    dialog.replaceChildren(head,notes);
    cancel.focus();
  };
}
