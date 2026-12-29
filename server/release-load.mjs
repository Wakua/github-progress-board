import {createHash} from 'node:crypto';
import {TestStoreError} from './test-errors.mjs';
import {estimatedWork,roles} from '../dist/bugs/release-load-model.mjs';

const fail = ()=>{ throw new TestStoreError(400,'invalid_release_load'); };
function keys(value,list) {
  if (!value || Array.isArray(value) || Object.keys(value).sort().join(',')!==list) fail();
}
function points(value) {
  if (value !== null && (!Number.isFinite(value) || value < 0 || !Number.isSafeInteger(Math.floor(value)) ||
      Number(value.toFixed(6)) !== value)) fail();
  return value;
}
function normalize(input,snapshot) {
  // revision は順序を含む全作業キーに対応する。版・ビルド名を各行で再送しない。
  // 更新前の画面から届くキー付きの形式も受け付ける。
  if (Array.isArray(input?.taskPoints)) {
    keys(input,'people,revision,taskPoints');
    if (input.revision !== snapshot.revision) throw new TestStoreError(409,'load_conflict');
    if (input.taskPoints.length !== snapshot.tasks.length) fail();
    input={revision:input.revision,people:input.people,
      tasks:snapshot.tasks.map(({key},i)=>({key,points:input.taskPoints[i]}))};
  }
  keys(input,'people,revision,tasks');
  if (input.revision !== snapshot.revision) throw new TestStoreError(409,'load_conflict');
  if (!Array.isArray(input.tasks) || !Array.isArray(input.people) ||
      snapshot.tasks.length !== input.tasks.length) fail();
  const allowed = new Set(snapshot.tasks.map(task=>task.key));
  const tasks = input.tasks.map(task=>{
    keys(task,'key,points');
    if (!allowed.delete(task.key)) fail();
    return {key:task.key,points:points(task.points)};
  });
  const names = new Set();
  const people = input.people.map(person=>{
    keys(person,'available,name,other,role');
    const {name,role,available,other} = person;
    if (typeof name!=='string' || !name || name.length>100 || name.trim()!==name ||
        /[\0\r\n]/.test(name) || names.has(name) || !(role===null || roles.includes(role))) fail();
    if (!snapshot.publishAt && (available!==null || other!==null)) fail();
    names.add(name);
    return {name,role,available:points(available),other:points(other)};
  });
  return {tasks,people};
}

// 公開予定を変更したら、異なる期間の引受可能ptを流用しない。残ptは作業ごとに保つ。
function snapshot(db,scope,items,period) {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='release_load'").get();
  const read = exists && db.prepare('SELECT value,revision FROM release_load WHERE id=?');
  const group = read?.get(period);
  const people = group ? JSON.parse(group.value) : [];
  const publishAt = items.find(x=>x.stage==='publish').at;
  const revisions = [scope,period,group?.revision ?? 0];
  const tasks = estimatedWork(items).map(item=>{
    const row = read?.get(item.key);
    revisions.push([item.key,item.revision,row?.revision ?? 0]);
    return {...item,points:row ? JSON.parse(row.value) : null};
  });
  const revision = createHash('sha256').update(JSON.stringify(revisions)).digest('hex');
  return {scope,publishAt,revision,tasks,people};
}

// 呼び出し側が公開条件と最新の予定を照合したトランザクション内で処理する。
export function releaseLoad(db,scope,items,input) {
  const publish = items.find(x=>x.stage==='publish');
  const period = JSON.stringify(['capacity',publish.key,publish.revision]);
  const current = snapshot(db,scope,items,period);
  if (input===undefined) return current;
  const {tasks,people} = normalize(input,current);
  db.exec('CREATE TABLE IF NOT EXISTS release_load(id TEXT PRIMARY KEY, value TEXT NOT NULL, revision INTEGER NOT NULL) STRICT');
  const write = db.prepare('INSERT INTO release_load(id,value,revision) VALUES(?,?,1) '+
    'ON CONFLICT(id) DO UPDATE SET revision=revision+1,value=excluded.value WHERE value<>excluded.value');
  write.run(period,JSON.stringify(people));
  const old = new Map(current.tasks.map(item=>[item.key,item.points]));
  for (const {key,points} of tasks) if (old.get(key)!==points) write.run(key,JSON.stringify(points));
  return snapshot(db,scope,items,period);
}
