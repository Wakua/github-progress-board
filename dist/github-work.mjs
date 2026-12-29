import { statusKey } from './github-status.mjs';
// GitHubで計画しているプロジェクトの「自分の作業」。手動の作業と同じ順（要対応 → 確認待ち → 作業中 → 他の作業待ち → 着手可能）で分類する。
import { githubPlan, isUrgent } from './github-planning.mjs';
import { todayInTokyo } from './engine.mjs';
import { capacityLimit, sumEstimates, assessLoad } from './capacity.mjs';

const DAY = 86400000;
const TODAY_DEADLINE_DAYS = 3;
const lastDay = iteration => new Date(Date.parse(iteration.startDate + 'T00:00:00Z') + (iteration.duration - 1) * DAY).toISOString().slice(0, 10);
const shortDate = date => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
// 作業の本来のまとまり（githubWorkCategory の group）の名前。緊急の行も、この名前で本来のまとまりを示す。
export const GROUP_TITLES = { action: '要対応', review: '確認待ち', active: '作業中', ready: '着手可能', waiting: '他の作業待ち', done: '完了・Closed' };
export const SECTIONS = [['urgent', '緊急'], ['active', '作業中'], ['action', '要対応'], ['review', '確認待ち'], ['ready-now', '着手可能（今の期間）'],
  ['ready-later', '着手可能（先の期間・未割当・期間不明）'], ['waiting', '他の作業待ち'], ['done', '完了・Closed']];

// 今の期間：Projectごとに、進行中のIteration、なければ次に始まるIteration。Projectが違えば期間も別に数える。
export function githubCurrentIterations(plan, today = todayInTokyo()) {
  const byProject = new Map();
  for (const period of plan.periods) {
    if (!byProject.has(period.project.id)) byProject.set(period.project.id, { project: period.project, iterations: [] });
    byProject.get(period.project.id).iterations.push(period.iteration);
  }
  return [...byProject.values()].map(({ project, iterations }) => {
    const iteration = iterations.find(i => i.startDate <= today && today <= lastDay(i)) ||
      iterations.filter(i => i.startDate > today).sort((a, b) => a.startDate.localeCompare(b.startDate))[0];
    return iteration ? { project, iteration, lastDay: lastDay(iteration) } : null;
  }).filter(Boolean);
}
// 一覧の並びと期限の表示には、最も早く終わるIterationを使う。
export const taskIteration = task => task.projects.map(p => p.iteration).filter(Boolean).sort((a, b) => lastDay(a).localeCompare(lastDay(b)))[0] || null;
export function githubNearDeadlineDays(end, today) {
  if (!end) return null;
  const days = (Date.parse(end) - Date.parse(today)) / DAY;
  return days >= 0 && days <= TODAY_DEADLINE_DAYS ? days : null;
}
// 期限超過は、どれか1つのProjectのIterationが終わっていれば当たる。
const endedIteration = (issue, today) => issue.projects.map(p => p.iteration).filter(i => i && lastDay(i) < today).sort((a, b) => lastDay(a).localeCompare(lastDay(b)))[0] || null;
export const taskOwners = task => [...new Set(task.projects.map(p => p.owner))];
// 前提の参照名。別のrepositoryの前提は「owner/repo#番号」とする。
export const blockerRef = (blocker, repositoryUrl) => {
  const local = blocker.url.toLowerCase().startsWith(repositoryUrl.toLowerCase() + '/issues/');
  return `${local ? '' : blocker.url.slice(19).replace(/\/issues\/\d+$/, '')}#${blocker.number}`;
};
const blockerName = (blocker, repositoryUrl) => `${blockerRef(blocker, repositoryUrl)} ${blocker.title}`;

export function githubTaskDone(task) {
  return task.item.state === 'closed' || (task.projects.length > 0 && task.projects.every(p => statusKey(p.status) === 'done'));
}
export function githubWorkCategory(plan, task, repositoryUrl, today = todayInTokyo()) {
  if (githubTaskDone(task)) return { group: 'done', reasons: [] };
  const statuses = [...new Set(task.projects.map(p => statusKey(p.status)))];
  const status = statuses.length === 1 ? statuses[0] : null;
  const blockedBy = task.blockedBy || [], pullRequests = task.pullRequests || [];
  const open = blockedBy.filter(b => b.state === 'open');
  const byUrl = new Map(plan.issues.filter(i => i.item).map(i => [i.item.url.toLowerCase(), i]));
  const reasons = [];
  if (!task.projects.length) reasons.push('状態が未確認：Projectに未登録');
  else if (statuses.length > 1) reasons.push('状態が未確認：ProjectごとにStatusが異なる');
  else if (!status) reasons.push('状態が未確認：Status未設定');
  else if (!['todo', 'in progress'].includes(status)) reasons.push(`状態が未確認：Status「${task.projects[0].status}」`);
  if (task.spec) reasons.push(`仕様待ち：${task.item.title}`);
  const ended = endedIteration(task, today);
  if (ended) reasons.push(`期限超過：${ended.title}（${shortDate(lastDay(ended))}終了）`);
  for (const blocker of open) {
    const issue = byUrl.get(blocker.url.toLowerCase()), blockerEnded = issue && endedIteration(issue, today);
    if (blockerEnded) reasons.push(`前提の期限超過：#${blocker.number}（${blockerEnded.title}）`);
  }
  if (status === 'in progress' && !taskOwners(task).some(Boolean)) reasons.push('作業中なのに担当者がいない');
  if (status === 'in progress' && open.length) reasons.push(`作業中なのに前提が未完了：${open.map(b => '#' + b.number).join('、')}`);
  if (reasons.length) return { group: 'action', reasons };
  const ready = pullRequests.filter(pr => !pr.draft);
  if (ready.length) return { group: 'review', reasons: ready.map(pr => `承認待ちのPR #${pr.number}`) };
  if (status === 'in progress') return { group: 'active', reasons: pullRequests.map(pr => `Draft PR #${pr.number}`) };
  if (open.length) return { group: 'waiting', reasons: open.map(b => `${b.spec ? '仕様待ち' : '前提'}：${blockerName(b, repositoryUrl)}`) };
  return { group: 'ready', reasons: [] };
}

// 目標・モジュールの進み具合の帯：自分の作業の分類を、4つの状態にまとめる。すべての作業を件数に数える。
// 前提が未完了なら、作業中・確認待ちでも「止まっている」。ClosedとDoneは「完了」。
// 帯の長さは、状態ごとのEstimateの合計。Estimateが未設定かゼロの作業と、複数Projectに登録して出典が決まらない作業は、点数に入れない。
// 点数に入れない作業のうち、完了していないものだけを、見積を付ける対象（missing）と、出典を確かめる対象（sourceCheck）に分けて集める。完了した作業は、どちらにも入れず、doneMissingに集める（完了の点数が低く出ていることを示すため）。
export const PROGRESS_STATES = [['done', '完了'], ['active', '進行中・確認待ち'], ['blocked', '止まっている'], ['todo', '未着手']];
export function githubProgressStates(plan, tasks, repositoryUrl, today = todayInTokyo()) {
  const groups = Object.fromEntries(PROGRESS_STATES.map(([id]) => [id, []])), missing = [], sourceCheck = [], doneMissing = [];
  for (const task of [...tasks].sort((a, b) => a.number - b.number)) {
    const { group } = githubWorkCategory(plan, task, repositoryUrl, today);
    const open = (task.blockedBy || []).filter(b => b.state === 'open');
    const state = group === 'done' ? 'done' : open.length ? 'blocked'
      : group === 'review' || group === 'active' || (group === 'action' && task.projects.length && task.projects.every(p => statusKey(p.status) === 'in progress')) ? 'active' : 'todo';
    const points = task.projects.length === 1 && task.projects[0].estimatePoints > 0 ? task.projects[0].estimatePoints : null;
    groups[state].push({ number: task.number, waitingOn: state === 'blocked' ? open.map(b => blockerRef(b, repositoryUrl)) : [], points });
    if (points === null) (state === 'done' ? doneMissing : task.projects.length > 1 ? sourceCheck : missing).push({ number: task.number, projectUrl: task.projects[0]?.url ?? null });
  }
  const points = Object.fromEntries(PROGRESS_STATES.map(([id]) => [id, groups[id].reduce((sum, item) => sum + (item.points ?? 0), 0)]));
  return { total: tasks.length, groups, points, totalPoints: Object.values(points).reduce((sum, value) => sum + value, 0), missing, sourceCheck, doneMissing };
}

// filter は { all: true } か { owner: 担当者名 | null（担当未設定） }。
// urgentFirst：緊急の未完了の作業を、ほかのまとまりへ重ねず先頭の「緊急」に集める。各項目の group は、本来のまとまり。
// include：作業を表示に含めるかを返す関数（区分での絞り込みに使う）。
// todayOnly：前提とPRを取得済みの場合に、今着手できる作業と期限の近い作業中の項目を表示する。
export function githubMyWork(snapshot, filter = { all: true }, today = todayInTokyo(), { urgentFirst = false, include = null, todayOnly = false } = {}) {
  const plan = githubPlan(snapshot);
  if (!plan) return null;
  const currents = githubCurrentIterations(plan, today);
  const dependenciesFetched = plan.issues.every(i => Object.hasOwn(i, 'spec'));
  const isCurrent = (task, started = false) => task.projects.some(p => p.iteration
    && currents.some(c => c.project.id === p.id && c.iteration.id === p.iteration.id && (!started || c.iteration.startDate <= today)));
  const sections = SECTIONS.map(([id, title]) => ({ id, title, tasks: [] }));
  const byId = new Map(sections.map(section => [section.id, section]));
  const order = task => [taskIteration(task)?.startDate || '9999-99-99', task.number];
  const tasks = plan.tasks
    .filter(t => filter.all || (t.projects.length ? t.projects.some(p => p.owner === filter.owner) : filter.owner === null))
    .filter(t => !include || include(t))
    .sort((a, b) => { const [x, y] = [order(a), order(b)]; return x[0].localeCompare(y[0]) || x[1] - y[1]; });
  for (const task of tasks) {
    const category = githubWorkCategory(plan, task, snapshot.repositoryUrl, today);
    if (todayOnly) {
      const iteration = taskIteration(task);
      const canStart = category.group === 'ready' && isCurrent(task, true);
      const closeToDeadline = category.group === 'active' && githubNearDeadlineDays(iteration && lastDay(iteration), today) !== null;
      if (!dependenciesFetched || (!canStart && !closeToDeadline)) continue;
    }
    const id = urgentFirst && category.group !== 'done' && isUrgent(task) ? 'urgent'
      : category.group !== 'ready' ? category.group : isCurrent(task) ? 'ready-now' : 'ready-later';
    byId.get(id).tasks.push({ task, reasons: category.reasons, group: category.group });
  }
  return { currents, dependenciesFetched, sections: sections.filter(section => section.tasks.length) };
}
// 期間（GitHubのProject × Iteration）の担当別の負荷。そのProjectの担当・Estimate・Statusだけを使い、ClosedとDoneは除く。
// 担当者は名前順に並べ、担当のない作業（未担当）は末尾に置く。未担当には上限を当てない。
export function githubPeriodWorkload(period, today = todayInTokyo()) {
  const limit = capacityLimit({ startDate: period.iteration.startDate, durationDays: period.iteration.duration }, today);
  const groups = new Map();
  for (const task of period.tasks) {
    const entry = task.projects.find(p => p.id === period.project.id);
    if (!entry) continue;
    const owner = entry.owner ?? null;
    if (!groups.has(owner)) groups.set(owner, []);
    if (task.item.state !== 'closed' && statusKey(entry.status) !== 'done') groups.get(owner).push(entry.estimatePoints > 0 ? entry.estimatePoints : null);
  }
  return [...groups].sort(([a], [b]) => a === null ? 1 : b === null ? -1 : a.localeCompare(b, 'ja')).map(([owner, values]) => {
    const sum = sumEstimates(values);
    return { owner, count: values.length, ...sum, load: owner === null ? null : assessLoad(sum, limit) };
  });
}
export { lastDay as githubIterationLastDay };
