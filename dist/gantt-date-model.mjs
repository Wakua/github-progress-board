import { publicationDates } from './gantt-calendar.mjs';

const choices = ['確定', '仮置き', '不明'];

export function validateDateNote(note) {
  if (!note || !(note.date === null || (typeof note.date === 'string' && note.date &&
      publicationDates({ planned:note.date }).planned === note.date)) ||
      !choices.includes(note.certainty) || typeof note.reason !== 'string' || note.reason.length > 500) {
    throw new Error('日付・確からしさ・根拠を確認してください。');
  }
  return { date:note.date, certainty:note.date ? note.certainty : '不明', reason:note.reason };
}

// The storage key also includes the local project: two local plans may read the same repository.
export function dateStorageKey(projectId, repository, project, release) {
  if (![projectId,repository,project,release].every(value => typeof value === 'string' && value)) return null;
  return 'progress-tool.release-dates.v1:' + JSON.stringify([projectId,repository.toLowerCase(),project,release]);
}

export function openDateStore(storage, name, issues) {
  const baseline = storage.getItem(name);
  const saved = baseline === null ? { release:null, ship:null, tasks:[] } : JSON.parse(baseline);
  if (!saved || !Array.isArray(saved.tasks) ||
      !(saved.ship === null || typeof saved.ship === 'string')) throw new Error('日付を読み取れません。');
  const release = saved.release === null ? undefined : validateDateNote(saved.release);
  const tasks = new Map(saved.tasks.map(([id,note]) => {
    if (typeof id !== 'string') throw new Error('作業の識別子を確認してください。');
    return [id,validateDateNote(note)];
  }));
  if (tasks.size !== saved.tasks.length) throw new Error('作業が重複しています。');
  const ids = new Map(issues.map(i => [i.key, JSON.stringify([i.key, i.planning?.sourceProjectId ?? null])]));
  const shipKey = issues.find(i => ids.get(i.key) === saved.ship)?.key;
  return {
    release, shipKey, missingShip: Boolean(saved.ship && !shipKey),
    note: key => tasks.get(ids.get(key)),
    save(key, value, ship) {
      if (storage.getItem(name) !== baseline) throw new Error('別の画面で変更されました。再読み込みしてください。');
      const note = validateDateNote(value);
      const next = new Map(tasks);
      if (key) {
        if (!ids.has(key)) throw new Error('対象の作業がありません。');
        next.set(ids.get(key),note);
      } else if (ship && !ids.has(ship)) throw new Error('公開に当たる作業を選び直してください。');
      storage.setItem(name, JSON.stringify({
        release:key ? saved.release : note,
        ship:key || ship === undefined ? saved.ship : ids.get(ship) ?? null,
        tasks:[...next],
      }));
    },
  };
}

export function compareDates(issues, tasks, store, forecast) {
  const byKey = new Map(tasks.map(t => [t.key,t]));
  const rows = [];
  for (const {key} of issues) {
    const note = store.note(key);
    const item = byKey.get(key);
    const done = item?.completion?.value === 'done';
    const finish = !done && publicationDates({calculated:forecast?.finishes?.get(key)}).calculated;
    const earliest = done ? undefined : item?.earliestFinish?.date;
    const end = finish || earliest;
    const release = key === store.shipKey;
    const due = note?.certainty === '確定' && note.date;
    const late = !release && due && end && end > due ? (Date.parse(end)-Date.parse(due))/86400000 : 0;
    rows.push({key,note,release,done,earliest,finish:finish || undefined,late,
      pending:!release && !done && (!due || !end || (!finish && !late))});
  }
  // Keep only values for work in this release. Never copy the local store or its keys to an export.
  return { release:store.release, shipKey:store.shipKey, missingShip:store.missingShip,
    rows, late:rows.filter(r=>r.late).length, pending:rows.filter(r=>r.pending).length };
}

// Only dates cross the boundary to the allocator. Source notes never enter a simulation.
export function simulationDates(store, issues, scope) {
  function convert(note) {
    const states = { '確定':'confirmed', '仮置き':'tentative', '不明':'unknown' };
    return note ? {date:note.date, certainty:states[note.certainty]} :
      {date:null, certainty:'unknown', reason:'未取得'};
  }
  return {
    projectUrl:scope.projectUrl, milestoneUrl:scope.milestoneUrl, baseDate:scope.baseDate,
    releaseKey:store.shipKey ?? null, planned:convert(store.release),
    tasks:issues.map(({key})=>({key,due:convert(store.note(key))})),
  };
}

export function readForecast(compute, input) {
  const before = compute(input)?.before;
  const finishes = new Map();
  for (const item of before?.tasks ?? []) {
    const date = publicationDates({calculated:item.finish?.date}).calculated;
    if (date) finishes.set(item.key,date);
  }
  const calculated = input.releaseKey && publicationDates(before).calculated;
  return {shipKey:input.releaseKey, finishes, calculated:calculated || undefined};
}
