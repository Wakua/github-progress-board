import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ganttSnapshot } from './gantt-fixture.mjs';
import { PHASE_NAMES } from '../dist/gantt-filter-model.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ executablePath:process.env.CHROMIUM_PATH, channel:process.env.CHROMIUM_PATH ? undefined : 'chrome' });
const directory = await mkdtemp(join(tmpdir(), 'gantt-phases-'));
const screens = process.env.GANTT_SCREEN_DIR;
const viewport = { width:800, height:830 };
const base = process.env.QA_BASE_URL ?? 'http://127.0.0.1:4435/';
const errors = [];
const release = '予約変更の提供';

async function seed(page, fixture = 'phases') {
  await page.goto(new URL('qa', base).href);
  await page.locator('#sample').selectOption(fixture);
  await page.locator('#apply').click();
  await page.locator('#result').getByText('設定した').waitFor();
  await page.getByRole('button', { name:'QAデータを準備して開く' }).click();
  await page.getByRole('tab', { name:'リリース', exact:true }).click();
}
async function download(page, name) {
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name:'HTMLを保存' }).click();
  const file = join(directory, name);
  await (await downloading).saveAs(file);
  return file;
}
async function expand(page) {
  const closed = page.locator('[data-parent][aria-expanded="false"]:visible');
  while (await closed.count()) await closed.first().click();
}
async function letters(page, expected) {
  const ids = await page.locator('[data-task]:visible').evaluateAll(rows =>
    rows.map(row => String.fromCharCode(64 + Number(row.dataset.task.split('/').at(-1)) - 500)).sort().join(''));
  assert.equal(ids, expected);
}
const selectOwner = (page, label) => page.getByRole('combobox', { name:'担当' }).selectOption({ label });
async function phases(page, names) {
  if (!await page.locator('.gantt-phases').isVisible()) await page.locator('.phase-menu').click();
  for (const name of PHASE_NAMES) await page.getByRole('checkbox', { name, exact:true }).setChecked(names.includes(name));
}
async function verify(page) {
  await expand(page);
  await letters(page,'ABCDEFGH');
  const bars = page.locator('.bar[data-phase]:visible');
  const fills = await bars.evaluateAll(elements => Object.fromEntries(elements.map(el => [el.dataset.phase, getComputedStyle(el).backgroundColor])));
  const swatches = await page.locator('.gantt-phases [data-phase]').evaluateAll(labels =>
    Object.fromEntries(labels.map(label => [label.dataset.phase, getComputedStyle(label, '::before').backgroundColor])));
  const colors = PHASE_NAMES.map(name => fills[name]);
  assert.ok(colors.every(Boolean));
  assert.equal(new Set(colors).size, PHASE_NAMES.length);
  assert.deepEqual(fills, swatches);
  for (const name of PHASE_NAMES) assert.ok(await page.locator('.gantt-phase-tag').getByText(name,{exact:true}).count());
  const task = page.getByRole('button',{name:/B 変更処理の実装の詳細/});
  const period = await page.locator('[data-bar$="/502"]').getAttribute('aria-label');
  const parentCount = await page.locator('[data-parent$="/500"] + .goal-metrics').innerText();

  if (!await page.locator('.gantt-phases').isVisible()) await page.locator('.phase-menu').click();
  await page.getByRole('checkbox',{name:'実装',exact:true}).uncheck();
  await letters(page,'ABCDEFGH');
  await page.getByRole('checkbox',{name:'実装',exact:true}).check();
  await expand(page);
  await selectOwner(page,'Codex');
  await letters(page,'ABCDG');
  assert.equal(await page.locator('.gantt-filter-empty').textContent(), '一致 3件・条件外の前提 2件');
  await selectOwner(page,'担当未定');
  await letters(page,'EH');
  await selectOwner(page,'すべて');
  await phases(page,['実装','検証']);
  await letters(page,'ABCDH');
  await selectOwner(page,'Codex');
  await letters(page,'ABCD');
  assert.equal(await page.locator('[data-bar$="/502"]').getAttribute('aria-label'),period);
  assert.equal(await page.locator('[data-parent$="/500"] + .goal-metrics').innerText(),parentCount);
  await task.click();
  const details = page.getByRole('dialog');
  await details.getByRole('button',{name:/A 変更画面の設計/}).click();
  await details.getByRole('heading',{name:/A 変更画面の設計/}).waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await task.evaluate(node => node === document.activeElement));
  await selectOwner(page,'担当未定');
  await letters(page,'H');
  await phases(page,['実装']);
  await letters(page,'');
  await page.getByText('該当する作業はありません',{exact:true}).waitFor();
  await selectOwner(page,'すべて');
  await letters(page,'ABC');
}

try {
  const page = await browser.newPage({viewport});
  page.on('pageerror', error => errors.push(error.message));
  await seed(page);
  await page.getByRole('button',{name:release+'の詳細',exact:true}).click();
  const saved = await download(page,'phases.html');
  if (screens) {
    await expand(page);
    await page.locator('.gantt[data-milestone]').evaluate(el=>el.scrollIntoView({block:'start'}));
    await page.locator('.gantt[data-milestone]').screenshot({path:resolve(screens,'after-03-board-phases.jpg'),type:'jpeg',quality:60});
  }
  await verify(page);
  await selectOwner(page,'Codex');
  await letters(page,'AB');
  await page.getByRole('tab',{name:'要対応',exact:true}).click();
  await page.getByRole('tab',{name:'リリース',exact:true}).click();
  await letters(page,'AB');
  assert.equal(await page.getByRole('combobox',{name:'担当'}).locator('option:checked').innerText(),'Codex');
  const old = await page.locator('.gantt[data-milestone]').elementHandle();
  await page.route('**/api/github/refresh', route => route.fulfill({
    json:ganttSnapshot('phases', 10, '2026-11-02T00:01:00Z'),
  }));
  await page.getByRole('button',{name:'GitHubを再取得',exact:true}).click();
  await page.waitForFunction(card => !card.isConnected, old);
  await letters(page,'AB');
  assert.equal(await page.getByRole('combobox',{name:'担当'}).locator('option:checked').innerText(),'Codex');

  await page.getByRole('button',{name:'計画全体',exact:true}).click();
  await expand(page);
  await selectOwner(page,'担当未定');
  await letters(page,'EH');
  const plan = await download(page,'plan.html');

  const offline = await browser.newPage({viewport,offline:true});
  const requests = [];
  offline.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
  offline.on('pageerror', error => errors.push(error.message));
  await offline.goto(pathToFileURL(saved).href);
  if (screens) {
    await expand(offline);
    await offline.locator('.gantt').screenshot({path:resolve(screens,'after-04-html-phases.jpg'),type:'jpeg',quality:60});
  }
  await verify(offline);
  await offline.setViewportSize({width:320,height:660});
  assert.equal(await offline.evaluate(() => document.documentElement.scrollWidth),320);
  await offline.setViewportSize(viewport);
  await offline.goto(pathToFileURL(plan).href);
  await expand(offline);
  await letters(offline,'ABCDEFGH');
  await selectOwner(offline,'Codex');
  await letters(offline,'BDG');
  await selectOwner(offline,'すべて');
  await phases(offline,['実装','検証']);
  await selectOwner(offline,'Codex');
  await letters(offline,'ABCD');
  assert.deepEqual(requests,[]);

  if (screens) {
    await mkdir(screens,{recursive:true});
    await seed(page,'audio-plan');
    await page.getByRole('button',{name:'音源納品の詳細',exact:true}).click();
    await page.getByRole('button',{name:/ゲーム用ループ音源の納品$/}).click();
    await page.locator('.gantt[data-milestone]').evaluate(el=>el.scrollIntoView({block:'start'}));
    await page.screenshot({path:resolve(screens,'after-01-board.jpg'),type:'jpeg',quality:60});
    await offline.setViewportSize(viewport);
    await offline.goto(pathToFileURL(await download(page,'audio-plan.html')).href);
    await offline.screenshot({path:resolve(screens,'after-02-html.jpg'),type:'jpeg',quality:60});
  }
  assert.deepEqual(errors,[]);
  console.log('通常画面と保存HTMLで、色と工程名、複合絞り込み、0件からの復帰、詳細と親の件数、タブ復帰と再取得を確認した。');
} finally {
  await browser.close();
  await rm(directory,{recursive:true,force:true});
}
