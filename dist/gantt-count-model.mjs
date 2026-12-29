import { statusKey } from './github-status.mjs';
import { validWorkProgress } from './milestone-schedule.mjs';
import { dateDay, dayString, nextWeekday } from './milestone-schedule-math.mjs';

export const DEFAULT_RATES = Object.freeze({
  Backlog: 0, Ready: 25, 'In Progress': 50, 'In Review': 75, Done: 100,
});

const statuses = Object.keys(DEFAULT_RATES);
const rateNames = new Map(statuses.map(name => [statusKey(name), name]));
const priorities = ['P0', 'P1', 'P2'];
const states = ['review', 'active', 'blocked', 'todo', 'unknown', 'done'];

export function validRates(obj) {
  return obj !== null && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === statuses.length &&
    statuses.every(name => Object.hasOwn(obj, name) && Number.isInteger(obj[name]) && obj[name] >= 0 && obj[name] <= 100);
}

function taskState(task, status) {
  if (task.item.state === 'closed' || status === 'done') return 'done';
  if (task.blockedBy?.some(issue => issue.state === 'open')) return 'blocked';
  if (['in review', 'レビュー中', '確認待ち'].includes(status) || task.pullRequests?.some(pr => pr.draft === false)) return 'review';
  if (['in progress', '進行中', '作業中'].includes(status)) return 'active';
  if (['backlog', 'ready', 'todo', '準備', '未着手'].includes(status)) return 'todo';
  return 'unknown';
}

function taskPriority(project) {
  return [project?.statusGanttPriority, project?.ganttPriority, project?.priority].find(value => priorities.includes(value)) ?? '未設定';
}

function countRow(key, task, planning, rates) {
  const project = task.projects.find(p => p.id === planning.sourceProjectId);
  const status = project?.status ?? null;
  const normalized = statusKey(status);
  const rateName = rateNames.get(normalized);
  const read = planning.workProgressPercent;
  const inferred = read?.problem === null && read.value === null && rateName !== undefined;
  const progress = inferred ? rates[rateName] : validWorkProgress(read) ? read.value : null;
  const { number, title, url } = task.item;
  const validUrl = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/[1-9]\d*$/.test(url) &&
    !/\/\.+\//.test(url) && url.toLowerCase() === key && url.endsWith('/' + number);
  return {
    key, number, title, url: validUrl ? url : null, state: taskState(task, normalized),
    status, priority: taskPriority(project), progress, inferred,
  };
}

function totals(total, done) {
  const percent = total ? Math.min(done === total ? 100 : 99, Math.round(done * 100 / total)) : null;
  return { total, done, percent };
}

function summarize(rows, priority) {
  const counts = Object.fromEntries(states.map(state => [state, 0]));
  for (const row of rows) counts[row.state]++;
  rows.sort((a, b) => states.indexOf(a.state) - states.indexOf(b.state) || a.number - b.number);
  return { priority, ...totals(rows.length, counts.done), counts, rows };
}

function forecast(today, recent, remaining) {
  if (today === null || recent < 3 || !remaining) return null;
  // 14暦日の平日は10日。丸めた速度で割らず、件数の比から必要な平日数を切り上げる。
  const days = Math.ceil(remaining * 10 / recent);
  let day = today;
  for (let i = 0; i < days; i++) day = nextWeekday(day + 1);
  return dayString(day);
}

export function buildCountSummary(input, milestone, tasksByKey, rates = DEFAULT_RATES) {
  const settings = validRates(rates) ? rates : DEFAULT_RATES;
  const today = dateDay(input.baseDate);
  const issues = new Map(input.issues.map(issue => [issue.key, issue]));
  const rows = [];
  let recent = 0;
  // リリース外の前提を含むtaskKeysではなく、対象の作業だけを数える。
  for (const key of new Set(milestone.targetTaskKeys)) {
    const task = tasksByKey.get(key);
    if (!task || task.item.notPlanned === true) continue;
    rows.push(countRow(key, task, issues.get(key).planning, settings));
    // Closed日時を日本時間の暦日に換算する。Doneだけでは完了日を特定できない。
    if (today !== null && task.item.state === 'closed' && task.item.closedAt) {
      const closed = Math.floor((Date.parse(task.item.closedAt) + 9 * 3600000) / 86400000);
      if (today - 13 <= closed && closed <= today) recent++;
    }
  }
  const groups = [...priorities, '未設定'].map(priority => summarize(rows.filter(row => row.priority === priority), priority));
  const done = groups.reduce((sum, group) => sum + group.done, 0);
  return {
    ...totals(rows.length, done), predicted: forecast(today, recent, rows.length - done),
    recent, rate: recent ? recent / 10 : null, groups,
  };
}
