import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createProgressServer} from '../server.mjs';
import {BugStore} from '../server/bug-store.mjs';
import {TestStore} from '../server/test-store.mjs';
import {planScope} from '../server/test-release-scope.mjs';
import {proposal,save,seedCase} from './support/test-plan-fixture.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?
  pathToFileURL(path.resolve(process.env.PLAYWRIGHT_MODULE)).href:'playwright');
const dir=await mkdtemp(path.join(tmpdir(),'remaining-work-'));
const dataDir=path.join(dir,'bugs'),testDataDir=path.join(dir,'tests');
let browser,server,store;
try {
  new BugStore(dataDir,{initialize:true}).close();
  store=new TestStore(testDataDir);
  const cases=Array.from({length:12},(_,i)=>seedCase(store,'予約条件 '+(i+1)));
  function seed(name,items) {
    const draft=save(store,{...proposal(store,items),name});
    const plan=save(store,{...draft,state:'In Progress'});
    const id=Number(plan.id.slice(3));
    return planScope(store.db,id,{...planScope(store.db,id),candidateBuild:'rc1',
      units:plan.results.map(({caseId,envId})=>({caseId,envId}))});
  }
  const first=seed('受付窓口で予約を変更したときの表示',cases);
  seed('予約の取消',cases.slice(0,1));
  server=createProgressServer({dataDir,testDataDir,repositories:[],statusGantt:null,githubRepository:null,testBugRepository:null});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
    const request=route.request();
    if(new URL(request.url()).origin===origin&&request.method()==='GET')return route.continue();
    errors.push(request.url());
    return route.abort();
  });
  page.setDefaultTimeout(5000);
  await page.goto(origin+'/bugs/');
  const select=page.locator('.release-heading select');
  await select.selectOption({index:1});
  await page.locator('.release-unit').last().filter({hasText:'TC-12'}).waitFor({state:'attached'});
  await page.reload();
  const region=page.locator('#remaining-units');
  await page.locator('.release-totals strong').filter({hasText:'残り 12組'}).waitFor();
  assert.match(await page.locator('.release-target span').innerText(),/TP-1.*1\.4\.0.*rc1/);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  const next=page.getByRole('button',{name:'続き ↓'});
  await next.press('Enter');
  await page.waitForFunction(()=>document.querySelector('#remaining-units').scrollTop>0);
  // 下端に見出しが出た組も範囲に含める。
  await page.waitForFunction(()=>{
    const bottom=document.querySelector('#remaining-units').getBoundingClientRect().bottom;
    const last=[...document.querySelectorAll('.release-case b')].filter(el=>el.getBoundingClientRect().top<bottom).length;
    return document.querySelector('.release-paging span').textContent.endsWith('–'+last+' / 12組');
  });
  await region.focus();
  await region.press('End');
  await page.waitForFunction(()=>document.querySelector('.release-paging button:last-child').disabled);
  const last=page.locator('.release-unit').last();
  assert.ok(await last.evaluate(el=>el.getBoundingClientRect().bottom<=el.closest('#remaining-units').getBoundingClientRect().bottom+1));

  planScope(store.db,1,{...first,candidateBuild:'rc2'});
  await page.reload();
  await page.getByText(/計画を選び直してください/).waitFor();
  assert.equal(await select.evaluate(el=>el.selectedIndex),-1);
  assert.equal(await page.locator('.release-unit').count(),0);
  assert.ok(await next.isHidden());
  assert.deepEqual(errors,[]);
  console.log('再読込、狭幅の続き、末尾、候補変更時の選び直しを確認');
} finally {
  await browser?.close();
  if(server?.listening){server.close();await server.bugClosed;}
  store?.close();
  await rm(dir,{recursive:true,force:true});
}
