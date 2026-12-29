import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ganttSnapshot, repositoryUrl } from './gantt-fixture.mjs';
import { PHASE_NAMES } from '../dist/gantt-filter-model.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const directory = await mkdtemp(join(tmpdir(), 'gantt-search-'));
const screens = process.env.GANTT_SCREEN_DIR;
const evidence = process.env.QA_ARTIFACT_DIR;
const base = process.env.QA_BASE_URL ?? 'http://127.0.0.1:4435/';
const viewport = { width: 800, height: 830 };
const issueKey = number => repositoryUrl + '/issues/' + number;

const task = (page, number) => page.locator('[data-task$="/' + number + '"]');
const search = page => page.getByRole('searchbox', { name: '作業名' });
const owner = page => page.getByRole('combobox', { name: '担当', exact: true });

async function rows(page, expected, prerequisites = []) {
  const actual = await page.locator('[data-task]:visible').evaluateAll(buttons => buttons.map(button => [
    Number(button.dataset.task.split('/').at(-1)),
    Boolean(button.closest('.row').querySelector('.gantt-prerequisite')),
  ]));
  assert.deepEqual(actual.map(([number]) => number).sort(), [...expected].sort());
  assert.deepEqual(actual.filter(([, prior]) => prior).map(([number]) => number).sort(), [...prerequisites].sort());
}

async function phase(page, choices) {
  if (!await page.locator('.gantt-phases').isVisible()) await page.locator('.phase-menu').click();
  for (const name of PHASE_NAMES) {
    await page.getByRole('checkbox', { name, exact: true }).setChecked(choices.includes(name));
  }
}

async function expand(page) {
  const closed = page.locator('[data-parent][aria-expanded="false"]:visible');
  while (await closed.count()) await closed.first().click();
}

async function save(page) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'HTMLを保存', exact: true }).click();
  const file = join(directory, 'search.html');
  await (await pending).saveAs(file);
  const offline = await browser.newPage({ viewport, offline: true });
  const requests = [];
  offline.on('request', request => {
    if (/^https?:/.test(request.url())) requests.push(request.url());
  });
  await offline.goto(pathToFileURL(file).href);
  return { offline, requests };
}

async function verify(page, suffix) {
  await rows(page, [501, 502, 503, 504, 505, 506, 507, 508]);
  await owner(page).selectOption({ label: 'Codex' });
  await rows(page, [501, 502, 504, 505, 507], [501, 505]);
  await owner(page).selectOption({ label: 'すべて' });
  const query = search(page);
  await query.fill('  フロー ');
  await rows(page, [501, 502, 504, 505, 506], [501, 502, 505]);
  assert.equal(await page.getByText('一致 2件・条件外の前提 3件', { exact: true }).count(), 1);
  await query.clear();
  await phase(page, ['検証']);
  await rows(page, [501, 502, 504, 505, 508], [501, 502, 505]);
  await owner(page).selectOption({ label: 'Codex' });
  await rows(page, [501, 502, 504, 505], [501, 502, 505]);
  await query.fill('フロー');
  assert.equal(await page.getByText('一致 1件・条件外の前提 3件', { exact: true }).count(), 1);
  if (screens) {
    await page.locator('.gantt').screenshot({
      path: join(screens, suffix === 'board' ? 'after-01-search-board.jpg' : 'after-02-search-html.jpg'),
      type: 'jpeg', quality: 60,
    });
  }
  await task(page, 504).click();
  const dialog = page.getByRole('dialog');
  for (const number of [502, 501, 505]) {
    await dialog.locator('[data-follow$="/' + number + '"]').first().click();
    await dialog.getByRole('heading', { name: new RegExp('^#' + number + ' ') }).waitFor();
  }
  await dialog.getByRole('button', { name: '戻る', exact: true }).click();
  await dialog.getByRole('heading', { name: /^#501 / }).waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await task(page, 504).evaluate(button => button === document.activeElement), true);

  await query.fill('存在しない名前');
  await page.getByText('該当する作業はありません', { exact: true }).waitFor();
  await rows(page, []);
  await query.fill('フロー');
  await rows(page, [501, 502, 504, 505], [501, 502, 505]);
}

try {
  if (screens) await mkdir(screens, { recursive: true });
  const normal = await browser.newPage({ viewport });
  const errors = [];
  normal.on('pageerror', error => errors.push(error.message));
  await normal.goto(new URL('qa-review', base).href);
  await normal.getByRole('tab', { name: 'リリース', exact: true }).waitFor();
  await normal.getByRole('button', { name: '予約変更の提供の詳細', exact: true }).click();
  await expand(normal);
  const beginCheck = performance.now();
  await verify(normal, 'board');
  const { offline, requests } = await save(normal);
  assert.equal(await search(offline).inputValue(), '');
  assert.equal(await owner(offline).locator('option:checked').innerText(), 'すべて');
  await expand(offline);
  await verify(offline, 'html');
  await offline.setViewportSize({ width: 320, height: 660 });
  assert.equal(await offline.evaluate(() => document.documentElement.scrollWidth), 320);
  assert.deepEqual(requests, []);

  await normal.getByRole('tab', { name: '要対応', exact: true }).click();
  await normal.getByRole('tab', { name: 'リリース', exact: true }).click();
  assert.equal(await search(normal).inputValue(), 'フロー');
  await rows(normal, [501, 502, 504, 505], [501, 502, 505]);

  const operationStarted = new Date().toISOString();
  const start = performance.now();
  await search(normal).focus();
  await search(normal).evaluate(input => input.setSelectionRange(1, 2));
  const refreshed = ganttSnapshot('search', null, '2026-11-02T00:01:00Z');
  refreshed.planning.schedule.issues.find(issue => issue.key === issueKey(501)).blockedBy = {
    keys: [], totalCount: 0, complete: true, problem: null,
  };
  refreshed.planning.issues.find(issue => issue.number === 501).blockedBy = [];
  await normal.route('**/api/github/refresh', route => route.fulfill({ json: refreshed }));
  const originalCard = await normal.locator('.gantt[data-milestone]').elementHandle();
  await normal.getByRole('button', { name: 'GitHubを再取得', exact: true }).evaluate(button => button.click());
  await normal.waitForFunction(card => !card.isConnected, originalCard);
  assert.equal(await search(normal).inputValue(), 'フロー');
  assert.deepEqual(await search(normal).evaluate(input => [
    input === document.activeElement, input.selectionStart, input.selectionEnd,
  ]), [true, 1, 2]);
  await rows(normal, [501, 502, 504], [501, 502]);
  assert.equal(await task(normal, 505).count(), 0);
  assert.equal(await normal.getByText('一致 1件・条件外の前提 2件', { exact: true }).count(), 1);
  const result = {
    operationStarted, operationFinished: new Date().toISOString(),
    refreshSeconds: Number(((performance.now() - start) / 1000).toFixed(3)),
    retained: '#504 と検索欄のフロー（選択位置を含む）',
    removed: '#505 の条件外の前提行',
    before: [501, 502, 504, 505], after: [501, 502, 504],
  };
  const refreshedExport = await save(normal);
  await expand(refreshedExport.offline);
  await rows(refreshedExport.offline, [501, 502, 503, 504, 505, 506, 507, 508]);
  await search(refreshedExport.offline).fill('フロー');
  await rows(refreshedExport.offline, [501, 502, 504, 506], [501, 502]);
  assert.deepEqual(refreshedExport.requests, []);
  assert.deepEqual(errors, []);
  result.saveSeconds = Number(((performance.now() - start) / 1000 - result.refreshSeconds).toFixed(3));
  result.userOperationsSeconds = Number(((performance.now() - beginCheck) / 1000).toFixed(3));
  if (evidence) await writeFile(join(evidence, 'search-result.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
} finally {
  await browser.close();
  await rm(directory, { recursive: true, force: true });
}
