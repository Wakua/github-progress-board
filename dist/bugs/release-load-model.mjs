export const roles = ['開発','テスト','兼任'];

// 公開時刻と修正版の提供は日程の情報。修正と再テストの残量だけを集計する。
export function estimatedWork(items) {
  const unique = new Map();
  for (const item of items) {
    if (item.stage === 'fix' || item.stage === 'retest') unique.set(item.key,item);
  }
  return [...unique.values()];
}

const round = n=>Number(n.toFixed(6));
function sum(tasks) {
  const missing = tasks.filter(task=>task.points == null).length;
  const known = round(tasks.reduce((value,task)=>value+(task.points ?? 0),0));
  return {known,missing,total:missing ? null : known};
}

// 休暇は引受可能ptに反映済み。既存割当は今回の修正・再テストを除いた分だけ。
export function compareLoad(tasks,people,publishAt) {
  const work = estimatedWork(tasks);
  const groups = new Map(people.map(person=>[person.name,{...person,tasks:[]}]));
  const unassigned = [];
  for (const task of work) {
    const name = task.assignee;
    if (!name) { unassigned.push(task); continue; }
    if (!groups.has(name)) groups.set(name,{name,role:null,available:null,other:null,tasks:[]});
    groups.get(name).tasks.push(task);
  }
  const members = [...groups.values()].map(person=>{
    const {role,available,other,tasks} = person;
    const remaining = sum(tasks);
    const mismatch = !!role && role !== '兼任' &&
      tasks.some(task=>role !== (task.stage==='fix'?'開発':'テスト'));
    const capacity = publishAt && available != null && other != null ? round(available-other) : null;
    const balance = capacity == null ? null : round(capacity-remaining.known);
    const minimum = publishAt && available != null ? round(remaining.known+(other ?? 0)-available) : null;
    const excess = minimum > 0 ? minimum : null;
    const margin = balance == null || excess || remaining.missing || mismatch || !role ? null : balance;
    return {...person,remaining,mismatch,capacity,margin,excess};
  });
  return {members,unassigned,remaining:sum(work),over:members.filter(m=>m.excess != null).length,
    unknown:members.filter(m=>!m.role || m.mismatch || m.remaining.missing || m.capacity == null).length};
}
