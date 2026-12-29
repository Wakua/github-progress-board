import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { STORAGE_KEY } from '../dist/workspace.mjs';
import { densityWorkspace } from './gantt-density-fixture.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const folder = await mkdtemp(join(tmpdir(), 'gantt-width-'));
const viewport = { width: 800, height: 680 };
const errors = [];

async function open(page) {
  await page.reload();
  const all = page.getByRole('button', { name: /新川市.*の全作業/ });
  if (await all.count()) await all.click();
  await page.locator('.name-grip').waitFor();
}

async function check(page) {
  const grip = page.getByRole('separator', { name: '作業名の列幅' });
  const width = () => page.locator('.name-header').evaluate(el => el.offsetWidth);
  const dates = () => page.locator('[data-bar]').evaluateAll(bars => bars.map(el => el.getAttribute('aria-label')));
  const original = await dates();
  async function drag(delta, cancel = false) {
    const { x, y, width } = await grip.boundingBox();
    await page.mouse.move(x + width / 2, y + 20);
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + delta, y + 20, { steps: 5 });
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
  }
  async function resize(size) {
    await page.setViewportSize({ ...viewport, width: size });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }

  assert.equal(await width(), 308);
  const firstNames = page.locator('.task-name').evaluateAll(names => names.slice(0, 2).every(name => name.scrollWidth > name.clientWidth));
  assert.ok(await firstNames);
  await drag(226);
  assert.equal(await width(), 534);
  assert.ok(await page.locator('.task-name').evaluateAll(names => names.slice(0, 2).every(name => name.scrollWidth <= name.clientWidth)));
  assert.equal(await page.locator('.name').first().evaluate(name => name.offsetWidth), 534);
  await open(page);
  assert.equal(await width(), 534);
  await drag(-100, true);
  assert.equal(await width(), 534);
  await grip.dblclick();
  assert.equal(await width(), 308);
  await open(page);
  assert.equal(await width(), 308);

  // The grip is reachable in the tab order and arrow keys do not scroll the ruler.
  await page.locator('.timeline-scroll').focus();
  await page.keyboard.press('Shift+Tab');
  assert.ok(await grip.evaluate(el => el === document.activeElement));
  const scroll = () => page.locator('.timeline-ruler').evaluate(el => el.scrollLeft);
  const left = await scroll();
  await page.keyboard.press('ArrowLeft');
  assert.equal(await width(), 300);
  assert.equal(await scroll(), left);
  await page.keyboard.press('ArrowRight');
  assert.equal(await width(), 308);
  await page.keyboard.press('ArrowRight');
  await open(page);
  assert.equal(await width(), 316);
  await page.locator('.wide-theme').click();
  await drag(470);
  assert.equal(await width(), 554);
  await resize(390);
  assert.equal(await width(), 267);
  assert.equal(await grip.getAttribute('aria-valuenow'), '267');
  await resize(800);
  assert.equal(await width(), 554);
  await resize(320);
  assert.equal(await width(), 216);
  await drag(-200);
  assert.equal(await width(), 144);
  await grip.press('Enter');
  assert.equal(await width(), 182);
  await page.locator('[data-scale="month"]').click();
  assert.equal(await width(), 108);
  await grip.press('ArrowRight');
  assert.equal(await width(), 116);
  await grip.press('Enter');
  await resize(1366);
  assert.equal(await width(), 384);
  await drag(650);
  assert.equal(await width(), 720);
  await drag(-700);
  assert.equal(await width(), 256);
  assert.deepEqual(await dates(), original);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await grip.press('Enter');
}

try {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', route => route.fulfill({ status: 503 }));
  await page.clock.setFixedTime(new Date('2027-03-10T01:00:00Z'));
  const fixture = JSON.stringify(densityWorkspace(false))
    .replaceAll('駐輪場の登録', '貸出先の駐輪場と利用できる自転車の台数を登録する')
    .replaceAll('空き台数の同期', '貸出先の駐輪場と利用できる自転車の台数を照合する');
  await page.addInitScript(([key, json]) => {
    localStorage.setItem(key, json);
    localStorage.setItem('progress-tool.view.v1', JSON.stringify({ tab:'release' }));
  }, [STORAGE_KEY, fixture]);
  await page.goto(process.env.QA_BASE_URL || 'http://127.0.0.1:4435/');
  await page.getByRole('button', { name: /新川市.*の全作業/ }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'HTMLを保存' }).click();
  const file = join(folder, 'gantt.html');
  await (await download).saveAs(file);
  await check(page);

  const saved = await browser.newPage({ offline: true, viewport });
  saved.on('pageerror', error => errors.push(error.message));
  saved.on('request', request => { if (/^https?:/.test(request.url())) errors.push(request.url()); });
  await saved.goto(pathToFileURL(file).href);
  await check(saved);
  await saved.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked'); } });
  });
  await saved.setViewportSize(viewport);
  await open(saved);
  await saved.locator('.name-grip').press('ArrowLeft');
  await saved.locator('input[type="search"]').fill('貸出先');
  assert.equal(await saved.locator('.name-header').evaluate(el => el.offsetWidth), 300);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await rm(folder, { recursive:true, force:true });
}
