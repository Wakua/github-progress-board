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
  const bugs=new BugStore(dataDir,{initialize:true});
  const actor=bugs.sharedActor();
  const reports=['予約の変更','予約の取消','予約通知','予約の延長'].map(body=>{
    let report=bugs.createReport(actor,{body,reportedVersion:'1.4',requestId:crypto.randomUUID(),uploadIds:[]});
    for(let i=0;i<3;i++)report=bugs.updateStatus(actor,report.id,{
      revision:report.revision,requestId:crypto.randomUUID(),targetVersion:'1.4',developerNote:''
    });
    return report;
  });
  const shared=reports[3];
  const changeRank=(store,revision,rank)=>store.changeRank(store.sharedActor(),shared.id,{
    requestId:crypto.randomUUID(),name:'確認係',revision,rank
  });
  const initial=changeRank(bugs,shared.revision,'C');
  bugs.close();
  store=new TestStore(testDataDir);
  const cases=Array.from({length:120},(_,i)=>seedCase(store,'予約条件 '+(i+1)));
  function seed(name,items) {
    const draft=save(store,{...proposal(store,items),name});
    let plan=save(store,{...draft,state:'In Progress'});
    if(plan.id==='TP-1') {
      // 一つの報告を二つの組から開ける。別の報告には未送信の入力を残す。
      for(const [i,report] of [reports[0],...reports,shared].entries()){
        const {caseId,envId}=plan.results[i];
        plan=store.recordFailure({planId:plan.id,revision:plan.revision,requestId:crypto.randomUUID(),
          caseId,envId,performer:'受付',build:'rc1',actual:report.title});
        store.db.prepare('INSERT INTO plan_bug_links VALUES(?,?,?,?)')
          .run(plan.history[0].id,report.id,'example/booking',100+reports.indexOf(report));
      }
    }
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
  const decision=page.getByRole('button',{name:'公開判断',exact:true});
  const inbox=page.getByRole('button',{name:'報告一覧',exact:true});
  await page.locator('#reports .report-row').first().waitFor();
  assert.equal(await page.locator('#release-readiness').isVisible(),false);
  await decision.click();
  assert.equal(await page.locator('#inbox').isVisible(),false);
  const select=page.locator('.release-heading select');
  await select.selectOption({index:1});
  await page.locator('.release-unit').last().filter({hasText:'TC-120'}).waitFor({state:'attached'});
  await page.reload();
  const region=page.locator('#remaining-units');
  await page.locator('.work-bar h3').filter({hasText:'120組'}).waitFor();
  assert.match(await page.locator('.release-target span').innerText(),/TP-1.*1\.4\.0.*rc1/);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.equal(await region.locator('.release-unit').count(),120);
  assert.ok(await region.evaluate(el=>el.scrollHeight===el.clientHeight));
  // 詳細から別の画面に切り替えたとき、非表示になった行へフォーカスを戻さない。
  const focused=control=>control.evaluate(el=>document.activeElement===el);
  await region.locator('[data-report-id]').first().click();
  await page.locator('#detail .back').waitFor();
  await inbox.press('Enter');
  assert.ok(await focused(inbox));
  await page.locator('#reports .report-row').first().click();
  await page.locator('#detail .back').waitFor();
  await decision.press('Enter');
  assert.ok(await focused(decision));
  const belowNav=el=>{
    const rect=el.getBoundingClientRect();
    return rect.top>=document.querySelector('.entry-sub').getBoundingClientRect().bottom-1 && rect.top<innerHeight;
  };
  const last=region.locator('.release-unit').last();
  await last.getByRole('link').focus();
  assert.ok(await last.evaluate(belowNav));
  await inbox.press('Enter');
  assert.equal(await inbox.getAttribute('aria-current'),'page');
  assert.equal(await page.locator('#list-heading').isVisible(),true);
  await decision.press('Enter');
  assert.ok(await last.evaluate(belowNav));
  await page.getByRole('button',{name:'担当別の余力 ↓'}).click();
  assert.ok(await page.locator('.schedule-heading').evaluate(belowNav));

  const open=async report=>{
    await region.locator('[data-report-id="'+report.id+'"]').first().click();
    await page.getByRole('button',{name:'確認結果を入力する'}).click();
  };
  const form=page.locator('.workflow-form');
  const confirm=async report=>{
    await open(report);
    await form.locator('[name=version]').fill('1.4');
    await form.locator('[name=result]').selectOption('resolved');
    await form.getByRole('button',{name:'確認結果を送る'}).click();
  };
  const assertSaved=async (report,n)=>{
    await page.locator('.report-row').filter({hasText:report.title}).getByText('確認完了').waitFor({state:'attached'});
    const statuses=region.locator('[data-report-id="'+report.id+'"] > span');
    assert.deepEqual(await statuses.allTextContents(),Array(n).fill('確認完了'));
  };

  // 保存応答が遅れても、別の報告で入力している内容と、元の報告を共有する両方の組を保つ。
  const pending=Promise.withResolvers();
  await page.route(origin+'/api/bugs/reports/'+reports[0].id+'/confirmations',r=>pending.resolve(r),{times:1});
  await Promise.all([page.waitForRequest(origin+'/api/bugs/reports/'+reports[0].id+'/confirmations'),confirm(reports[0])]);
  const post=await pending.promise;
  await page.locator('.back').click();
  await open(reports[1]);
  const note=form.locator('[name=note]');
  await note.fill('未送信の確認内容');
  const original=await region.locator('[data-report-id="'+reports[0].id+'"]').first().elementHandle();
  await post.continue();
  await assertSaved(reports[0],2);
  assert.equal(await note.inputValue(),'未送信の確認内容');
  assert.ok(await original.evaluate(el=>el.isConnected));
  await page.locator('.back').click();

  // 保存後の一覧を取得できないときも、保存応答の状態を通常一覧と残りの組に反映する。
  await page.route(origin+'/api/bugs/reports',r=>r.fulfill({status:503,json:{error:'一覧取得失敗'}}),{times:1});
  await page.route(origin+'/api/bugs/reports/'+reports[2].id+'/confirmations',r=>r.continue(),{times:1});
  await confirm(reports[2]);
  await page.locator('#notice').filter({hasText:'一覧取得失敗'}).waitFor();
  await assertSaved(reports[2],1);
  assert.equal(await page.locator('.deadline-summary,.deadline-note').count(),0);
  assert.match(await page.locator('.schedule-heading').textContent(),/日程保留/);
  await page.locator('.back').click();
  assert.match(await page.locator('.work-bar h3').innerText(),/120組/);

  // 別の画面で更新された報告は、一覧で「再取得」すると読み直せる。
  const other=reports[1];
  server.bugStore.recordConfirmation(server.bugStore.sharedActor(),other.id,{
    revision:other.revision,version:'1.4',requestId:crypto.randomUUID(),result:'resolved',note:''
  });
  const retry=page.locator('.release-heading button');
  await page.route(origin+'/api/bugs/reports',r=>r.fulfill({status:503,json:{error:'一覧取得失敗'}}),{times:1});
  await retry.click();
  await page.locator('.release-totals strong').filter({hasText:'再取得してください'}).waitFor();
  assert.equal(await page.locator('.release-unit').count(),0);
  await retry.click();
  await page.locator('.work-bar h3').filter({hasText:'120組'}).waitFor();
  await assertSaved(other,1);

  // 別画面で変わったランクを、確認の保存応答から通常一覧と両方の組に反映する。
  const ranks=page.locator('[data-rank-for="'+shared.id+'"]');
  assert.deepEqual(await ranks.allTextContents(),['C','C','C']);
  changeRank(server.bugStore,initial.revision,'A');
  await page.locator('.deadline-summary').waitFor({state:'attached'});
  const delayed=Promise.withResolvers();
  const url=origin+'/api/bugs/reports/'+shared.id+'/confirmations';
  await page.route(url,r=>delayed.resolve(r),{times:1});
  await open(shared);
  await form.locator('[name=version]').fill('1.4');
  await form.locator('[name=result]').selectOption('unresolved');
  await Promise.all([page.waitForRequest(url),form.getByRole('button',{name:'確認結果を送る'}).click()]);
  await page.locator('.back').click();
  const firstButton=await ranks.first().elementHandle();
  await (await delayed.promise).continue();
  await page.locator('.report-row').filter({hasText:shared.title}).getByText('対応中').waitFor({state:'attached'});
  assert.deepEqual(await ranks.allTextContents(),['A','A','A']);
  assert.equal(await page.locator('.deadline-summary,.deadline-note').count(),0);
  assert.match(await page.locator('.schedule-heading').textContent(),/日程保留/);
  assert.ok(await firstButton.evaluate(el=>el.isConnected));
  for(const [tab,button] of [[decision,ranks.first()],[inbox,ranks.last()]]){
    await tab.click();
    assert.match(await button.getAttribute('aria-label'),/ランク A/);
    await button.click();
    await page.locator('.rank-dialog li').first().waitFor();
    assert.equal(await page.locator('.rank-dialog select').inputValue(),'A');
    assert.equal(await page.locator('.rank-message').innerText(),'');
    await page.keyboard.press('Escape');
    await page.locator('.rank-dialog').waitFor({state:'detached'});
  }

  await decision.click();
  await page.route('**/api/testing/release-readiness?*',async route=>{
    const response=await route.fetch(),data=await response.json();
    data.sources.results='partial';
    const unit=data.units.find(row=>row.required);
    Object.assign(unit,{reason:'missing',href:null});
    await route.fulfill({response,json:data});
  },{times:1});
  await retry.click();
  await page.getByText(/判断保留。TC-.*公開条件/).waitFor();
  assert.equal(await page.locator('.release-unit').count(),0);
  await retry.click();
  await page.locator('.release-unit').first().waitFor();
  planScope(store.db,1,{...first,candidateBuild:'rc2'});
  await page.reload();
  await page.getByText(/計画を選び直してください/).waitFor();
  assert.equal(await select.evaluate(el=>el.selectedIndex),-1);
  assert.equal(await page.locator('.release-unit').count(),0);
  assert.equal(await page.locator('.work-bar').count(),0);
  assert.deepEqual(errors,[]);
  console.log('再読込、狭幅120組、末尾と報告一覧への移動、確認保存と再取得、候補変更時の選び直しを確認');
} finally {
  await browser?.close();
  if(server?.listening){server.close();await server.bugClosed;}
  store?.close();
  await rm(dir,{recursive:true,force:true});
}
