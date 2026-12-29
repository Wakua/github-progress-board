import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const directory = await mkdtemp(join(tmpdir(), 'gantt-diagnostics-'));
const screens = process.env.GANTT_SCREEN_DIR;
const before = process.env.GANTT_CAPTURE_BEFORE === '1';
const viewport = { width: 800, height: 760 };

async function openRelease(base) {
  const page = await browser.newPage({ viewport });
  await page.goto(new URL('qa-review', base).href);
  await page.getByRole('button', { name: 'リリースAの詳細', exact: true }).click();
  return page;
}

async function save(page, name) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'HTMLを保存' }).click();
  const path = join(directory, name + '.html');
  await (await pending).saveAs(path);
  const offline = await browser.newPage({ viewport, offline: true });
  await offline.goto(pathToFileURL(path).href);
  return offline;
}

async function capture(chart, name) {
  if (screens) await chart.screenshot({ path: join(screens, name + '.jpg'), type: 'jpeg', quality: 60 });
}

async function closeDetails(dialog) {
  await dialog.getByRole('button', { name: '閉じる' }).click();
  await dialog.waitFor({ state: 'hidden' });
}

async function checkDiagnostics(page, suffix) {
  const chart = page.locator('.gantt-chart-view');
  const reason = chart.getByRole('button', { name: '情報不足 3件', exact: true });
  const basis = chart.getByRole('button', { name: 'リリースAの計算根拠', exact: true });
  const dialog = chart.locator('dialog');
  assert.equal(await chart.locator('[data-task]').count(), 0);
  if (before) {
    await page.getByText('該当する作業はありません').waitFor();
    assert.equal(await reason.isVisible(), false);
    assert.equal(await basis.isVisible(), false);
    await capture(chart.locator('..'), 'before-01-diagnostics-' + suffix);
    return;
  }
  assert.equal(await page.locator('.gantt-filters').count(), 1);
  assert.equal(await page.locator('.gantt-filters').isVisible(), false);
  const search = page.locator('[data-gantt-filter="search"]');
  assert.equal(await search.count(), 1);
  assert.equal(await search.isVisible(), false);
  await reason.click();
  assert.match(await dialog.innerText(), /子Issue.*取得失敗/);
  assert.equal(await dialog.locator('[data-follow]').count(), 3);
  await dialog.locator('[data-follow]').first().click();
  await dialog.getByRole('button', { name: '戻る' }).click();
  assert.match(await dialog.innerText(), /子Issue.*取得失敗/);
  await closeDetails(dialog);
  await basis.click();
  assert.match(await dialog.innerText(), /完了までの下限\s+未算出/);
  assert.match(await dialog.innerText(), /子Issue.*取得失敗/);
  assert.equal(await page.getByText('該当する作業はありません').isVisible(), false);
  await capture(dialog, 'after-01-diagnostics-' + suffix);
}

async function checkOwners(page, suffix) {
  const chart = page.locator('.gantt-chart-view');
  const dialog = chart.locator('dialog');
  const button = name => chart.getByRole('button', { name, exact: true });
  const findOwner = page.getByRole('combobox', { name: '担当', exact: true });
  await button('リリースAの計算根拠').click();
  assert.match(await dialog.innerText(), /完了までの下限\s+2平日/);
  assert.match(await dialog.innerText(), /担当者の作業量（判明分）\s+2平日（担当A）/);
  assert.match(await dialog.innerText(), before ? /実装B\s+担当不明/ : /実装B\s+担当未定/);
  assert.match(await dialog.innerText(), /結合確認\s+(?:出典Project未確定・)?担当不明/);
  await capture(chart.locator('..'), (before ? 'before' : 'after') + '-02-owners-' + suffix);
  await closeDetails(dialog);
  if (before) return;

  await chart.getByRole('button', { name: /重複未確認/ }).click();
  assert.match(await dialog.innerText(), /実装B\s+担当未定/);
  assert.match(await dialog.innerText(), /結合確認\s+出典Project未確定・担当不明/);
  await closeDetails(dialog);
  await findOwner.selectOption({ label: '担当不明' });
  await chart.getByRole('button', { name: /結合確認の詳細/ }).click();
  assert.match(await dialog.innerText(), /担当\s+担当不明/);
  await closeDetails(dialog);
  await findOwner.selectOption({ label: '担当未定' });
  await chart.getByRole('button', { name: /実装Bの詳細/ }).click();
  assert.match(await dialog.innerText(), /担当\s+担当未定/);
  await closeDetails(dialog);

  const parent = button('その他の作業');
  await parent.click();
  assert.equal(await parent.getAttribute('aria-expanded'), 'false');
  if (!await page.locator('.gantt-phases').isVisible()) await page.locator('.phase-menu').click();
  const phase = page.getByRole('checkbox', { name: '未分類', exact: true });
  await phase.uncheck();
  await page.getByText('該当する作業はありません').waitFor();
  assert.equal(await parent.isVisible(), false);
  await phase.check();
  assert.equal(await parent.getAttribute('aria-expanded'), 'false');
  await parent.click();
  assert.equal(await chart.locator('.task-button:visible').count(), 1);
  assert.match(await chart.locator('.task-button:visible').innerText(), /実装B/);

  await parent.click();
  await findOwner.selectOption({ label: '担当不明' });
  assert.equal(await parent.getAttribute('aria-expanded'), 'true');
  const matches = chart.locator('.task-button:visible:not(:has(.gantt-prerequisite))');
  assert.match(await matches.innerText(), /結合確認/);
  assert.deepEqual(await chart.locator('.task-button:visible:has(.gantt-prerequisite)').evaluateAll(rows =>
    rows.map(row => Number(row.dataset.task.split('/').at(-1))).sort()), [201, 202]);

  if (!await page.locator('.gantt-phases').isVisible()) await page.locator('.phase-menu').click();
  const noMatches = page.getByText('該当する作業はありません');
  await phase.uncheck();
  await noMatches.waitFor();
  await findOwner.selectOption({ label: 'すべて' });
  await noMatches.waitFor();
  await phase.check();
  await noMatches.waitFor({ state: 'hidden' });
  if (await parent.getAttribute('aria-expanded') === 'false') await parent.click();
  assert.equal(await chart.locator('.task-button:visible').count(), 3);
  assert.equal(await dialog.isVisible(), false);

  await findOwner.selectOption({ label: '担当未定' });
  const release = chart.locator('[data-gantt="release-toggle"]');
  await release.click();
  assert.equal(await release.getAttribute('aria-expanded'), 'false');
  await page.locator('.phase-menu').click();
  await phase.uncheck();
  await noMatches.waitFor();
  await phase.check();
  await noMatches.waitFor({ state: 'hidden' });
  assert.equal(await release.getAttribute('aria-expanded'), 'false');
  await release.click();
  assert.match(await chart.locator('.task-button:visible').innerText(), /実装B/);
}

try {
  if (screens) await mkdir(screens, { recursive: true });
  const diagnostics = await openRelease(process.env.QA_BASE_URL ?? 'http://127.0.0.1:4435/');
  const owners = await openRelease(process.env.QA_OWNER_URL ?? 'http://127.0.0.1:4436/');
  const offlineDiagnostics = await save(diagnostics, 'diagnostics');
  const offlineOwners = await save(owners, 'owners');
  await checkDiagnostics(diagnostics, 'board');
  await checkDiagnostics(offlineDiagnostics, 'html');
  await checkOwners(owners, 'board');
  await checkOwners(offlineOwners, 'html');
  console.log(before ? '変更前の情報不足の入口と担当表示を確認した。' : '通常画面と保存HTMLで、作業行なしの情報不足、担当の区別、絞り込み0件からの復帰を確認した。');
} finally {
  await browser.close();
  await rm(directory, { recursive: true, force: true });
}
