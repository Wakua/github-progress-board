import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ganttSnapshot } from './gantt-fixture.mjs';
import { qaWorkspace } from './local-github-fixture.mjs';
import { STORAGE_KEY } from '../dist/workspace.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const directory = await mkdtemp(join(tmpdir(), 'gantt-export-'));
const screenshots = process.env.GANTT_SCREEN_DIR;
const context = await browser.newContext({ viewport: { width: 800, height: 940 } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));

async function save(name) {
  const button = page.getByRole('button', { name: 'HTMLを保存' });
  const downloading = page.waitForEvent('download', { timeout: 7000 });
  await button.click();
  const download = await downloading;
  const file = join(directory, name);
  await download.saveAs(file);
  return file;
}

async function openReleases(fixture) {
  const snapshot = ganttSnapshot(fixture, null, '2026-11-02T00:00:00Z');
  const work = qaWorkspace();
  work.projects = work.projects.slice(0, 1);
  work.projects[0].repositoryUrl = snapshot.repositoryUrl;
  work.projects[0].githubSnapshot = { ...snapshot, projectId: work.projects[0].id };
  const baseUrl = process.env.QA_BASE_URL || 'http://127.0.0.1:4435/';
  await page.goto(new URL('qa-clock', baseUrl).href);
  await page.evaluate(([key, value]) => localStorage.setItem(key, JSON.stringify(value)), [STORAGE_KEY, work]);
  await page.reload();
  await page.locator('#qa-clock').evaluate(clock => { clock.hidden = true; });
  await page.getByRole('tab', { name: 'リリース', exact: true }).click();
}

try {
  await page.route('**/api/**', route => route.fulfill({ status: 503 }));
  await openReleases('audio-plan');
  await page.getByRole('button', { name: '音源納品の詳細', exact: true }).click();
  const release = await save('release.html');
  await page.getByText('HTMLをコピー', { exact: true }).click();
  assert.equal(await page.getByRole('textbox', { name: '書き出したHTML' }).inputValue(), await readFile(release, 'utf8'));

  await page.getByRole('button', { name: '計画全体', exact: true }).click();
  await page.locator('.release-gantt-modes').evaluate(element => element.scrollIntoView({ block: 'start' }));
  if (screenshots) await page.screenshot({ path: join(screenshots, 'after-01-plan.jpg'), type: 'jpeg', quality: 60 });
  await page.getByText('対象リリース 4件', {exact:true}).click();
  await page.getByRole('checkbox', {name:'モバイル', exact:true}).uncheck();
  await page.getByText('対象リリース 3件', {exact:true}).click();
  const plan = await save('plan.html');
  await openReleases('audio-plan-cross-release');
  await page.getByRole('button', { name: 'モバイルの詳細', exact: true }).click();
  const mobile = await save('mobile.html');
  await openReleases('audio-plan-cross-release-closed');
  await page.getByRole('button', { name: 'モバイルの詳細', exact: true }).click();
  const mobileWithClosedDelivery = await save('mobile-closed-delivery.html');
  await page.route('**/gantt-export-view.bundle.mjs', route => route.fulfill({ status: 503 }));
  await page.getByRole('button', { name: 'HTMLを保存' }).click();
  await page.getByText('HTMLを保存できませんでした。もう一度お試しください。', { exact: true }).waitFor();

  const viewer = await browser.newContext({ offline: true, viewport: { width: 800, height: 940 } });
  const offline = await viewer.newPage();
  const requests = [];
  offline.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
  offline.on('pageerror', error => errors.push(error.message));
  await offline.goto(pathToFileURL(release).href);
  const releaseGoal = offline.getByRole('button', { name: /ゲーム用ループ音源の納品$/ });
  await releaseGoal.click();
  const task = offline.getByRole('button', { name: /出力テストの詳細/ });
  await task.click();
  const detail = offline.getByRole('dialog');
  await detail.getByRole('heading', { name: /出力テスト/ }).waitFor();
  assert.equal(await detail.getByRole('link', { name: 'GitHubで開く ↗' }).count(), 1);
  assert.equal(await detail.getByRole('combobox').count(), 0);
  await offline.keyboard.press('Escape');
  await detail.waitFor({ state: 'hidden' });
  const day = offline.locator('button[data-scale="day"]');
  await day.click();
  assert.equal(await day.getAttribute('aria-pressed'), 'true');

  const bar = offline.locator('.row').filter({ has: task }).locator('[data-bar]');
  const taskPeriod = await bar.getAttribute('aria-label');
  const filter = offline.getByRole('searchbox', { name: '作業名' });
  await filter.fill('出力テスト');
  assert.equal(await offline.locator('[data-task]:visible').count(), 1);
  assert.equal(await bar.getAttribute('aria-label'), taskPeriod);
  await filter.fill('該当しない作業名');
  await offline.getByText('該当する作業はありません', { exact: true }).waitFor();
  await filter.clear();
  await task.waitFor();
  await offline.getByRole('combobox', { name: '担当' }).selectOption({ index: 1 });
  assert.ok(await offline.locator('[data-task]:visible').count() > 0);
  await offline.getByRole('combobox', { name: '担当' }).selectOption('');
  await releaseGoal.click();
  await task.waitFor({ state: 'hidden' });

  await offline.goto(pathToFileURL(plan).href);
  await offline.getByRole('button', { name: '受け渡し　採用音源と版', exact: true }).click();
  await offline.getByRole('dialog').getByRole('link', { name: /根拠Issue #32/ }).waitFor();
  await offline.keyboard.press('Escape');
  if (screenshots) await offline.screenshot({ path: join(screenshots, 'after-02-offline.jpg'), type: 'jpeg', quality: 60 });

  for (const [file, closed] of [[mobile, false], [mobileWithClosedDelivery, true]]) {
    await offline.goto(pathToFileURL(file).href);
    await offline.getByRole('button', { name: /短時間のモバイル作曲$/ }).click();
    await offline.getByRole('button', { name: /組み込むの詳細/ }).click();
    await detail.getByRole('button', { name: '#31 出力テスト', exact: true }).click();
    await detail.getByRole('heading', { name: '#31 出力テスト', exact: true }).waitFor();
    if (screenshots && closed) {
      await offline.screenshot({ path: join(screenshots, 'closed-delivery-detail.jpg'), type: 'jpeg', quality: 60 });
    }
    assert.equal(await detail.getByText('出力テスト', { exact: true }).count(), 1,
      '別リリースが終了済みでも #31 の担当が表示される');
    await detail.getByRole('button', { name: '#35 説明を書く', exact: true }).click();
    await detail.getByRole('heading', { name: '#35 説明を書く', exact: true }).waitFor();
    assert.equal(await detail.getByText('説明を書く', { exact: true }).count(), 1);
    assert.equal(await detail.getByRole('link', { name: 'GitHubで開く ↗' }).getAttribute('href'), 'https://github.com/example/gantt-sample/issues/35');
    if (screenshots && !closed) {
      await offline.screenshot({ path: join(screenshots, 'after-06-cross-release-detail.jpg'), type: 'jpeg', quality: 60 });
    }
    await offline.keyboard.press('Escape');
  }
  await offline.setViewportSize({ width: 320, height: 850 });
  const size = await offline.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  assert.equal(size[0], size[1]);
  assert.deepEqual(requests, []);
  assert.deepEqual(errors, []);
  if (screenshots) await copyFile(plan, join(screenshots, 'sample-gantt.html'));
  console.log('ガント2画面の保存、コピー用HTML、保存失敗、オフラインでの検索・担当絞り込み・折りたたみ・別リリースの依存・詳細・日切替を確認した。');
} finally {
  await browser.close();
  await rm(directory, { recursive: true, force: true });
}
