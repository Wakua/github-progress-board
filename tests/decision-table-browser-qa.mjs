import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createProgressServer } from '../server.mjs';
import { workbookRows, workbookSheets } from './support/stored-workbook.mjs';

const design = [
  '## DT-QA-01 予約表示の確認',
  '- 種別：統合',
  '',
  '| 区分 | 項目 | 値 | 1 | 2 | 3 |',
  '|---|---|---|---|---|---|',
  '| 必須条件 | 予約 | あり | ○ | ○ | ○ |',
  '| 期待される結果 | 一覧 | 予約が見える | ○ | ○ | ○ |',
].join('\n');
const result = (id, status) => ({ id, status, file: 'tests/fixture.mjs', testName: '架空の予約',
  finishedAt: '2026-12-18T00:00:00.000Z', commit: 'b'.repeat(40) });

test('比較表で判定と実施記録を見分け、表示中の入力版だけをExcelで開ける', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'gpb-board-browser-'));
  const inputs = join(dir, 'design');
  const file = join(inputs, '実施結果.json');
  let server;
  let browser;
  t.after(async () => {
    await browser?.close();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await server?.bugClosed;
    await rm(dir, { recursive: true, force: true });
  });
  await mkdir(join(inputs, 'DT'), { recursive: true });
  await writeFile(join(inputs, 'DT', '予約.md'), design);
  await writeFile(file, JSON.stringify([result('QA-01-1', 'failed'), result('QA-01-2', 'passed'), result('QA-01-2', 'skipped')]));
  server = createProgressServer({ repositories: [], dataDir: join(dir, 'bugs'),
    testDataDir: join(dir, 'testing'), decisionTableDir: inputs });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const library = process.env.PLAYWRIGHT_MODULE;
  const { chromium } = await import(library ? pathToFileURL(resolve(library)).href : 'playwright');
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 850 } });
  await ctx.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  const page = await ctx.newPage();
  page.setDefaultTimeout(7000);
  await page.goto(origin + '/testing/');
  await page.getByRole('link', { name: 'デシジョンテーブル', exact: true }).click();
  await page.getByRole('link', { name: /DT-QA-01/ }).click();
  const version = await page.locator('[data-version]').getAttribute('data-version');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.getByRole('link', { name: /QA-01-2 合格・スキップ混在/ }).click();
  assert.match(await page.locator('#record-QA-01-2').innerText(), /合格 1件・スキップ 1件/u);
  assert.match(await page.locator('#record-QA-01-3').innerText(), /未実施/u);

  await writeFile(file, JSON.stringify([result('QA-01-1', 'passed')]));
  const waiting = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Excelを書き出す', exact: true }).click();
  const download = await waiting;
  const sheets = workbookSheets(await readFile(await download.path()));
  assert.equal(workbookRows(sheets.get('目次')).find(({ B }) => B === '入力版').C, version);
  assert.equal(workbookRows(sheets.get('DT-QA-01')).find(({ B }) => B === 'QA-01-1').C, 'D');
  await page.getByRole('button', { name: '再取得', exact: true }).click();
  await page.getByRole('link', { name: /QA-01-1 A（合格）/ }).waitFor();
  const newVersion = await page.locator('[data-version]').getAttribute('data-version');
  assert.notEqual(newVersion, version);

  await writeFile(file, '{');
  await page.getByRole('button', { name: '再取得', exact: true }).click();
  await page.getByRole('alert').getByText(/直前に取得した入力版/u).waitFor();
  assert.equal(await page.locator('[data-version]').getAttribute('data-version'), newVersion);
  assert.equal(await page.getByRole('button', { name: 'Excelを書き出す', exact: true }).isEnabled(), true);
});
