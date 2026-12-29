import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { densityWorkspace } from './gantt-density-fixture.mjs';
import { STORAGE_KEY } from '../dist/workspace.mjs';

function countWorkspace() {
  const w = densityWorkspace(false);
  const s = w.projects[0].githubSnapshot;
  s.fetchedAt='2027-03-10T00:00:00Z';
  for (const [i, issue] of s.planning.issues.entries()) {
    const p = issue.projects[0];
    const b = s.planning.schedule.issues[i];
    const data = b.projects[0];
    p.priority = i%4 === 3 ? null : '通常';
    if (i%4 !== 3) p.ganttPriority = 'P'+i%4;
    p.status = data.status.value = ['Done','In Review','In Progress','Ready','Backlog','その他'][Math.floor(i/4)%6];
    p.estimatePoints = data.estimatePoints.value = data.workProgressPercent.value = null;
    if (i<4) {
      Object.assign(s.items[i],{state:'closed',closedAt:'2027-03-08T06:00:00Z',updatedAt:'2027-03-08T06:00:00Z'});
      b.state.value='closed'; b.updatedAt = s.items[i].updatedAt;
    }
  }
  for(const a of s.planning.issues)for(const r of a.blockedBy)if(r.number<=504)r.state='closed';
  return w;
}

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.QA_BASE_URL || 'http://127.0.0.1:4435/';
const browser = await chromium.launch({ executablePath:process.env.CHROMIUM_PATH || undefined });
const folder = await mkdtemp(join(tmpdir(),'count-'));
const errors = [];
const row = (p,n) => p.locator('[data-task$="/'+n+'"]').locator('../..');

async function check(page) {
  const panel = page.locator('.count-panel');
  assert.equal(await panel.locator('summary').count(),4);
  assert.match(await panel.locator('.count-head').innerText(), /17%[\s\S]*03\/25[\s\S]*05\/19 超過/);
  assert.ok(await panel.locator('.count-hatch').isVisible());
  const p0 = panel.locator('details').first();
  await p0.locator('summary').click();
  await p0.locator('a').first().waitFor();
  assert.deepEqual(await p0.locator('.count-list div>span').allTextContents(),
    ['確認待ち','止まっている','止まっている','止まっている','未着手','完了']);
  assert.equal(await p0.locator('a').first().getAttribute('href'),'https://github.com/example/gantt-sample/issues/505');
  await p0.locator('summary').click();
  await row(page,505).locator('[data-priority=P0]').click();
  assert.equal(await page.locator('.priority-tag:focus').getAttribute('aria-pressed'),'true');
  assert.match(await page.locator('.gantt-filter-empty').innerText(),/P0.*一致 6件/);
  await page.getByRole('button',{name:'解除', exact:true}).click();
  assert.equal(await page.locator('.task-button:visible').count(),24);
  assert.match(await row(page,505).innerText(),/65% 換算/);
  for (const width of [390,800,1366]) {
    await page.setViewportSize({width,height:800});
    assert.ok(await panel.evaluate(el=>el.scrollWidth <= el.clientWidth+1));
  }
}

try {
  const page = await browser.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  await page.clock.setFixedTime(new Date('2027-03-10T01:00:00Z'));
  await page.route('**/api/**',r=>r.fulfill({status:503}));
  await page.addInitScript(([key,data])=>{
    localStorage.setItem(key,JSON.stringify(data));
    localStorage.setItem('progress-tool.view.v1',JSON.stringify({tab:'release'}));
  },[STORAGE_KEY,countWorkspace()]);
  await page.goto(base);
  const open = () => page.locator('[data-show-all]').first().click();
  await open();
  const read = () => page.evaluate(key=>localStorage.getItem(key),STORAGE_KEY);
  const original = await read();
  assert.match(await row(page,505).innerText(),/75% 換算/);
  await page.getByRole('button',{name:'換算',exact:true}).click();
  await page.getByLabel(/In Review/).fill('65');
  await page.getByRole('button',{name:'このブラウザに保存'}).click();
  await page.reload();
  await open();
  await check(page);
  assert.equal(await read(),original);
  const file = join(folder,'progress.html');
  const download = page.waitForEvent('download');
  await page.getByRole('button',{name:'HTMLを保存'}).click();
  await (await download).saveAs(file);
  await page.getByRole('button',{name:'換算',exact:true}).click();
  await page.getByRole('button',{name:'取消',exact:true}).click();
  const height = () => row(page,505).evaluate(el => el.offsetHeight);
  const initial = await height();
  await page.locator('.density').click();
  assert.ok(await height() > initial);
  const saved = await browser.newPage({offline:true});
  saved.on('pageerror',e=>errors.push(e.message));
  await saved.goto(pathToFileURL(file).href);
  await check(saved);
  assert.deepEqual(errors,[]);
  console.log('件数、予測、状態順、リンク、優先度、換算の保存と再読込、保存HTMLを確認。');
} finally {
  await browser.close();
  await rm(folder,{recursive:true,force:true});
}
