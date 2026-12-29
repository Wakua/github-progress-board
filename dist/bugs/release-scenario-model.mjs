import {compareDeadline} from './release-deadline.mjs';
import {compareLoad} from './release-load-model.mjs';

// 表示時に読み取った予定を基準にする。担当の変更だけでは時刻を動かさない。
export function scenario(items,data,byId,changes=new Map()) {
  const points = new Map(data.tasks.map(task=>[task.key,task.points]));
  const rows = items.map(item=>{
    const change = item.stage==='publish' ? null : changes.get(item.key);
    return {...item,points:points.get(item.key),
      assignee:change ? change.assignee : item.assignee,at:change ? change.at : item.at};
  });
  const deadline = compareDeadline(rows,byId);
  const load = compareLoad(rows,data.people,data.publishAt);
  const people = new Map(load.members.map(member=>[member.name,member]));
  const deliveries = new Map(rows.filter(row=>row.stage==='provide').map(row=>[row.reportId,row]));
  const constraints = new Map();
  for (const row of rows) {
    if (row.stage==='publish') continue;
    const notes = [];
    const member = people.get(row.assignee);
    const role = row.stage==='retest'?'テスト':'開発';
    if (!row.assignee) notes.push('担当未定');
    else if (!member?.role) notes.push('役割未入力');
    else if (member.role!==role && member.role!=='兼任') notes.push('割当不可（'+role+'の役割が必要）');
    if (!row.at) notes.push('見込み未入力');
    if (deadline.reversed.has(row.key)) notes.push(row.stage==='retest'?'提供前の再テスト':'修正前の提供');
    if (row.stage==='retest') {
      const waiting = row.reportIds.map(id=>deliveries.get(id)).filter(Boolean);
      if (waiting.length) {
        const latest = waiting.some(x=>!x.at) ? null : waiting.map(x=>x.at).sort().at(-1);
        notes.push('提供待ち '+(latest ? latest.replace('T',' ') : '見込み未入力'));
      }
    }
    constraints.set(row.key,notes);
  }
  const unfit = [...constraints.values()].filter(notes=>notes.some(note=>note.startsWith('割当不可'))).length;
  return {rows,deadline,load,constraints,unfit};
}
