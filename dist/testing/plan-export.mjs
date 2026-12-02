import { createWorkbook } from './plan-workbook.mjs';
import { caseHasInstructions, planCaseIncomplete, planHasIncompleteCases } from './plan-model.mjs';

const workbookType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const planExportUnavailable = '対象バージョン・実施条件・ケースがそろい、結果を記録していない計画だけ書き出せます。';

export function canExportPlan(plan,cases) {
  return !!plan && ['Draft', 'In Progress'].includes(plan.state) &&
    !!plan.version?.trim() &&
    plan.caseIds.length > 0 && plan.conditions.length > 0 &&
    plan.results.length === plan.caseIds.length * plan.conditions.length &&
    plan.results.every(result => result.status === 'Not Run' && result.recordedAt === null) &&
    (!cases || !planHasIncompleteCases(plan,cases));
}

function exportContents(plan, cases) {
  if (!canExportPlan(plan)) throw new Error(planExportUnavailable);
  const byId = new Map(cases.map(testCase => [testCase.id, testCase]));
  const caseSections = plan.caseIds.map(id => {
    const testCase = byId.get(id);
    if (!testCase) throw new Error(`${id} が見つかりません。計画を再取得してください。`);
    if (!caseHasInstructions(testCase)) throw new Error(planCaseIncomplete);
    return {
      heading: `${id}　${testCase.title}`,
      fields: [
        ['事前条件', testCase.preconditions],
        ['手順', testCase.steps],
        ['期待結果', testCase.expected],
        ['事後処理', testCase.cleanup],
      ].filter(([, value]) => value?.trim()),
    };
  });
  const metadata = [['計画ID', plan.id], ['対象バージョン', plan.version]];
  if (plan.build.trim()) metadata.push(['対象ビルド', plan.build]);
  const conditions = plan.conditions.map(({ os, version, model }) => `${os} ${version} ／ ${model}`);
  return {
    heading: plan.name, metadata, conditions, caseSections,
    instruction: `各実施条件で、下の${caseSections.length}ケースを上から順に実施する。`,
  };
}

function markdownText(text) {
  return text.replace(/[&<>]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character])
    .replace(/[\\`*_\[\]~]/g, '\\$&');
}

function markdownInline(text) {
  let rendered = '', start = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"\\`、。，．！？）」』】]+/giu)) {
    const closing = { ')': '(', ']': '[', '}': '{' };
    let url = match[0];
    while (url) {
      const last = url.at(-1), open = closing[last];
      if (!/[.,;:!?]/.test(last) && !(open && url.split(last).length > url.split(open).length)) break;
      url = url.slice(0, -1);
    }
    if (!URL.canParse(url)) continue;
    rendered += markdownText(text.slice(start, match.index)) + `<${url}>`;
    start = match.index + url.length;
  }
  return rendered + markdownText(text.slice(start));
}

function markdownHeading(text) {
  return markdownInline(text.replace(/\r\n?|\n/g, ' '))
    .replace(/(^|[ \t])(#+)(?=[ \t]*$)/, (_, space, hashes) => `${space}\\${hashes}`);
}

function markdownValue(text) {
  return markdownInline(text).replace(/\|/g, '\\|').replace(/\r\n?|\n/g, '<br>');
}

function markdownBody(text) {
  return text.split(/\r\n?|\n/).map((line, index) => {
    // A standalone <br> at the start would make Markdown parse the paragraph as raw HTML.
    if (index === 0 && line === '') return '&nbsp;';
    const indent = line.match(/^[ \t]*/)[0];
    let columns = 0;
    for (const character of indent) columns += character === '\t' ? 4 - columns % 4 : 1;
    const content = markdownInline(line.slice(indent.length))
      .replace(/^(\d{1,9})([.)])(?=[ \t]|$)/, '$1\\$2')
      .replace(/^(?=[-+|=](?:[ \t]|$)|-{2,}|={2,}|#{1,6}(?:[ \t]|$))/, '\\');
    return '&nbsp;'.repeat(columns) + content;
  }).join('<br>\n');
}

function asMarkdown(contents) {
  const table = [
    '| 項目 | 内容 |',
    '| --- | --- |',
    ...contents.metadata.map(([label, value]) => `| ${label} | ${markdownValue(value)} |`),
    `| 実施条件 | ${contents.conditions.map(markdownValue).join('<br>')} |`,
  ];
  return [
    `# ${markdownHeading(contents.heading)}`, table.join('\n'), contents.instruction,
    ...contents.caseSections.flatMap(({ heading, fields }) => [
      `## ${markdownHeading(heading)}`,
      ...fields.flatMap(([label, value]) => [`**${label}**`, markdownBody(value)]),
    ]),
    '',
  ].join('\n\n');
}

function workbookRows(contents) {
  return [
    { values: [contents.heading], heading: true },
    ...contents.metadata.map(values => ({ values })),
    { values: ['実施条件', contents.conditions.join('\n')] },
    { values: [contents.instruction], span: true },
    ...contents.caseSections.flatMap(({ heading, fields }) => [
      { values: [] }, { values: [heading], heading: true }, ...fields.map(values => ({ values })),
    ]),
  ];
}

export function exportPlan(plan, cases, format) {
  const contents = exportContents(plan, cases);
  const safeName = Array.from(plan.name.replace(/[\p{Cc}<>:"/\\|?*]/gu, '-')).slice(0, 64).join('').replace(/[.\s]+$/, '');
  const basename = safeName ? `${plan.id}-${safeName}` : plan.id;
  if (format === 'xlsx') {
    return { name: `${basename}.xlsx`, blob: new Blob(createWorkbook(workbookRows(contents)), { type: workbookType }) };
  }
  return { name: `${basename}.md`, blob: new Blob([asMarkdown(contents)], { type: 'text/markdown;charset=utf-8' }) };
}
