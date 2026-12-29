import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PHASE_NAMES } from '../dist/gantt-filter-model.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const directory = await mkdtemp(join(tmpdir(), 'gantt-owner-refresh-'));
const artifacts = process.env.QA_ARTIFACT_DIR;
const base = process.env.QA_BASE_URL ?? 'http://127.0.0.1:4435/';
const viewport = { width: 800, height: 800 };
const owner = page => page.getByRole('combobox', { name: '担当', exact: true });
const notice = page => page.getByText('該当する作業はありません', { exact: true });
const selected = page => owner(page).locator('option:checked').innerText();
const rows = page => page.locator('[data-task]:visible').evaluateAll(buttons => buttons
  .map(button => Number(button.dataset.task.split('/').at(-1)))
  .sort((a, b) => a - b));

try {
  if (artifacts) await mkdir(artifacts, { recursive: true });
  const page = await browser.newPage({ viewport });
  await page.goto(new URL('qa-review', base).href);
  await page.getByRole('button', { name: '予約変更の提供の詳細', exact: true }).click();
  if (!await page.locator('.gantt-phases').isVisible()) await page.locator('.phase-menu').click();
  for (const phase of PHASE_NAMES.filter(name => name !== '検証')) {
    await page.getByRole('checkbox', { name: phase, exact: true }).uncheck();
  }
  await owner(page).selectOption({ label: 'Codex' });
  await page.getByText('一致 1件・条件外の前提 3件', { exact: true }).waitFor();
  const old = await page.locator('.gantt[data-milestone]').elementHandle();
  const start = performance.now();
  const operationStarted = new Date().toISOString();
  await page.getByRole('button', { name: 'GitHubを再取得', exact: true }).evaluate(button => button.click());
  await page.waitForFunction(card => !card.isConnected, old);
  const result = {
    operationStarted,
    selectedAfter: await selected(page),
    rowsAfter: await rows(page),
    noticeVisible: await notice(page).isVisible(),
  };
  result.seconds = Number(((performance.now() - start) / 1000).toFixed(3));
  result.operationFinished = new Date().toISOString();
  if (artifacts) {
    await page.locator('.gantt').screenshot({ path: join(artifacts, 'owner-refresh.jpg'), type: 'jpeg', quality: 60 });
    await writeFile(join(artifacts, 'owner-refresh.json'), JSON.stringify(result, null, 2) + '\n');
  }
  assert.equal(result.selectedAfter, 'Codex', JSON.stringify(result));
  assert.equal(result.noticeVisible, true);
  assert.deepEqual(result.rowsAfter, []);

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'HTMLを保存' }).click();
  const file = join(directory, 'owner-refresh.html');
  await (await download).saveAs(file);
  const offline = await browser.newPage({ offline: true, viewport });
  await offline.goto(pathToFileURL(file).href);
  assert.equal(await selected(offline), 'すべて');
  assert.equal(await owner(offline).locator('option').filter({ hasText: /^Codex$/ }).count(), 0);
  assert.equal(await offline.locator('[data-task]').count(), 8);
  await owner(page).selectOption({ label: 'すべて' });
  assert.equal(await selected(page), 'すべて');
  assert.equal(await owner(page).locator('option').filter({ hasText: /^Codex$/ }).count(), 0);
  assert.deepEqual(await rows(page), [501, 502, 504, 505, 508]);
  assert.equal(await page.getByText('一致 2件・条件外の前提 3件', { exact: true }).isVisible(), true);
  console.log(JSON.stringify(result));
} finally {
  await browser.close();
  await rm(directory, { recursive: true, force: true });
}
