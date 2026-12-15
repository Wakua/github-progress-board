import { pathToFileURL } from 'node:url';
import { errorMessage, readMilestoneWork } from './list-parallel-work.mjs';

const USAGE = '使い方: node scripts/gantt-summary.mjs --repo owner/repository --project-id <ProjectのID> --milestone <番号>';
const shortRef = key => key.replace('https://github.com/', '').replace(/\/issues\/(\d+)$/, '#$1');

export async function main(args = process.argv.slice(2), options) {
  const { report, result, milestone } = await readMilestoneWork(args, USAGE, options);
  const bounds = milestone.completionBounds;
  const open = report.milestone.state === 'open';
  const diagnosticIds = new Set(milestone.diagnosticIds);
  const schedule = result.diagnostics.filter(diagnostic => diagnosticIds.has(diagnostic.id)).map(({ key, field, code, details }) => ({
    target: shortRef(key), field, code,
    ...(details?.taskKeys ? { issues: details.taskKeys.map(shortRef) } : {}),
  }));
  if (milestone.dueDate === null) {
    schedule.push({ target: shortRef(milestone.key), field: 'dueDate', code: 'missing-value' });
  }
  return JSON.stringify({
    fetchedAt: report.fetchedAt,
    dueDate: milestone.dueDate,
    completionForecast: {
      state: milestone.state,
      dependencyFinish: milestone.finish,
      minimumWorkdays: bounds?.bound?.days ?? null,
      overdueWorkdays: bounds?.overdue?.days ?? null,
    },
    readyIssues: open ? report.ready.map(({ key, title, owner }) => ({ issue: shortRef(key), title, owner })) : [],
    criticalPath: milestone.state === 'calculated' ? {
      issues: milestone.criticalTaskKeys.map(shortRef),
      dependencies: result.edges.filter(edge => edge.criticalByMilestone[milestone.key])
        .map(({ from, to }) => [shortRef(from), shortRef(to)]),
    } : null,
    missingInformation: {
      schedule,
      workload: bounds?.gaps.map(({ key, reasons }) => ({ issue: shortRef(key), reasons })) ?? [],
      start: open ? report.unknown.map(({ key, reasons }) => ({ issue: shortRef(key), reasons })) : [],
    },
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(line => console.log(line)).catch(error => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
}
