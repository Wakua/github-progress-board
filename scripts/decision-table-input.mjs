import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { combineResults, parseManualResults, readDecisionTables } from './decision-table-data.mjs';

const inputLimit = 2 * 1024 * 1024;

async function readResults(path, required, label) {
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size > inputLimit) throw new Error(label + ' は2MB以下の通常ファイルで用意してください。');
    const input = await readFile(path);
    if (input.length > inputLimit) throw new Error(label + ' は2MB以下にしてください。');
    return input.toString('utf8').replace(/^\uFEFF/, '');
  } catch (error) {
    if (!required && error.code === 'ENOENT') return null;
    if (error.code) throw new Error(label + ' を読み込めません。');
    throw error;
  }
}

export async function readDecisionTableSnapshot({ directory, auto, manual, includeDefaultAuto = true, environment = '未記録' }) {
  const [originals, autoText, manualText] = await Promise.all([
    readDecisionTables(directory),
    auto || includeDefaultAuto ? readResults(auto ?? join(directory, '実施結果.json'), Boolean(auto), '実施結果.json') : null,
    readResults(manual ?? join(directory, '結果.md'), Boolean(manual), '結果.md'),
  ]);
  let automatic;
  try {
    automatic = autoText === null ? [] : JSON.parse(autoText);
  } catch {
    throw new Error('実施結果.json のJSON形式を確認してください。');
  }
  const manualResults = manualText === null ? new Map() : parseManualResults(manualText);
  const tables = combineResults(originals, automatic, manualResults);
  const version = createHash('sha256').update(JSON.stringify([originals, autoText, manualText, environment])).digest('hex');
  const autoCommits = [...new Set(automatic.map(({ commit }) => commit))];
  return { version, autoCommits, environment, tables };
}
