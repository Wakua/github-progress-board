import { statusKey } from '../dist/github-status.mjs';
// 読み取り専用。指定したマイルストーンで、並行して着手できる作業を一覧で出す。区分の規則は docs/parallel-work.md。
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { createGithubRefresher, parseRepositoryList, RefreshError } from './local-github-refresh.mjs';
import { mainMergedIssueKeys } from './main-merged-issues.mjs';
import { repositoryKey } from '../dist/github-snapshot.mjs';
import { releaseGanttModel } from '../dist/release-gantt-model.mjs';
import { githubPlan } from '../dist/github-planning.mjs';
import { validWorkProgress } from '../dist/milestone-schedule.mjs';
import { todayInTokyo } from '../dist/engine.mjs';

const USAGE = '使い方: node scripts/list-parallel-work.mjs --repo owner/repository --project-id <ProjectのID> --milestone <番号>';
const SECTIONS = [['ready', '着手できる'], ['active', '作業中'], ['waiting', '待っている'],
  ['acceptance', '受入などを待つ'], ['unknown', '判断できない']];
const SOURCE_PROBLEMS = { unselected: '対象repository外で、Projectの指定がない', 'not-member': '指定したProjectに未登録', unavailable: 'Projectを取得できていない' };
// 日程計算の診断のうち、前提を全件たどれていないことを示す項目。
const LINK_FIELDS = ['blockedBy', 'children', 'parent', 'issue'];
const workFinished = issue => validWorkProgress(issue.planning.workProgressPercent) && issue.planning.workProgressPercent.value === 100;

function statusProblem(value) {
  if (value === null) return 'Status未設定';
  return ['todo', 'in progress'].includes(statusKey(value)) ? null : `Status「${value}」`;
}
function progressProblem(read) {
  if (validWorkProgress(read)) return null;
  return read.value === null ? '作業進捗率が未入力' : '作業進捗率が0〜100の整数でない';
}
// ガントが日程を出せない理由。着手の可否には使わない。
function scheduleProblem({ field, code }) {
  const name = { iteration: 'Iteration', estimatePoints: 'Estimate' }[field];
  return name ? name + (code === 'missing-value' ? '未設定' : 'が不正') : '日付を計算できない';
}

function milestoneWork(snapshot, { projectId, milestone: number, baseDate = todayInTokyo(), mergedIssueKeys = new Set() }) {
  const model = releaseGanttModel(snapshot, { selectedProjectId: projectId, baseDate });
  if (!model.result) {
    const known = model.projects.map(p => `${p.id}（${p.title}）`).join('、');
    throw new Error(`指定したProjectに登録されたIssueがありません。指定できるProject: ${known || 'なし'}`);
  }
  const { input, result } = model;
  if (result.status === 'invalid') throw new Error('取得した情報に矛盾があり、判定できません。');
  const prefix = snapshot.repositoryUrl.toLowerCase() + '/';
  const milestone = result.milestones.find(m => m.key === `${prefix}milestone/${number}`);
  if (!milestone) {
    const open = snapshot.planning.milestones.filter(m => m.state === 'open').map(m => `${m.number}（${m.title}）`).join('、');
    throw new Error(`マイルストーン${number}がありません。開いているマイルストーン: ${open || 'なし'}`);
  }
  const source = input.milestones.find(m => m.key === milestone.key);
  const issues = new Map(input.issues.map(i => [i.key, i]));
  const tasks = new Map(result.tasks.map(t => [t.key, t]));
  const diagnostics = new Map(result.diagnostics.map(d => [d.id, d]));
  const ref = key => key.startsWith(prefix) ? '#' + key.split('/').at(-1) : key.replace('https://github.com/', '').replace('/issues/', '#');
  // `仕様` ラベルのIssueは、担当者が仕様を決める作業である（docs/specification.md）。
  const specs = new Set(snapshot.planning.issues.filter(i => i.spec).map(i => `${prefix}issues/${i.number}`));
  // 最終ゴールは、目標の親Issueとマイルストーンの期日（docs/development-workflow.md）。
  const members = githubPlan(snapshot).releases.find(r => r.number === number).tasks;
  const goals = [...new Map(members.filter(t => t.goal).map(t => [t.goal.number, `#${t.goal.number} ${t.goal.item.title}`])).values()];
  const report = {
    goals, repository: snapshot.repositoryUrl.slice(19), project: model.projects.find(p => p.id === projectId).title, fetchedAt: snapshot.fetchedAt,
    milestone: { number, title: source.title, dueDate: source.dueDate, state: milestone.state === 'excluded' ? 'closed' : 'open' },
    done: 0, ready: [], active: [], waiting: [], acceptance: [], unknown: [],
  };
  const order = key => [key.startsWith(prefix) ? 0 : 1, key.slice(0, key.lastIndexOf('/')), Number(key.split('/').at(-1))];
  const byKey = (a, b) => { const [x, y] = [order(a), order(b)]; return x[0] - y[0] || x[1].localeCompare(y[1]) || x[2] - y[2]; };
  for (const key of [...milestone.taskKeys].sort(byKey)) {
    const issue = issues.get(key), planning = issue.planning, target = milestone.targetTaskKeys.includes(key);
    if (issue.completion.value === 'done') { if (target) report.done++; continue; }
    const task = tasks.get(key), direct = task.directDiagnosticIds.map(id => diagnostics.get(id));
    const item = { key, title: issue.title, owner: planning.sourceProblem ? null : planning.owner.value || '未設定', notes: specs.has(key) ? ['仕様の決定'] : [] };
    const add = section => { if (!target) item.notes.push('マイルストーン外の前提'); report[section].push(item); };
    const unknown = reasons => { item.reasons = reasons; item.notes.push(`理由: ${reasons.join('、')}`); add('unknown'); };
    if (issue.completion.value === 'unknown') { unknown(issue.completion.reasons); continue; }
    if (workFinished(issue)) { add('acceptance'); continue; }
    if (direct.some(d => d.code === 'dependency-cycle')) { unknown(['前提が循環している']); continue; }
    // 前提は、日程計算が親と集約Issueから展開した末端の作業を使う。
    const before = result.edges.filter(e => e.to === key).map(e => issues.get(e.from)).filter(i =>
      i.completion.value !== 'done' && !(i.completion.value === 'not-done' && workFinished(i) && mergedIssueKeys.has(i.key)));
    const status = statusKey(planning.status.value), start = planning.iteration.value?.startDate;
    const later = status === 'todo' && start > baseDate ? `開始日: ${start}` : null;
    const open = before.filter(i => i.completion.value === 'not-done').map(i => i.key).sort(byKey);
    if (open.length) {
      const names = open.map(k => ref(k) + (workFinished(issues.get(k)) ? '（進捗100%・mainへの取り込み確認待ち）' : ''));
      item.notes.push(`前提: ${names.join('、')}`, ...(later ? [later] : []), ...(status === 'in progress' ? ['作業中'] : []));
      add('waiting'); continue;
    }
    const reasons = planning.sourceProblem ? [SOURCE_PROBLEMS[planning.sourceProblem]]
      : [statusProblem(planning.status.value), progressProblem(planning.workProgressPercent)].filter(Boolean);
    reasons.push(...before.map(i => `前提${ref(i.key)}の完了を判定できない`));
    if (direct.some(d => LINK_FIELDS.includes(d.field))) reasons.push('前提を全件取得できていない');
    if (reasons.length) { unknown(reasons); continue; }
    if (later) { item.notes.push(later); add('waiting'); continue; }
    if (task.earliestStart === null) item.notes.push(`日程なし: ${task.diagnosticIds.map(id => scheduleProblem(diagnostics.get(id))).join('、')}`);
    add(status === 'in progress' ? 'active' : 'ready');
  }
  return { report, result, milestone };
}

export function parallelWork(snapshot, options) {
  return milestoneWork(snapshot, options).report;
}

export function formatParallelWork(report) {
  const time = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'short' }).format(new Date(report.fetchedAt));
  const { milestone } = report;
  const lines = [
    `- ゴール: ${report.goals.join('、') || '目標の親Issueなし'}`,
    `- 期日: ${milestone.dueDate ?? '未設定'}　マイルストーン${milestone.number}: ${milestone.title}`,
    `- 取得: ${time}（日本時間）`,
    `- 対象: ${report.repository}　${report.project}`,
  ];
  if (milestone.state === 'closed') return [...lines, '', 'このマイルストーンは閉じています。'].join('\n');
  for (const [id, title] of SECTIONS) {
    lines.push('', `## ${title} ${report[id].length}件`);
    for (const item of report[id]) lines.push('- ' + [item.title, ...(item.owner ? [`担当: ${item.owner}`] : []), ...item.notes].join('　'));
  }
  return [...lines, '', `完了 ${report.done}件`].join('\n');
}

export async function readMilestoneWork(args, usage, { run, now = Date.now } = {}) {
  const { values } = parseArgs({ args, strict: true, options: { repo: { type: 'string' }, 'project-id': { type: 'string' }, milestone: { type: 'string' } } });
  const repositories = parseRepositoryList(values.repo);
  if (repositories.length !== 1 || !values['project-id'] || !/^[1-9]\d*$/.test(values.milestone ?? '')) throw new Error(usage);
  const [repositoryUrl] = repositories;
  let mergedIssueKeys;
  const refresher = createGithubRefresher({ repositories, now, ...(run ? { run } : {}),
    onPullRequests: pullRequests => { mergedIssueKeys = mainMergedIssueKeys(repositoryUrl, pullRequests); },
  });
  const snapshot = await refresher.refresh(repositoryKey(repositoryUrl));
  return milestoneWork(snapshot, {
    projectId: values['project-id'], milestone: Number(values.milestone),
    baseDate: todayInTokyo(new Date(snapshot.fetchedAt)), mergedIssueKeys,
  });
}

export async function main(args = process.argv.slice(2), options) {
  const { report } = await readMilestoneWork(args, USAGE, options);
  return formatParallelWork(report);
}

export function errorMessage(error) {
  if (!(error instanceof RefreshError)) return error.message;
  const resume = error.resetAt === undefined ? '' : `、再開: ${new Date(error.resetAt).toISOString()}`;
  return `GitHubから取得できませんでした（${error.code}${resume}）。`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(text => console.log(text)).catch(error => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
}
