import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProgressServer } from '../server.mjs';
import { BugStore } from '../server/bug-store.mjs';
import { TestStore } from '../server/test-store.mjs';
import { STORAGE_KEY } from '../dist/workspace.mjs';
import { densityWorkspace } from './gantt-density-fixture.mjs';
import { seedCase, proposal, save } from './support/test-plan-fixture.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const folder = await mkdtemp(join(tmpdir(), 'entry-qa-'));
const dataDir = join(folder,'bugs'), testDataDir = join(folder,'test');
let server;
const writes = [], errors = [];
try {
  const bugs = new BugStore(dataDir, { initialize:true });
  bugs.createReport(bugs.sharedActor(), {body:'電子錠が開かない',kind:'bug',reportedVersion:'1.2.0',requestId:randomUUID(),uploadIds:[],categories:[]});
  bugs.close();
  const tests = new TestStore(testDataDir);
  const plan = proposal(tests,[seedCase(tests,'電子錠を解錠する')]);
  plan.name='貸出・返却の確認';
  plan.issue='https://github.com/example/gantt-sample/issues/511';
  save(tests,plan);
  tests.close();
  server = createProgressServer({ repositories: [], dataDir, testDataDir, githubRepository: null, testBugRepository: null });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port+'/';
  for (const width of [1366,390]) {
    const p=await browser.newPage({viewport:{width,height:width===390?844:768}});
    p.setDefaultTimeout(8000);
    p.on('pageerror',e=>errors.push(e.message));
    await p.route('**/*',route=>{
      const request=route.request();
      if (request.method()!=='GET' || !request.url().startsWith(base)) {
        writes.push(request.url());
        return route.abort();
      }
      return route.continue();
    });
    const find=selector=>p.locator(selector).first();
    const click=selector=>find(selector).click();
    const checkTabs=async()=>{
      const labels=await p.locator('.entry-sub :is(a,button):visible').allInnerTexts();
      assert.ok(labels.length>=3 && labels.every(text=>text.trim()));
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
    };
    await p.clock.setFixedTime(new Date('2027-03-10T01:00:00Z'));
    await p.goto(base);
    await p.evaluate(([k,v])=>localStorage.setItem(k,JSON.stringify(v)),[STORAGE_KEY,densityWorkspace(false)]);
    await p.reload();
    await find('.gantt-wide').waitFor();
    await checkTabs();
    await click('.entry-full');
    assert.equal(await find('.entry-top').isVisible(),false);
    assert.equal(await find('.gantt-export button').evaluate(button=>{
      const box=button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
    }),true);
    await click('.entry-full');
    await find('[data-gantt-filter=search]').fill('解錠');
    await click('[data-task$="/511"]');
    await click('.entry-plans button');
    await click('.entry-plans a');
    await find('#plan-title').waitFor();
    await checkTabs();
    assert.match(await find('.entry-version').innerText(),/1\.4\.0/);
    await click('#bug-reporting-link');
    await find('.report-row').waitFor().catch(async e=>{ console.log(await p.locator('body').innerText(),errors,writes);throw e; });
    await checkTabs();
    await click('[data-status=received]');
    await click('.report-row');
    await find('#detail.mobile-open').waitFor();
    await click('[data-status=received]');
    await click('#test-management-link');
    assert.equal(await find('#plan-title').innerText(),plan.name);
    await click('#progress-link');
    await find('.entry-return[data-task$="/511"]').waitFor();
    assert.equal(await find('[data-gantt-filter=search]').inputValue(),'解錠');
    await click('#bug-reporting-link');
    await find('.report-row.active').waitFor();
    assert.equal(await find('[data-status=received]').getAttribute('aria-current'),'page');
    await click('[data-status=checking]');
    await find('.report-row').waitFor({state:'detached'});
    await click('[data-status=""]');
    await find('.report-row').waitFor();
    await click('#progress-link');
    await find('.gantt-wide').waitFor();
    await click('.entry-tools summary');
    await click('[data-action=manage]');
    await click('[data-action=add-project]');
    await find('#registration-title').fill('架空の手動計画');
    await click('form.registration-form button[type=submit]');
    await find('[data-action=add-goal]').waitFor();
    assert.equal(await find('#tab-gantt').isVisible(),false);
    await p.close();
    console.log(width+'px OK');
  }
  assert.deepEqual(writes,[]);
  assert.deepEqual(errors,[]);
} finally {
  await browser.close();
  server?.close();
  server?.closeAllConnections();
  await server?.bugClosed;
  await rm(folder,{recursive:true,force:true});
}
