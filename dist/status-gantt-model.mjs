import { githubPlan } from './github-planning.mjs';
import { todayInTokyo } from './engine.mjs';
import { addDays, isoDate, parseDate } from './gantt-axis.mjs';
import { capacityLimit, sumEstimates } from './capacity.mjs';
import { decimalMath } from './milestone-schedule-math.mjs';

const key = value => String(value ?? '').toLowerCase();
const repository = url => key(url).replace(/\/(?:issues|milestone)\/\d+$/, '');
const positivePoints = value => Number.isFinite(value) && value > 0 ? value : null;
const validDay = value => /^\d{4}-\d{2}-\d{2}$/.test(value ?? '') && Number.isFinite(+parseDate(value)) &&
  isoDate(parseDate(value)) === value;
const dateInTokyo = value => value ? todayInTokyo(new Date(value)) : null;
const statusKeys = ['done','active','review','blocked','todo','unknown'];
const pickProject = (task, url) => task?.projects.find(project => key(project.url) === key(url));

function stateOf(task, project, config) {
  if (task.item.notPlanned === true) return 'cancelled';
  if (task.item.state === 'closed' || project?.status === 'Done') return 'done';
  if (task.blockedBy?.some(blocker => blocker.state === 'open')) return 'blocked';
  if (config.reviewStatuses?.length ? config.reviewStatuses.includes(project?.status) : task.pullRequests?.some(pr => !pr.draft)) return 'review';
  if (config.activeStatuses.includes(project?.status)) return 'active';
  return project?.status ? 'todo' : 'unknown';
}

function summarize(tasks) {
  const counts = Object.fromEntries(statusKeys.map(state => [state,0]));
  const points = Object.fromEntries(statusKeys.map(state => [state,0]));
  for (const task of tasks) {
    counts[task.state]++;
    points[task.state] += task.points ?? 0;
  }
  const total = sumEstimates(tasks.map(task => task.points));
  return { counts, points, total:total.knownPoints, missing:total.missingEstimates,
    percent:!total.missingEstimates && total.knownPoints > 0 ? Math.round(100 * points.done / total.knownPoints) : null };
}

function addWorkdays(today, count) {
  let date = parseDate(today);
  const weeks = Math.floor((count - 1) / 5);
  date = addDays(date, weeks * 7);
  if (!Number.isFinite(+date)) return null;
  for (let days = count - weeks * 5; days > 0;) {
    date = addDays(date,1);
    if (date.getUTCDay() % 6 !== 0) days--;
  }
  if (!Number.isFinite(+date)) return null;
  const end = isoDate(date);
  return validDay(end) ? end : null;
}

function forecast(tasks, totals, today) {
  const beginning = isoDate(addDays(parseDate(today),-13));
  const recent = tasks.filter(task => task.state === 'done' && task.closed && beginning <= task.closed && task.closed <= today);
  const math = decimalMath(tasks.map(task=>task.points));
  const sum = records => records.reduce((total,task)=>total+math.exact(task.points ?? 0),0n);
  const completed = sum(recent);
  const remaining = sum(tasks.filter(task=>task.state!=='done'));
  const days = capacityLimit({startDate:beginning,durationDays:14},beginning).days;
  const rate = completed > 0n && recent.every(task=>task.points!==null) ? math.number(completed)/days : null;
  // Round up the exact quotient; a rounded floating point value could add a day at the deadline.
  const workdays = completed > 0n ? Number((remaining*BigInt(days)+completed-1n)/completed) : 0;
  const predicted = recent.length >= 3 && !totals.missing && workdays > 0 ? addWorkdays(today,workdays) : null;
  return { count:recent.length, rate, predicted };
}

export function buildStatusGantt(config, snapshots, today) {
  const sources = new Map();
  for (const snapshot of snapshots) {
    if (!snapshot?.repositoryUrl) continue;
    const repo = key(snapshot.repositoryUrl);
    if (!sources.has(repo) || sources.get(repo).fetchedAt < snapshot.fetchedAt) sources.set(repo,snapshot);
  }
  const plans = new Map([...sources].map(([repo,snapshot]) => [repo,githubPlan(snapshot)]));

  function testTask(url) {
    const repo = repository(url);
    const task = plans.get(repo)?.issues.find(issue=>key(issue.item.url)===key(url));
    if (!task) return {url,title:url.slice(url.lastIndexOf('/')+1),unavailable:true};
    const project = pickProject(task,config.testProjectUrl);
    const schedule = sources.get(repo)?.planning.schedule?.issues.find(issue=>key(issue.key)===key(url))?.projects.find(entry=>entry.id===project?.id);
    const range = schedule?.iteration?.problem === null ? schedule.iteration.value : null;
    const start = validDay(range?.startDate) && validDay(range?.endDate) && range.startDate <= range.endDate ? range.startDate : null;
    const end = start ? range.endDate : null;
    const value = schedule?.workProgressPercent?.problem === null ? schedule.workProgressPercent.value : null;
    const progress = Number.isInteger(value) && value>=0 && value<=100 ? value : null;
    const state = stateOf(task,project,config);
    const point = start && progress===100 && positivePoints(schedule?.estimatePoints?.value)!==null && state!=='done' && state!=='cancelled';
    return {url,title:task.item.title,number:task.number,start,end:point ? start : end,deadline:end,progress,point,
      active:state==='active',overdue:state!=='done' && state!=='cancelled' && Boolean(end && end<today)};
  }

  const rows=config.rows.map(setting=>{
    const release=plans.get(repository(setting.milestoneUrl))?.releases.find(item=>key(item.url)===key(setting.milestoneUrl));
    const tests=setting.testIssueUrls.map(testTask);
    if(!release) return {url:setting.milestoneUrl,title:setting.milestoneUrl.slice(19),tests,unavailable:true};
    const tasks = release.tasks.flatMap(task=>{
      const project=pickProject(task,setting.projectUrl);
      const state=stateOf(task,project,config);
      if(state==='cancelled')return [];
      const priorityFetched=project?.statusGanttPriorityField===config.priorityField;
      const priority=priorityFetched && config.priorities.includes(project.statusGanttPriority) ? project.statusGanttPriority : null;
      return [{state,priority,priorityFetched,points:positivePoints(project?.estimatePoints),closed:dateInTokyo(task.item.closedAt)}];
    });
    const totals=summarize(tasks);
    const priorities=[...config.priorities,null].map(priority=>({priority,...summarize(tasks.filter(task=>task.priority===priority))}));
    return {url:release.url,title:release.title,start:dateInTokyo(release.createdAt),due:release.dueOn?.slice(0,10) ?? null,tests,
      ...totals,priorities,priorityMissing:tasks.filter(task=>!task.priorityFetched).length,forecast:forecast(tasks,totals,today)};
  });
  return {today,rows,unassigned:(config.unassignedTestIssueUrls ?? []).map(testTask)};
}
