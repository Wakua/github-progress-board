import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { coverageMarkdown } from './decision-table-data.mjs';
import { readDecisionTableSnapshot } from './decision-table-input.mjs';
import { decisionTableWorkbook } from '../dist/testing/decision-table-workbook.mjs';

async function identity(path) {
  try {
    return await stat(path, { bigint: true });
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function protectInputs(destinations, inputs) {
  const key = path => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path);
  for (const destination of destinations) {
    const output = await identity(destination);
    for (const input of inputs) {
      const source = await identity(input);
      if (key(destination) === key(input) || (source && output && source.dev === output.dev && source.ino === output.ino)) {
        throw new Error('出力先が入力と重なっています: ' + destination);
      }
    }
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    directory: { type: 'string' }, auto: { type: 'string' }, manual: { type: 'string' },
    'output-dir': { type: 'string' }, environment: { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('node scripts/build-decision-table.mjs --directory <DT の親> --output-dir <出力先> [--auto <JSON>] [--manual <結果.md>] [--environment <テスト環境>]');
    return;
  }
  if (!values.directory || !values['output-dir']) throw new Error('--directory と --output-dir を指定してください。');
  const out = resolve(values['output-dir']);
  const xlsx = join(out, 'デシジョンテーブル.xlsx');
  const coverage = join(out, '網羅の確認.md');
  const manualPath = values.manual ?? join(values.directory, '結果.md');
  await protectInputs([xlsx, coverage], [manualPath, ...(values.auto ? [values.auto] : [])]);
  const snapshot = await readDecisionTableSnapshot({
    directory: values.directory, auto: values.auto, manual: values.manual,
    includeDefaultAuto: false, environment: values.environment,
  });
  await protectInputs([xlsx, coverage], [...new Set(snapshot.tables.map(({ filename }) => join(values.directory, 'DT', filename)))]);

  await mkdir(out, { recursive: true });
  const temporary = join(out, '.dt-' + randomUUID());
  const workbookFile = temporary + '.xlsx';
  const coverageFile = temporary + '.md';
  try {
    const workbook = Buffer.concat(decisionTableWorkbook(snapshot).map(part => Buffer.from(part)));
    await writeFile(workbookFile, workbook, { flag: 'wx' });
    await writeFile(coverageFile, coverageMarkdown(snapshot.tables), { encoding: 'utf8', flag: 'wx' });
    await rename(workbookFile, xlsx);
    await rename(coverageFile, coverage);
  } finally {
    await rm(workbookFile, { force: true });
    await rm(coverageFile, { force: true });
  }
  console.log(xlsx);
  console.log(coverage);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
