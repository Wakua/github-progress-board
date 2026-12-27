import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { STORAGE_KEY } from '../dist/workspace.mjs';
import { verifyAdjustment } from './gantt-adjustment-browser-qa.mjs';
import { verifyLocalDates } from './gantt-dates-browser-qa.mjs';
import { verifyCalendar } from './gantt-calendar-browser-qa.mjs';
import { densityWorkspace, pathsWorkspace } from './gantt-density-fixture.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const base = process.env.QA_BASE_URL || 'http://127.0.0.1:4435/';
const folder = await mkdtemp(join(tmpdir(), 'density-'));
const errors = [];
const sizes = [[1366,768], [390,844], [800,750], [1280,720], [1024,768], [1440,900], [1600,900]];

function measure(chart) {
  const rect = e => e.getBoundingClientRect();
  const rows = [...chart.querySelectorAll('.row:has(.task-button)')];
  const top = rect(chart.querySelector('.timeline-ruler')).bottom;
  const bottom = Math.min(innerHeight, rect(chart.querySelector('.wide-readout')).top, rect(chart.querySelector('.legend')).top);
  const visible = rows.filter(row => rect(row).top >= top - 0.01 && rect(row).bottom <= bottom + 0.01);
  const clipped = [...chart.querySelectorAll('.task-name,.wide-owner')].filter(el => el.scrollWidth > el.clientWidth + 1);
  const number = index => Number(visible.at(index)?.querySelector('.task-button').dataset.task.split('/').at(-1));
  return { count:visible.length, last:number(-1), previous:number(-2), clipped:clipped.map(el => el.innerText), overflow:document.documentElement.scrollWidth > innerWidth };
}

async function checkLastRow(page, chart, before, width) {
  const task = id => chart.locator('[data-task$="/'+id+'"]');
  let target = task(before.last);
  const check = async () => {
    // Allow Chrome to deliver pointer events triggered by closing the dialog.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const id = (await target.getAttribute('data-task')).split('/').at(-1);
    assert.equal((await chart.locator('.wide-readout').innerText()).split(' ')[0], '#' + id);
    assert.equal(await target.locator('..').evaluate(el => el.closest('.row').classList.contains('wide-highlight')), true);
    const current = await chart.evaluate(measure);
    assert.ok(current.count >= before.count, JSON.stringify({width,before,current}));
    console.log('focus',width,await target.getAttribute('data-task'),current.count);
    assert.ok(await target.evaluate(button => {
      const r = button.getBoundingClientRect();
      return button === document.activeElement && getComputedStyle(button).outlineStyle !== 'none' &&
        [r.top + 1, r.bottom - 1].every(y => button.contains(document.elementFromPoint(r.left + 4,y)));
    }), 'フォーカス枠と作業名 #' + before.last);
  };
  const other = task(504);
  const pos = await other.boundingBox();
  await page.mouse.move(pos.x + 18, pos.y + 8);
  await task(before.previous).evaluate(el => el.focus({preventScroll:true}));
  for (let n = 0; n < 4; n++) {
    await page.keyboard.press('Tab');
    if (await target.evaluate(el => el === document.activeElement)) break;
  }
  await check();
  await page.keyboard.press('Enter');
  assert.ok((await page.locator('dialog[open] h2').innerText()).includes('#' + before.last));
  await page.keyboard.press('Escape');
  await check();
  await page.mouse.move(pos.x + 19, pos.y + 8);
  assert.match(await chart.locator('.wide-readout').innerText(), /^#504 /);
  assert.ok(await target.evaluate(el => document.activeElement === el));
  const edges = chart.locator('path.incident');
  assert.ok(await edges.count() > 0);
  assert.ok(await edges.evaluateAll(paths => paths.every(p =>
    p.dataset.from.endsWith('/504') || p.dataset.to.endsWith('/504'))));
  await page.mouse.move(1,1);
  await check();
  if (await task(before.last + 1).count()) {
    target = task(before.last + 1);
    for (let n = 0; n < 4; n++) {
      await page.keyboard.press('Tab');
      if (await target.evaluate(el => el === document.activeElement)) break;
    }
    await check();
    await page.keyboard.press('Enter');
    assert.ok((await page.locator('dialog[open] h2').innerText()).includes('#' + (before.last + 1)));
    await page.keyboard.press('Escape');
    await check();
  }
  await chart.locator('.wide-theme').evaluate(el => el.focus({preventScroll:true}));
}

async function verify(page, count, surface) {
  const chart = page.locator('.gantt-wide');
  const toggle = chart.locator('.wide-fold');
  if (surface === 'offline' && await toggle.innerText() === 'すべて展開') await toggle.click();
  assert.equal(await chart.locator('.task-button:visible').count(), count);
  const bars = () => chart.locator('[data-bar]').evaluateAll(items => items.map(item => item.getAttribute('aria-label')));
  const dates = await bars();
  for (const [width,height] of sizes) {
    await page.setViewportSize({width,height});
    if (surface === 'offline') {
      await page.reload();
      assert.equal(await page.evaluate(() => scrollY), 0);
    } else if (width !== 1366) await chart.evaluate(el => el.scrollIntoView());
    const target = width <= 800 ? 19 : width === 1280 ? 22 : Math.min(25,count);
    for (const dark of [false,true]) {
      await page.mouse.move(2,2);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await chart.evaluate(el => el.classList.contains('wide-dark')), dark);
      const m = await chart.evaluate(measure);
      const axisWidth = await chart.locator('.timeline-scroll').evaluate(el =>
        el.clientWidth - parseFloat(getComputedStyle(el.closest('.timeline-frame')).getPropertyValue('--column-gap')) -
        el.closest('.timeline-frame').querySelector('.name-header').getBoundingClientRect().width);
      console.log(surface, count, width, dark ? 'dark' : 'light', m, '時間軸',axisWidth);
      const expectedWidth = {800:484,1366:974,1440:1048,1600:1208}[width];
      if (expectedWidth) assert.equal(axisWidth,expectedWidth);
      assert.ok(m.count >= target);
      assert.deepEqual(m.clipped, []);
      assert.equal(m.overflow, false);
      assert.deepEqual(await bars(), dates);
      if (width === 1366 || width === 390) {
        if (count === 24) assert.ok(m.last >= (width === 1366 ? 524 : 519));
        await checkLastRow(page, chart, m, width);
      }
      await chart.locator('.wide-theme').click();
      if (surface === 'offline') await page.evaluate(() => window.scrollTo(0,0));
      else await chart.evaluate(el => el.scrollIntoView());
    }
  }
  const task = chart.locator('[data-task$="/502"]');
  await task.focus();
  assert.match(await chart.locator('.wide-readout').innerText(), /黒田.*60%.*2027\/03\/10.*2027\/03\/11/);
  await task.press('Enter');
  assert.match(await page.locator('dialog[open]').innerText(), /2027\/03\/11[\s\S]*60%[\s\S]*黒田/);
  await page.keyboard.press('Escape');
  await toggle.click();
  assert.equal(await chart.locator('.task-button:visible').count(), 0);
  await toggle.click();
  assert.equal(await chart.locator('.task-button:visible').count(), count);
  return dates;
}

async function verifyFilters(page) {
  const query = page.locator('.gantt-search input');
  async function check(direct, previous) {
    const tasks = page.locator('[data-task]:visible');
    const rows = await tasks.evaluateAll(items => items.map(row => [
      Number(row.dataset.task.split('/').at(-1)), Boolean(row.querySelector('.gantt-prerequisite')),
    ]));
    assert.deepEqual(rows.filter(([, prior]) => !prior).map(([id]) => id), direct);
    assert.deepEqual(rows.filter(([, prior]) => prior).map(([id]) => id), previous);
  }
  await query.fill('動作確認');
  await check([504,505,506,507], [501,502,503]);
  await query.fill('利用証を用意');
  await check([503,505,507], []);
  await query.fill('電子錠の接続');
  await check([502,504], [501]);
  await query.clear();
  await page.locator('.gantt-owner select').selectOption({label:'荒井'});
  await check([501,504,505], [502,503]);
  await page.locator('[data-f=route]').click();
  await query.fill('連携版の受渡');
  await check([506], [501,502,504]);
  await page.locator('[data-f=all]').click();
  await check([501,502,503,504,505,506,507], []);
}

async function verifyPaths(page) {
  const task = n => page.locator('[data-task$="/'+n+'"]');
  const dialog = page.locator('dialog[open]');
  const read = () => page.locator('[data-bar]').evaluateAll(items => items.map(el => el.getAttribute('aria-label')));
  const before = await read();
  assert.deepEqual(await page.locator('.task-button:has(.critical-mark)').evaluateAll(rows =>
    rows.map(row => Number(row.dataset.task.split('/').at(-1)))), [501,502,504,506]);
  const lines = page.locator('path[data-pair]');
  const visible = () => lines.evaluateAll(nodes => nodes.filter(n => getComputedStyle(n).visibility === 'visible').length);
  await page.mouse.move(1,1);
  assert.equal(await page.locator('path.critical-edge').count(), 3);
  assert.equal(await visible(), 3);
  const all = page.getByRole('button', {name:'全前提線'});
  await all.click();
  assert.equal(await visible(), await lines.count());
  assert.ok(await visible() > 3);
  await all.click();
  await task(505).focus();
  assert.ok(await visible() > 3);
  await page.getByRole('button', {name:/前提 5組/}).click();
  assert.equal(await dialog.locator('[data-relation]').count(),5);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-bar$="/506"].critical.point').count(),1);
  assert.equal(await task(504).locator('.path-note').innerText(), '前提待ち');
  assert.equal(await task(504).locator('.owner-conflict').innerText(), '重複');
  assert.equal(await task(502).locator('.owner-conflict').count(),0);
  for (const [n,label] of [[504,'統合テスト'],[505,'システムテスト'],[507,'検証']]) {
    assert.equal(await task(n).locator('.gantt-phase-tag').textContent(), label);
  }
  await task(504).click();
  assert.match(await dialog.innerText(), /担当の重複[\s\S]*03\/12[\s\S]*03\/15[\s\S]*前提待ち[\s\S]*#501[\s\S]*#502/);
  await dialog.locator('.conflicts [data-follow$="/505"]').click();
  assert.match(await dialog.locator('h2').innerText(), /#505/);
  await dialog.getByRole('button',{name:'戻る'}).click();
  await dialog.locator('[data-follow$="/501"]').click();
  assert.match(await dialog.locator('.conflicts').innerText(),/03\/11[\s\S]*#505/);
  await page.keyboard.press('Escape');
  await task(506).click();
  assert.match(await dialog.innerText(),/残り\s*0日[\s\S]*余裕\s*0日[\s\S]*クリティカルパス/);
  await page.keyboard.press('Escape');
  await page.locator('.wide-theme').click();
  await page.locator('button[data-scale="day"]').click();
  await page.locator('button[data-scale="month"]').click();
  assert.deepEqual(await read(),before);
  await verifyFilters(page);
  assert.deepEqual(await read(),before);
  if (!await page.locator('.gantt-phases').isVisible()) await page.locator('.phase-menu').click();
  for (const checkbox of await page.locator('.gantt-phases input:not([data-gantt-filter="検証"])').all()) await checkbox.uncheck();
  for (const n of [504,505,507]) assert.ok(await task(n).isVisible());
  return before;
}

try {
  for (const count of [24,72,7]) {
    const page = await browser.newPage({viewport:{width:1366,height:768}});
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/**', route => route.fulfill({status:503}));
    await page.clock.setFixedTime(new Date('2027-03-10T01:00:00Z'));
    const workspace = count === 7 ? pathsWorkspace() : densityWorkspace(count === 72);
    await page.addInitScript(([key, value]) => {
      localStorage.setItem(key, JSON.stringify(value));
      localStorage.setItem('progress-tool.view.v1', JSON.stringify({tab:'release'}));
    }, [STORAGE_KEY,workspace]);
    await page.goto(base);
    await page.getByRole('button',{name:/新川市.*の全作業/}).click();
    const inspect = count === 7 ? verifyPaths : verify;
    const dates = await inspect(page, count, 'board');
    const download = page.waitForEvent('download');
    await page.getByRole('button', {name:'HTMLを保存'}).click();
    const file = join(folder, count+'.html');
    await (await download).saveAs(file);
    await page.close();
    const saved = await browser.newPage({offline:true,viewport:{width:1366,height:768}});
    saved.on('pageerror', error => errors.push(error.message));
    saved.on('request', req => { if (/^https?:/.test(req.url())) errors.push(req.url()); });
    await saved.goto(pathToFileURL(file).href);
    assert.deepEqual(await inspect(saved, count, 'offline'), dates);
    await saved.close();
  }
  await verifyCalendar(browser,base,folder,errors);
  await verifyLocalDates(browser,base,folder,errors);
  await verifyAdjustment(browser,base,folder,errors);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await rm(folder, {recursive:true,force:true});
}
