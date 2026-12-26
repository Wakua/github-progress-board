import assert from 'node:assert/strict';
import { join } from 'node:path';
import { startStatusGanttReview } from './status-gantt-review-server.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const {server,base}=process.env.QA_STATUS_GANTT_BASE_URL?{base:process.env.QA_STATUS_GANTT_BASE_URL}:await startStatusGanttReview();
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
const screens=process.env.QA_SCREEN_DIR;
try{
  const page=await browser.newPage({viewport:{width:800,height:900}});
  const errors=[],outside=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>{
    if(route.request().url().startsWith(base+'/'))return route.continue();
    outside.push(route.request().url());return route.abort();
  });
  await page.goto(base+'/qa-status-gantt');
  const view=page.getByRole('region',{name:'開発とテストのガント',exact:true});
  await view.waitFor();
  const row=view.locator('details').filter({hasText:'予約一覧'});
  const summary=row.locator('summary');
  const take=(target,name)=>screens?target.screenshot({path:join(screens,name+'.jpg'),type:'jpeg',quality:60}):null;
  assert.equal(await view.locator('details').count(),4);
  assert.equal(await view.locator('details[open]').count(),0);
  assert.equal(await view.locator('.sg-row.sg-test').count(),8);
  assert.equal(await page.getByLabel('計算に使うProject').count(),0);
  assert.match(await summary.innerText(),/24%/);
  assert.match(await summary.innerText(),/作業中5・確認待ち4/);
  assert.match(await summary.innerText(),/1.05pt／平日/);
  assert.equal(await summary.locator('.sg-late').count(),1);
  assert.match(await view.locator('summary').filter({hasText:'変更と取り消し'}).innerText(),/直近2週間の完了 1件/);
  assert.doesNotMatch(await view.locator('summary').filter({hasText:'変更と取り消し'}).innerText(),/予測/);
  assert.match(await view.locator('summary').filter({hasText:'予約管理 V1.0'}).innerText(),/未確定/);
  assert.equal(await view.locator('.sg-months span').count(),6);
  assert.equal(await view.getByText('表示対象に指定していない作業',{exact:true}).count(),0);
  assert.equal(await view.locator('.sg-test-point').count(),1);
  assert.match(await view.locator('.sg-row.sg-test').filter({hasText:'案内メール'}).innerText(),/作業中/);
  assert.match(await view.locator('.sg-row.sg-test').filter({hasText:'テスト計画を作る'}).innerText(),/期限超過/);
  assert.ok(await view.getByText('0日',{exact:true}).isVisible());
  const overdue=view.locator('.sg-row.sg-test').filter({hasText:'テストデータを用意する'});
  const overdueBar=overdue.locator('.sg-test-bar');
  assert.match(await overdue.innerText(),/0%.*期限超過/);
  assert.equal(await overdueBar.evaluate(bar=>bar.firstElementChild.getBoundingClientRect().width),0);
  assert.equal(await overdueBar.evaluate(bar=>getComputedStyle(bar).borderTopWidth),'2px');
  const partial=view.locator('.sg-row.sg-test').filter({hasText:'テスト計画を作る'}).locator('.sg-test-bar');
  assert.ok(await partial.evaluate(bar=>Math.abs(bar.firstElementChild.getBoundingClientRect().width/bar.clientWidth-.6)<.02));
  assert.match(await view.locator('.sg-test-point').evaluate(point=>getComputedStyle(point).transform),/0\.707/);
  await take(view,'after-01-status-gantt');
  await summary.press('Enter');
  const disclosure=row.getByRole('table',{name:'予約一覧の優先度別内訳'});
  assert.ok(await disclosure.isVisible());
  assert.deepEqual(await disclosure.locator('tbody th').allTextContents(),['P0','P1','P2','優先度未設定']);
  await take(view,'after-02-status-breakdown');
  await page.getByRole('button',{name:'リリース一覧・詳細ガント',exact:true}).click();
  await page.getByRole('button',{name:'予約一覧の詳細',exact:true}).click();
  await page.locator('.gantt[data-milestone]').waitFor();
  await page.getByRole('button',{name:'開発とテスト',exact:true}).click();
  assert.equal(await row.getAttribute('open'),'');
  await page.setViewportSize({width:360,height:780});
  const scroll=view.getByRole('region',{name:'開発とテストの月軸'});
  const geometry=await scroll.evaluate(element=>({x:element.scrollWidth,visible:element.clientWidth}));
  assert.ok(geometry.x>geometry.visible);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await take(view,'after-03-status-narrow');
  assert.deepEqual(errors,[]);
  assert.deepEqual(outside,[]);

  const legacy=await browser.newPage();
  await legacy.route('**/api/local-github',async route=>{
    const response=await route.fetch();
    const {statusGantt,...config}=await response.json();
    await route.fulfill({response,json:config});
  });
  await legacy.goto(base+'/qa-status-gantt');
  await legacy.getByRole('button',{name:'予約一覧の詳細',exact:true}).waitFor();
  assert.equal(await legacy.locator('.status-gantt').count(),0);
  const latePointReview=await startStatusGanttReview(0,{latePoint:true});
  try{
    const latePointPage=await browser.newPage({viewport:{width:800,height:900}});
    await latePointPage.goto(latePointReview.base+'/qa-status-gantt');
    const latePoint=latePointPage.locator('.sg-row.sg-test').filter({hasText:'期限を過ぎた受け渡し'});
    assert.match(await latePoint.innerText(),/100% · 11\/24 · 期限超過（11\/30）/);
    assert.equal(await latePoint.locator('.sg-test-point.sg-overdue').count(),1);
    const futurePoint=latePointPage.locator('.sg-row.sg-test').filter({hasText:'ビルドを受け取る'});
    assert.match(await futurePoint.innerText(),/100% · 12\/28$/);
    assert.equal(await futurePoint.locator('.sg-test-point:not(.sg-overdue)').count(),1);
    await take(latePoint,'after-04-overdue-point');
  }finally{
    await new Promise(resolve=>latePointReview.server.close(resolve));
  }
  console.log(JSON.stringify({rows:4,testing:8,months:6,priorityRows:4,percent:24,rate:1.05,externalRequests:0,pageErrors:0,narrow:geometry}));
}finally{
  await browser.close();
  if(server)await new Promise(resolve=>server.close(resolve));
}
