import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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

async function openWideTableFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'gpb-dt-keyboard-'));
  const input = join(dir, 'design');
  let server;
  let browser;
  t.after(async () => {
    await browser?.close();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await server?.bugClosed;
    await rm(dir, { recursive: true, force: true });
  });
  await cp(new URL('../docs/verification/296/DT/', import.meta.url), join(input, 'DT'), { recursive: true });
  server = createProgressServer({ repositories: [], dataDir: join(dir, 'bugs'),
    testDataDir: join(dir, 'testing'), decisionTableDir: input });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const library = process.env.PLAYWRIGHT_MODULE;
  const { chromium } = await import(library ? pathToFileURL(resolve(library)).href : 'playwright');
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  return { page, origin, input };
}

test('横に長い比較表の判定リンクとフォーカス枠がTabの往復で隠れない', async t => {
  const { page, origin, input } = await openWideTableFixture(t);
  const cases = Array.from({ length: 8 }, (_, index) => result('CI-07-' + (index + 1), 'passed'));
  await writeFile(join(input, '実施結果.json'), JSON.stringify(cases));
  const failures = [];
  const layouts = [[390, 760], [768, 760], [1360, 760], [390, 740], [1040, 740]];
  for (const [width, height] of layouts) {
    if (width === 390 && height === 740) await rm(join(input, '実施結果.json'));
    await page.setViewportSize({ width, height });
    await page.goto(origin + '/testing/');
    await page.getByRole('link', { name: 'デシジョンテーブル', exact: true }).click();
    await page.getByRole('link', { name: /^DT-CI-07 /u }).click();
    const verdicts = page.locator('.comparison .verdict');
    await verdicts.first().waitFor();
    assert.equal(await verdicts.count(), 8);
    for (let step = 0; step < 15 && !await verdicts.first().evaluate(node => node === document.activeElement); step++) {
      await page.keyboard.press('Tab');
    }
    const sequence = [...Array.from({ length: 8 }, (_, index) => index), 6, 5, 4, 3, 2, 1, 0];
    for (const [step, index] of sequence.entries()) {
      if (step > 0) await page.keyboard.press(step <= 7 ? 'Tab' : 'Shift+Tab');
      const visible = await verdicts.nth(index).evaluate(async node => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const region = node.closest('.table-scroll');
        const sticky = node.closest('tr').querySelector('th[scope="row"]');
        const bounds = region.getBoundingClientRect();
        const box = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        const margin = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
        const left = Math.max(bounds.left + region.clientLeft, sticky.getBoundingClientRect().right);
        const right = bounds.left + region.clientLeft + region.clientWidth;
        const mid = (box.top + box.bottom) / 2;
        return node === document.activeElement && style.outlineStyle !== 'none' &&
          box.left - margin >= left - 0.5 && box.right + margin <= right + 0.5 &&
          [box.left + 2, (box.left + box.right) / 2, box.right - 2].every(x => document.elementFromPoint(x, mid) === node);
      });
      if (!visible) failures.push([width, height, step <= 7 ? 'Tab' : 'Shift+Tab', 'CI-07-' + (index + 1)]);
    }
    await page.keyboard.press('Enter');
    assert.equal(new URL(page.url()).hash, '#record-CI-07-1');
  }
  assert.deepEqual(failures, []);
});

test('実施記録から戻って比較を続け、表一覧では最後に開いた表へ戻る', async t => {
  const { page, origin } = await openWideTableFixture(t);
  await page.setViewportSize({ width: 390, height: 740 });
  await page.goto(origin + '/testing/decision-tables.html');
  await page.getByRole('link', { name: /^DT-CI-07 /u }).press('Enter');
  const summary = page.getByText('条件マトリクスを開く', { exact: true });
  await summary.press('Enter');
  await page.keyboard.press('Shift+Tab');
  const last = page.getByRole('link', { name: /^CI-07-8 未実施/u });
  assert.ok(await last.evaluate(node => document.activeElement === node));
  const position = node => node.closest('.table-scroll').scrollLeft;
  const compareOffset = await last.evaluate(position);
  assert.ok(compareOffset > 0);
  await page.keyboard.press('Enter');
  assert.equal(new URL(page.url()).hash, '#record-CI-07-8');
  await page.goBack();
  assert.ok(await summary.evaluate(node => node.parentElement.open));
  assert.ok(await last.evaluate(node => document.activeElement === node));
  assert.equal(await last.evaluate(position), compareOffset);
  await page.keyboard.press('Tab');
  assert.ok(await summary.evaluate(node => document.activeElement === node));

  await page.setViewportSize({ width: 768, height: 740 });
  await page.getByRole('link', { name: /^CI-07-6 未実施/u }).click();
  const selected = page.locator('#record-CI-07-6.record-target');
  await selected.waitFor();
  assert.equal(await selected.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(227, 241, 255)');
  await page.goBack();
  assert.equal(await page.locator('.record-target').count(), 0);
  await page.goForward();
  await selected.waitFor();
  assert.equal(await page.locator('.record-target').count(), 1);
  assert.ok(await selected.evaluate(node => document.activeElement === node));

  await page.goto(origin + '/testing/decision-tables.html');
  const finalTable = page.getByRole('link', { name: /^DT-CI-21 /u });
  await finalTable.focus();
  const indexOffset = await page.evaluate(() => scrollY);
  assert.ok(indexOffset > 0);
  await finalTable.press('Enter');
  await page.getByRole('link', { name: '表一覧へ', exact: true }).press('Enter');
  assert.ok(await finalTable.evaluate(node => document.activeElement === node));
  assert.equal(await page.evaluate(() => scrollY), indexOffset);
});

test('条件マトリクスで確認しない記号と空欄の意味を読める', async t => {
  const { page, origin } = await openWideTableFixture(t);
  await page.goto(origin + '/testing/decision-tables.html');
  await page.getByRole('link', { name: /^DT-CI-03 /u }).click();
  await page.getByText('条件マトリクスを開く', { exact: true }).click();
  const legend = page.getByText('「ー」はこのケースで確認しない項目。空欄はその値を選択しないことを示す。', { exact: true });
  await legend.waitFor();
  const matrix = page.getByRole('table', { name: /条件マトリクス/u });
  assert.equal(await matrix.getByRole('row').filter({ hasText: '取り込まない列' }).getByRole('cell', { name: 'ー', exact: true }).count(), 1);
  await page.getByRole('link', { name: '表一覧へ', exact: true }).click();
  await page.getByRole('link', { name: /^DT-CI-01 /u }).click();
  await page.getByText('条件マトリクスを開く', { exact: true }).click();
  assert.equal(await legend.count(), 0);
});
