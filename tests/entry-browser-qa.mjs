import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProgressServer } from '../server.mjs';
import { BugStore } from '../server/bug-store.mjs';
import { TestStore } from '../server/test-store.mjs';
import { STORAGE_KEY, registerProject } from '../dist/workspace.mjs';
import { densityWorkspace } from './gantt-density-fixture.mjs';
import { seedCase, proposal, save, recordFixture } from './support/test-plan-fixture.mjs';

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
  const started=save(tests,{...save(tests,plan),state:'In Progress'});
  recordFixture(tests,started);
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
    const visibleRows=()=>p.locator('.gantt-wide .row:not(.header)').evaluateAll(rows=>rows.filter(row=>{
      const b=row.getBoundingClientRect();
      return b.height>0 && b.top>=0 && b.bottom<=innerHeight &&
        row.contains(document.elementFromPoint(16,b.bottom-1));
    }).length);
    const normal=await visibleRows();
    assert.ok(normal>0);
    await click('.entry-full');
    assert.ok(await visibleRows()>=normal);
    assert.equal(await find('.entry-top').isVisible(),false);
    assert.equal(await find('.gantt-export button').evaluate(button=>{
      const box=button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
    }),true);
    await click('.entry-full');
    await find('[data-gantt-filter=search]').fill('解錠');
    await click('[data-task$="/511"]');
    await p.route('**/api/testing/plans',r=>r.fulfill({status:503}),{times:1});
    await click('.entry-plans button');
    await find('.entry-plans [role=status]:has-text("503")').waitFor();
    await click('.entry-plans button');
    await click('.entry-plans a');
    await find('#plan-title').waitFor();
    await checkTabs();
    assert.match(await find('.entry-version').innerText(),/1\.4\.0/);
    await click('#result-TC-1-windows');
    assert.match(await find('#modal').innerText(),/実施ビルド\s+未記録/);
    await p.keyboard.press('Escape');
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
    await click('#bug-reporting-link');
    await click('#new-report');
    await find('#report-form textarea').fill('調査中');
    await click('#close-form');
    let blocked=false;
    p.once('dialog',async dialog=>{blocked=dialog.type()==='beforeunload';await dialog.dismiss();});
    await click('#progress-link');
    await click('#new-report');
    assert.equal(blocked,true);
    assert.equal(await find('#report-form textarea').inputValue(),'調査中');
    await find('#report-form textarea').fill('');
    await click('#close-form');
    const unexpected=dialog=>{errors.push(dialog.type());void dialog.dismiss();};
    p.on('dialog',unexpected);
    await click('#progress-link');
    await find('.gantt-wide').waitFor();
    p.off('dialog',unexpected);
    await click('.entry-tools summary');
    await click('[data-action=manage]');
    await click('[data-action=add-project]');
    await find('#registration-title').fill('架空の手動計画');
    await click('form.registration-form button[type=submit]');
    await find('[data-action=add-goal]').waitFor();
    assert.equal(await find('#tab-gantt').isVisible(),false);

    // GitHubのない計画に登録し、未割当から期間を設定して再読込する。
    for (const [type,title] of [['goal','展示準備'],['task','作品を並べる']]) {
      await click('[data-action=add-'+type+']');
      await find('#registration-title').fill(title);
      await click('form.registration-form button[type=submit]');
      await find('[data-action=add-goal]').waitFor();
    }
    await p.reload();
    await click('#tab-gantt');
    const manualTask='.gantt-wide button[data-task^="local:"]';
    await find(manualTask).waitFor();
    assert.match(await find('.gantt-wide .row:has([data-task])').innerText(),/未割当/);
    await click('#tab-iterations');
    await click('#iterations-panel [data-action=task]');
    await click('[data-action=period-task]');
    await find('#period-name').fill('設営');
    await find('#period-start').fill('2027-03-10');
    await find('#period-end').fill('2027-03-12');
    await click('[data-form=period] button[type=submit]');
    await find('#period-name').waitFor({state:'detached'});
    await p.reload();
    await click('#tab-gantt');
    await click(manualTask);
    const detail='[data-gantt=details-body]';
    assert.match(await find(detail).innerText(),/2027-03-10 ～ 2027-03-12/);
    assert.equal(await p.locator(detail+' a').count(),0);
    await p.keyboard.press('Escape');
    await find('[data-gantt=details]').waitFor({state:'hidden'});
    assert.equal(await p.locator('[data-bar]').count(),1);
    await checkTabs();
    const fixture=densityWorkspace(true), id=fixture.projects[0].id;
    registerProject(fixture,{name:'東館'});
    await p.evaluate(([k,v])=>{sessionStorage.clear();localStorage.setItem(k,JSON.stringify(v));},[STORAGE_KEY,fixture]);
    await p.reload();
    await click('#tab-iterations');
    await find('#project-switch').selectOption(id);
    await find('.gantt-wide').waitFor();
    await click('#bug-reporting-link');
    await click('#progress-link');
    await find('.gantt-wide').waitFor();
    // 同一プロジェクトで取得前と取得後を再現。別の領域との往復でも代替表示を残さない。
    const pending=densityWorkspace(true);
    delete pending.projects[0].githubSnapshot;
    await p.evaluate(([k,v])=>localStorage.setItem(k,JSON.stringify(v)),[STORAGE_KEY,pending]);
    await p.reload();
    await find('#tab-my-work[aria-selected=true]').waitFor();
    await click('#bug-reporting-link');
    await p.evaluate(([k,v])=>localStorage.setItem(k,JSON.stringify(v)),[STORAGE_KEY,densityWorkspace(true)]);
    await click('#progress-link');
    await find('.gantt-wide').waitFor();
    const position=change=>p.evaluate(change=>{
      const timeline=document.querySelector('.gantt-wide .timeline-scroll');
      if (change) { timeline.scrollLeft=80; window.scrollTo(0,180); }
      return [timeline.scrollLeft,scrollY];
    },change);
    const before=await position(true);
    assert.ok(before[1]>0 && (width!==390 || before[0]>0));
    await find('#tab-my-work').evaluate(b=>b.click());
    await find('#tab-gantt').evaluate(b=>b.click());
    await p.waitForFunction(y=>scrollY===y,before[1]);
    assert.deepEqual(await position(false),before);
    const source=fixture.projects[0].githubSnapshot.planning;
    source.milestones.push({...source.milestones[0],number:2,url:source.milestones[0].url.slice(0,-1)+'2',title:'第2期'});
    source.issues[0].milestoneNumber=2;
    fixture.selectedProjectId=id;
    await p.evaluate(([k,v])=>{sessionStorage.clear();localStorage.setItem(k,JSON.stringify(v));},[STORAGE_KEY,fixture]);
    await p.reload();
    await find('.entry-release').selectOption({index:1});
    await find('.entry-release').selectOption({index:2});
    const key=await find('.gantt').getAttribute('data-milestone');
    await p.reload();
    assert.equal(await find('.gantt').getAttribute('data-milestone'),key);

    // 手動計画の選択を再読込後も維持し、元のリリースへ戻れる。
    const readPlan=()=>p.evaluate(k=>localStorage.getItem(k),STORAGE_KEY);
    const savedPlan=await readPlan();
    await find('.entry-release').selectOption('manual');
    await p.reload();
    await find(manualTask).waitFor();
    assert.equal(await find('.entry-release').inputValue(),'manual');
    assert.equal(await p.locator('button[data-task]').count(),2);
    await find('[data-gantt-filter=search]').fill('手動作業');
    assert.equal(await p.locator('.gantt-prerequisite').count(),1);
    await find('.entry-release').selectOption({index:2});
    assert.equal(await find('.gantt').getAttribute('data-milestone'),key);
    assert.equal(await p.locator(manualTask).count(),0);
    assert.equal(await readPlan(),savedPlan);

    // 取得前の仮表示で前回の選択を上書きしない。同じページで取得が終わる場合も確認する。
    await p.evaluate(([k,v])=>localStorage.setItem(k,JSON.stringify(v)),[STORAGE_KEY,pending]);
    await p.reload();
    await click('#tab-gantt');
    await find('[data-gantt-filter=search]').fill('手動作業');
    await p.reload();
    await find(manualTask).waitFor();
    assert.equal(await find('[data-gantt-filter=search]').inputValue(),'手動作業');

    const repo=pending.projects[0].repositoryUrl;
    await p.route(base+'api/local-github', route=>route.fulfill({json:{
      schemaVersion:1, csrfToken:'a'.repeat(64), repositories:[repo],
    }}));
    const checkRefresh=async(workspace,expected)=>{
      const snapshot=structuredClone(workspace.projects[0].githubSnapshot);
      delete snapshot.projectId;
      const ready=Promise.withResolvers();
      const request=p.waitForRequest(base+'api/github/refresh');
      await p.route(base+'api/github/refresh',async route=>{
        await ready.promise;
        await route.fulfill({json:snapshot});
      },{times:1});
      await p.evaluate(([k,v])=>localStorage.setItem(k,JSON.stringify(v)),[STORAGE_KEY,pending]);
      await p.goto(base);
      await find('#tab-gantt').evaluate(b=>b.click());
      await find(manualTask).waitFor();
      await request;
      ready.resolve();
      await find('.entry-release').waitFor();
      assert.equal(await find('.entry-release').inputValue(),expected);
    };
    await checkRefresh(fixture,source.milestones[1].url);
    assert.equal(await find('[data-gantt-filter=search]').inputValue(),'');
    await find('.entry-release').selectOption('manual');
    await checkRefresh(fixture,'manual');
    await click('#bug-reporting-link');
    await p.evaluate(()=>sessionStorage.clear());
    const single=densityWorkspace(true);
    await checkRefresh(single,single.projects[0].githubSnapshot.planning.milestones[0].url);
    await click('#bug-reporting-link');
    await p.evaluate(()=>sessionStorage.clear());
    await checkRefresh(fixture,'');
    await find('#release-panel .empty-message').waitFor();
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
