import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ganttSnapshot } from './gantt-fixture.mjs';
import { qaWorkspace } from './local-github-fixture.mjs';
import { STORAGE_KEY } from '../dist/workspace.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const directory = await mkdtemp(join(tmpdir(), 'gantt-ruler-'));
const screens = process.env.GANTT_SCREEN_DIR;
const viewport = { width: 800, height: 660 };
const errors = [];
const requests = [];
const failures = [];

const measure = page => page.locator('.row.header').evaluate(header => {
  const dates = header.querySelector('.dates').getBoundingClientRect();
  const track = document.querySelector('.track:has(.bar)').getBoundingClientRect();
  const rect = header.getBoundingClientRect();
  const title = document.querySelector('.gantt .title-row').getBoundingClientRect();
  const body = document.querySelector('.timeline-scroll');
  const bodyRect = body.getBoundingClientRect();
  const front = document.elementFromPoint(bodyRect.right - 12, 16);
  return {
    top: rect.top, bottom: rect.bottom, titleBottom: title.bottom, bodyBottom: bodyRect.bottom,
    axisOffset: dates.left - track.left, axisWidth: dates.width - track.width,
    x: body.scrollLeft, maxX: body.scrollWidth - body.clientWidth,
    pageWidth: document.documentElement.scrollWidth, rulerFront: header.contains(front),
  };
});

async function settle(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function expand(page) {
  const goal = page.getByRole('button', { name: /ゲーム用ループ音源の納品$/ });
  if (await goal.getAttribute('aria-expanded') === 'false') await goal.click();
  const closed = page.locator('[data-parent][aria-expanded="false"]:visible');
  while (await closed.count()) await closed.first().click();
}
async function verifyRuler(page, surface) {
  await expand(page);
  for (const scale of ['day', 'week', 'month']) {
    await page.locator(`button[data-scale="${scale}"]`).click();
    await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page);
    const initial = await measure(page);
    assert.ok(initial.top >= initial.titleBottom, `${surface} ${scale} starts below the title`);
    assert.equal(initial.pageWidth, viewport.width, `${surface} ${scale} page fits the viewport`);
    assert.ok(initial.maxX > 0, `${surface} ${scale} has horizontal overflow`);
    await page.locator('.timeline-scroll').evaluate(body => {
      body.scrollLeft = body.scrollWidth;
      const y = body.getBoundingClientRect().bottom + window.scrollY - window.innerHeight + 32;
      window.scrollTo(0, y);
    });
    await settle(page);
    const actual = await measure(page);
    if (scale === 'day' && screens) await page.screenshot({ path: join(screens, `${surface}-ruler.jpg`), type: 'jpeg', quality: 60 });
    const label = `${surface} ${scale}`;
    const check = (pass, description) => { if (!pass) failures.push(`${label} ${description}`); };
    check(actual.x === actual.maxX, 'scrolls horizontally to the end');
    check(Math.abs(actual.top) < 1, `keeps the ruler visible near the last rows (top ${actual.top})`);
    check(actual.titleBottom <= 0 && actual.rulerFront, 'keeps the ruler in front after the title scrolls out');
    check(actual.bottom <= actual.bodyBottom, 'keeps the ruler within the chart');
    check(Math.abs(actual.axisOffset) < 1 && Math.abs(actual.axisWidth) < 1,
      `aligns the date axis with the bars (offset ${actual.axisOffset}, width difference ${actual.axisWidth})`);

    if (scale === 'day') {
      const task = page.getByRole('button', { name: /説明を書くの詳細/ });
      const dialog = page.getByRole('dialog');
      await task.press('Enter');
      await dialog.getByRole('heading', { name: /説明を書く/ }).waitFor();
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      assert.ok(await task.evaluate(element => element === document.activeElement), label + ' restores task focus');
      assert.equal((await measure(page)).x, actual.x, label + ' retains horizontal scroll after closing details');

      const horizontal = page.locator('.timeline-scroll');
      await horizontal.evaluate(body => {
        body.focus({ preventScroll: true });
        body.dataset.scrollEnded = 'false';
        body.addEventListener('scrollend', () => { body.dataset.scrollEnded = 'true'; }, { once: true });
      });
      await page.keyboard.press('ArrowLeft');
      await page.waitForFunction(() => document.querySelector('.timeline-scroll').dataset.scrollEnded === 'true');
      await settle(page);
      const keyboard = await measure(page);
      check(keyboard.x < actual.x && Math.abs(keyboard.axisOffset) < 1, 'keeps the same horizontal position after keyboard scroll');

      const body = await horizontal.boundingBox();
      await page.mouse.move(body.x + body.width - 12, 16);
      await page.mouse.wheel(-190, 0);
      await page.waitForFunction(x => document.querySelector('.timeline-scroll').scrollLeft <= x - 189, keyboard.x);
      await settle(page);
      const wheel = await measure(page);
      check(Math.abs(wheel.x - (keyboard.x - 190)) < 1 && Math.abs(wheel.axisOffset) < 1,
        'scrolls the time axis by the same distance as a horizontal wheel over the ruler');
    }
  }
}

async function verifyFocusBelowRuler(page, surface) {
  const firstTask = page.getByRole('button', { name: /出力テストの詳細/ });
  const lastGoal = page.locator('[data-parent$="/350"]');
  const cases = [
    { name: 'task', height: 500, previous: firstTask,
      next: page.getByRole('button', { name: /正式納品の詳細/ }) },
    { name: 'goal', height: 500, previous: lastGoal,
      next: page.locator('.goal-issue[href$="/350"]') },
    { name: 'link', height: 660, previous: page.locator('.goal-issue[href$="/300"]'),
      next: firstTask, x: 8 },
  ];
  await page.locator('button[data-scale="day"]').click();
  for (const { name, height, previous, next, x } of cases) {
    await page.setViewportSize({ width: 800, height });
    await next.evaluate((control, x) => {
      const timeline = control.closest('.timeline-scroll');
      timeline.scrollLeft = x ?? Math.floor((timeline.scrollWidth - timeline.clientWidth) / 2);
      control.focus({ preventScroll: true });
    }, x);
    await previous.evaluate(control => window.scrollBy(0, control.getBoundingClientRect().top - 4));
    await settle(page);
    const visibility = () => previous.evaluate(control => {
      const timeline = control.closest('.timeline-scroll');
      const ruler = timeline.parentElement.querySelector('.row.header').getBoundingClientRect();
      const rect = control.getBoundingClientRect();
      const front = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return { x: timeline.scrollLeft, top: rect.top, rulerBottom: ruler.bottom, visible: control.contains(front) };
    });
    const label = surface + ' ' + name;
    const before = await visibility();
    assert.ok(before.x > 0 && before.top < before.rulerBottom && !before.visible,
      label + ' starts with the previous control behind the ruler: ' + JSON.stringify(before));
    await page.keyboard.press('Shift+Tab');
    await settle(page);
    assert.ok(await previous.evaluate(control => control === document.activeElement), label + ' receives focus');
    const after = await visibility();
    if (after.top < after.rulerBottom || !after.visible) {
      failures.push(label + ' becomes visible below the ruler on Shift+Tab: ' + JSON.stringify(after));
    }
    assert.equal(after.x, before.x, label + ' retains horizontal scroll when revealing the control');
  }
}

try {
  if (screens) await mkdir(screens, { recursive: true });
  const page = await browser.newPage({ viewport });
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', route => route.fulfill({ status: 503 }));
  const snapshot = ganttSnapshot('audio-plan-ruler', null, '2026-11-02T00:00:00Z');
  const workspace = qaWorkspace();
  workspace.projects = workspace.projects.slice(0, 1);
  const project = workspace.projects[0];
  project.repositoryUrl = snapshot.repositoryUrl;
  project.githubSnapshot = { ...snapshot, projectId: project.id };
  await page.goto(new URL('qa-clock', process.env.QA_BASE_URL || 'http://127.0.0.1:4435/').href);
  await page.evaluate(([key, value]) => localStorage.setItem(key, JSON.stringify(value)), [STORAGE_KEY, workspace]);
  await page.reload();
  await page.locator('#qa-clock').evaluate(clock => { clock.hidden = true; });
  await page.getByRole('tab', { name: 'リリース', exact: true }).click();
  await page.getByRole('button', { name: '音源納品の詳細', exact: true }).click();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'HTMLを保存' }).click();
  const file = join(directory, 'gantt-ruler.html');
  await (await downloaded).saveAs(file);
  if (screens) await copyFile(file, join(screens, 'gantt-ruler.html'));
  await verifyRuler(page, 'board');
  await verifyFocusBelowRuler(page, 'board');

  const offline = await browser.newPage({ viewport, offline: true });
  offline.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
  offline.on('pageerror', error => errors.push(error.message));
  await offline.goto(pathToFileURL(file).href);
  await verifyRuler(offline, 'offline');
  await verifyFocusBelowRuler(offline, 'offline');
  assert.deepEqual(requests, [], 'offline HTML makes no web requests');
  assert.deepEqual(errors, [], 'no browser errors');
  assert.deepEqual(failures, []);
  console.log('Gantt ruler browser QA passed on the board and exported HTML');
} finally {
  await browser.close();
  await rm(directory, { recursive: true, force: true });
}
