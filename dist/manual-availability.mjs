import { taskOwner, taskTiming, todayInTokyo } from './engine.mjs';

export const activityNames = { working:'作業中', free:'空き', waiting:'確認待ち', unknown:'不明' };

export function participants(task) {
  return [taskOwner(task), ...(task.coOwners ?? [])].filter(Boolean);
}

export function setCoOwners(task, names) {
  if (!Array.isArray(names) || names.some(name => typeof name !== 'string' || !name.trim() || name.trim().length > 60 || /[\r\n]/.test(name))) {
    throw new Error('共同担当は1人ずつ60文字以内で入力してください。');
  }
  if (names.length) task.coOwners = names.map(name => name.trim());
  else delete task.coOwners;
  validateTeam(task);
}

function validateTeam(task) {
  if (task.coOwners === undefined) return;
  if (!Array.isArray(task.coOwners) || task.coOwners.some(name =>
    typeof name !== 'string' || !name || name.length > 60 || name !== name.trim() || /[\r\n]/.test(name))) {
    throw new Error('共同担当を確認してください。');
  }
  if (task.coOwners.length && !taskOwner(task)) throw new Error('共同担当を登録するには主担当を指定してください。');
  const team = participants(task);
  if (new Set(team).size !== team.length) throw new Error('同じ担当者が複数回指定されています。');
}

function assigned(data, owner) {
  return data.tasks.filter(task => participants(task).includes(owner));
}

function checkEntry(data, {owner, state, taskId}, reading = false) {
  if (typeof owner !== 'string' || !Object.hasOwn(activityNames,state) || typeof state !== 'string') {
    throw new Error('担当者と稼働の状態を確認してください。');
  }
  const tasks = assigned(data,owner);
  const needsTask = state === 'working' || state === 'waiting';
  if (!needsTask && taskId != null) throw new Error('空き・不明には作業を指定できません。');
  if (needsTask && (typeof taskId !== 'string' || !taskId)) throw new Error('担当している未完了の作業を選んでください。');
  if (!tasks.length) {
    if (reading) return false;
    throw new Error('この計画の担当者を選んでください。');
  }
  if (needsTask && !tasks.some(t=>t.id===taskId && t.status!=='done')) {
    if (reading) return false;
    throw new Error('担当している未完了の作業を選んでください。');
  }
  if (state === 'free' && tasks.some(t=>t.status==='active' || t.status==='review')) {
    if (reading) return false;
    throw new Error('作業中・確認待ちの作業が残っています。先に作業の状態を確認してください。');
  }
  return true;
}

export function recordActivity(data, {owner,state,taskId=null}) {
  checkEntry(data,{owner,state,taskId});
  const entries = (data.activities ?? []).filter(entry=>entry.owner!==owner);
  entries.push({owner,state,taskId,recordedAt:new Date().toISOString()});
  data.activities = entries;
  return owner;
}

export const intakeNames = { yes:'可', no:'不可', check:'要確認' };

function intakeStamp(data, owner) {
  // 旧版からの更新でも、主担当と共同担当の交替や日程の変更を検出する。
  return JSON.stringify(assigned(data,owner).map(task=>{
    const period = data.iterations.find(i=>i.id===task.iterationId);
    return [task.id,taskOwner(task)===owner,task.status,task.iterationId,period?.startDate,period?.durationDays];
  }).sort(([a],[b])=>a<b?-1:a>b?1:0));
}

export function recordIntake(data, {owner,state}) {
  if (typeof owner!=='string' || !assigned(data,owner).length) throw new Error('この計画の担当者を選んでください。');
  if (typeof state!=='string' || !Object.hasOwn(intakeNames,state)) throw new Error('新規依頼の可否を確認してください。');
  const entries = (data.intake ?? []).filter(entry=>entry.owner!==owner);
  entries.push({owner,state,recordedAt:new Date().toISOString(),stamp:intakeStamp(data,owner)});
  data.intake = entries;
  return owner;
}

export function invalidateIntake(data) {
  if (!data.intake) return;
  data.intake = data.intake.filter(entry=>entry.stamp===intakeStamp(data,entry.owner));
  if (!data.intake.length) delete data.intake;
}

function intakeFor(data,owner,today) {
  const entry = data.intake?.find(item=>item.owner===owner);
  if (entry && todayInTokyo(new Date(entry.recordedAt))===today && entry.stamp===intakeStamp(data,owner)) {
    return {state:entry.state,recordedAt:entry.recordedAt};
  }
  return {state:'check',recordedAt:null};
}

export function validateAvailability(data, reading = false) {
  for (const task of data.tasks) {
    try { validateTeam(task); }
    catch (error) { throw new Error(error.message,{cause:{taskIds:[task.id],fields:['owner','coOwners']}}); }
  }
  if (data.intake !== undefined) {
    if (!Array.isArray(data.intake)) throw new Error('新規依頼の記録を確認してください。');
    const owners = new Set();
    for (const record of data.intake) {
      if (!record || typeof record.owner!=='string' || !record.owner || owners.has(record.owner) ||
          typeof record.state!=='string' || !Object.hasOwn(intakeNames,record.state) ||
          typeof record.stamp!=='string' || typeof record.recordedAt!=='string' ||
          !Number.isFinite(Date.parse(record.recordedAt))) throw new Error('新規依頼の記録を確認してください。');
      owners.add(record.owner);
    }
    if (reading) invalidateIntake(data);
  }
  if (data.activities === undefined) return;
  if (!Array.isArray(data.activities)) throw new Error('稼働の記録を確認してください。');
  const seen = new Set();
  const current = data.activities.filter(entry=>{
    if (!entry || seen.has(entry.owner) || typeof entry.recordedAt !== 'string' ||
        !Number.isFinite(Date.parse(entry.recordedAt))) throw new Error('稼働の記録を確認してください。');
    seen.add(entry.owner);
    return checkEntry(data,entry,reading);
  });
  // 旧版のタブが作業だけを変更した場合も、保存原文に触れず現在の計画を開く。
  if (reading && current.length !== data.activities.length) {
    if (current.length) data.activities = current;
    else delete data.activities;
  }
}

// A plan edit cannot make an earlier declaration of availability valid again.
export function assignmentStamp(data,owner) {
  return JSON.stringify(assigned(data,owner).map(t=>[t.id,t.status,t.iterationId,
    data.iterations.find(i=>i.id===t.iterationId)?.startDate,
    data.iterations.find(i=>i.id===t.iterationId)?.durationDays]));
}

export function availability(data, today=todayInTokyo()) {
  const people = new Map();
  for (const task of data.tasks) for (const name of participants(task)) {
    if (!people.has(name)) people.set(name,[]);
    people.get(name).push(task);
  }
  return [...people].map(([owner,tasks])=>{
    const intake = intakeFor(data,owner,today);
    const entry = data.activities?.find(a=>a.owner===owner);
    if (entry && todayInTokyo(new Date(entry.recordedAt))===today) {
      return {owner,intake,state:entry.state,taskIds:entry.taskId ? [entry.taskId] : [],recordedAt:entry.recordedAt};
    }
    const working = tasks.filter(t=>t.status==='active');
    const waiting = tasks.filter(t=>t.status==='review');
    return {owner,intake,state:working.length?'working':waiting.length?'waiting':'unknown',
      taskIds:(working.length ? working : waiting).map(t=>t.id),recordedAt:null};
  });
}

// Compare inclusive calendar dates, even when two different iterations touch on the same day.
export function assignmentWarnings(data) {
  const warnings = [], calendars = new Map();
  for (const task of data.tasks) {
    if (task.status === 'done') continue;
    const {startDate:start,endDate:end} = taskTiming(data,task);
    for (const owner of new Set(participants(task))) {
      if (!start || !end) {
        warnings.push({owner,taskIds:[task.id],reason:'undated'});
        continue;
      }
      if (!calendars.has(owner)) calendars.set(owner,[]);
      const periods = calendars.get(owner);
      for (const other of periods) {
        if (start>other.end || end<other.start) continue;
        warnings.push({owner,taskIds:[other.id,task.id],reason:'overlap',
          start:start>other.start?start:other.start,end:end<other.end?end:other.end});
      }
      periods.push({id:task.id,start,end});
    }
  }
  return warnings;
}
