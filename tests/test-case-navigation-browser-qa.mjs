import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createProgressServer } from '../server.mjs';
import { TestStore } from '../server/test-store.mjs';
import { fixtureCases } from './support/test-case-fixture.mjs';
import { caseValues } from '../dist/testing/case-editor.mjs';

test('ブラウザーで戻り、ケースを再取得した後も絞り込み欄と一覧が一致する', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'gpb-case-back-'));
  const testDataDir = join(dir, 'testing');
  const server = createProgressServer({ repositories: [], githubRepository: null, dataDir: join(dir, 'bugs'), testDataDir });
  let browser;
  t.after(async () => {
    await browser?.close();
    if (server.listening) {
      server.close();
      await server.bugClosed;
    }
    await rm(dir, { recursive: true, force: true });
  });
  const store = new TestStore(testDataDir);
  try {
    for (const record of fixtureCases) {
      const { id } = store.newCase();
      store.save({ values: { ...caseValues(record), id }, revision: null, requestId: 'fixture-' + id });
    }
  } finally {
    store.close();
  }

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const modulePath = process.env.PLAYWRIGHT_MODULE;
  const { chromium } = await import(modulePath ? pathToFileURL(resolve(modulePath)).href : 'playwright');
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(7000);
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  await page.goto(origin + '/testing/');
  const filters = page.locator('.case-filters');
  const category = filters.getByLabel('カテゴリ');
  const status = filters.getByLabel('状態');
  const rows = page.locator('.case-row');
  await category.selectOption({ label: '予約' });
  await status.selectOption({ label: 'Draft' });
  await rows.filter({ hasText: '予約取消し後に空き枠が戻る' }).click();
  await page.getByRole('link', { name: 'デシジョンテーブル' }).click();
  await page.locator('#content table').first().waitFor();

  const reload = page.waitForResponse(origin + '/api/testing/cases');
  await page.goBack();
  assert.equal((await reload).status(), 200);
  await rows.first().waitFor();
  assert.equal(await category.inputValue(), '');
  assert.equal(await status.inputValue(), 'current');
  assert.equal(await page.locator('.case-list .case-meta').innerText(), '5 / 6件');
  assert.deepEqual((await rows.locator('.case-badge').allTextContents()).sort(), ['Active', 'Active', 'Active', 'Active', 'Draft']);

  await status.selectOption({ label: 'Draft' });
  assert.equal(await page.locator('.case-list .case-meta').innerText(), '1 / 6件');
  assert.deepEqual(await rows.locator('.case-badge').allTextContents(), ['Draft']);
});
