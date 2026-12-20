import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { unavailablePrerequisiteUrl } from './gantt-fixture.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const directory = await mkdtemp(join(tmpdir(), 'gantt-search-unavailable-'));
const artifacts = process.env.QA_ARTIFACT_DIR;
const viewport = { width: 800, height: 800 };
const base = process.env.QA_BASE_URL ?? 'http://127.0.0.1:4435/';

async function inspect(page, name) {
  await page.getByRole('searchbox', { name: '作業名' }).fill('フロー');
  const relations = page.locator('[data-gantt="relations"]');
  const relation = relations.getByRole('button', { name: /#19.*→ #504/ });
  const state = {
    name,
    text: await relations.innerText(),
    relationVisible: await relation.isVisible(),
    fakeTask: await page.locator('[data-task$="/19"]').count(),
  };
  if (artifacts) {
    await page.locator('.gantt').screenshot({ path: join(artifacts, name + '.jpg'), type: 'jpeg', quality: 60 });
  }
  if (state.relationVisible) {
    await relation.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: /#504 D 変更フローの検証/ }).waitFor();
    assert.match(await dialog.innerText(), /日程情報なし|参照先未取得/);
    await dialog.locator('[data-follow]').filter({ hasText: /19$/ }).click();
    assert.match(await dialog.innerText(), /Issue未取得/);
    assert.equal(await dialog.getByRole('link', { name: 'GitHubで開く ↗' }).getAttribute('href'), unavailablePrerequisiteUrl);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
  }
  await page.locator('[data-task$="/504"]').click();
  const task = page.getByRole('dialog');
  await task.locator('[data-follow]').filter({ hasText: /19$/ }).waitFor();
  await page.keyboard.press('Escape');
  await task.waitFor({ state: 'hidden' });
  return state;
}

try {
  if (artifacts) await mkdir(artifacts, { recursive: true });
  const page = await browser.newPage({ viewport });
  await page.goto(new URL('qa-review', base).href);
  await page.getByRole('button', { name: '予約変更の提供の詳細', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'HTMLを保存' }).click();
  const saved = join(directory, 'unavailable.html');
  await (await download).saveAs(saved);
  const offline = await browser.newPage({ viewport, offline: true });
  const requests = [];
  offline.on('request', request => {
    if (/^https?:/.test(request.url())) requests.push(request.url());
  });
  await offline.goto(pathToFileURL(saved).href);
  const results = [await inspect(page, 'board'), await inspect(offline, 'offline')];
  if (artifacts) await writeFile(join(artifacts, 'unavailable.json'), JSON.stringify(results, null, 2) + '\n');
  assert.ok(results.every(state => state.relationVisible && state.fakeTask === 0 &&
    state.text.includes('Issue未取得') && !state.text.includes('取得した範囲に依存の登録なし')),
  JSON.stringify(results));
  assert.deepEqual(requests, []);
  console.log(JSON.stringify(results));
} finally {
  await browser.close();
  await rm(directory, { recursive: true, force: true });
}
