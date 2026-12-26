import assert from 'node:assert/strict';
import { join } from 'node:path';
import { startStatusGanttReview } from './status-gantt-review-server.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const {server,base}=process.env.QA_STATUS_GANTT_BASE_URL?{base:process.env.QA_STATUS_GANTT_BASE_URL}:await startStatusGanttReview();
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
const screens=process.env.QA_SCREEN_DIR;
const take=(target,name)=>screens?target.screenshot({path:join(screens,name+'.jpg'),type:'jpeg',quality:60}):null;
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
  const estimateGap=view.locator('summary').filter({hasText:'予約管理 V1.0'});
  assert.match(await estimateGap.innerText(),/未確定/);
  assert.match(await estimateGap.innerText(),/Estimate不足 1件 · 帯は判明分 111pt/);
  assert.doesNotMatch(await estimateGap.innerText(),/予測/);
  const band=await estimateGap.locator('.sg-dev-bar').evaluate(bar=>({
    width:bar.getBoundingClientRect().width,
    segments:[...bar.children].map(segment=>segment.getBoundingClientRect().width)
  }));
  assert.equal(band.segments.length,4);
  assert.ok(band.segments.every(width=>width>0));
  assert.ok(Math.abs(band.segments.reduce((sum,width)=>sum+width,0)-band.width)<.2);
  await estimateGap.click();
  const priorities=estimateGap.locator('..').getByRole('table');
  const unknownCount=await priorities.locator('tbody tr').evaluateAll(rows=>rows.reduce((count,row)=>count+Number(row.cells[7].textContent),0));
  assert.equal(unknownCount,1);
  await estimateGap.click();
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
  const extended=[];
  for(const longAxis of ['history','forecast']){
    const review=await startStatusGanttReview(0,{longAxis});
    try{
      const axisPage=await browser.newPage({viewport:{width:longAxis==='history'?800:360,height:760}});
      let updateDate=false;
      await axisPage.route('**/api/github/refresh',async route=>{
        if(!updateDate)return route.continue();
        const response=await route.fetch();
        const snapshot=await response.json();
        snapshot.fetchedAt='2026-12-15T03:00:00Z';
        return route.fulfill({response,json:snapshot});
      });
      await axisPage.goto(review.base+'/qa-status-gantt');
      const axis=axisPage.getByRole('region',{name:'開発とテストの月軸'});
      await axis.waitFor();
      const measured=await axis.locator('.sg-months span').evaluateAll(months=>{
        const boxes=months.map(month=>month.getBoundingClientRect());
        const gaps=boxes.slice(1).map((current,index)=>current.left-boxes[index].right);
        return {count:boxes.length,minimumGap:Math.min(...gaps)};
      });
      assert.ok(longAxis==='history'?measured.count===28:measured.count>28);
      assert.ok(measured.minimumGap>=0);
      const todayVisible=await axis.evaluate(element=>{
        const label=element.querySelector('.sg-label').getBoundingClientRect();
        const marker=element.querySelector('.sg-today').getBoundingClientRect();
        return marker.left>=label.right && marker.right<=element.getBoundingClientRect().right;
      });
      assert.ok(todayVisible);
      const showFixedColumn=()=>axis.evaluate(element=>window.scrollBy({top:element.getBoundingClientRect().top-80,behavior:'instant'}));
      await showFixedColumn();
      const checkFixedColumn=()=>axis.evaluate(element=>{
        const background=getComputedStyle(document.body).backgroundColor;
        const labels=['.sg-axis .sg-label','.sg-development .sg-label','.sg-test .sg-label'];
        return labels.every(selector=>{
          const label=element.querySelector(selector);
          const area=label.getBoundingClientRect();
          const x=area.right-8, y=area.top+area.height/2;
          return getComputedStyle(label).backgroundColor===background &&
            label.contains(document.elementFromPoint(x,y));
        });
      });
      assert.ok(await checkFixedColumn());
      if(longAxis==='history')await take(axis,'after-05-long-axis');
      assert.equal(await axisPage.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
      const before=await axis.locator('.sg-label').first().evaluate(label=>label.getBoundingClientRect().left);
      await axis.evaluate(element=>element.scrollLeft=240);
      assert.equal(await axis.evaluate(element=>element.scrollLeft),240);
      assert.equal(await axis.locator('.sg-label').first().evaluate(label=>label.getBoundingClientRect().left),before);
      assert.ok(await checkFixedColumn());
      if(longAxis==='history')await take(axis,'after-07-long-axis-scrolled');
      const previousGrid=await axis.locator('.sg-grid').elementHandle();
      updateDate=true;
      await axisPage.locator('[data-status-gantt-sources]').getByRole('button',{name:'GitHubを再取得'}).click();
      await axisPage.waitForFunction(element=>!element.isConnected,previousGrid);
      assert.equal(await axis.evaluate(element=>element.scrollLeft),240);
      await showFixedColumn();
      assert.ok(await checkFixedColumn());
      if(longAxis==='history')await take(axis,'after-08-long-axis-refresh');
      extended.push({longAxis,...measured,todayVisible,scrollAfterRefresh:240,fixedColumnOpaque:true});
      await axisPage.close();
    }finally{
      await new Promise(resolve=>review.server.close(resolve));
    }
  }

  const sourceReview=await startStatusGanttReview(0,{staleTesting:true,legacyTesting:true});
  try{
    const sourcePage=await browser.newPage({viewport:{width:800,height:760}});
    let failTesting=false;
    await sourcePage.route('**/api/github/refresh',route=>{
      const payload=route.request().postDataJSON();
      return failTesting && payload.repository.endsWith('/status-testing') ?
        route.fulfill({status:502,json:{error:'network'}}) : route.continue();
    });
    await sourcePage.goto(sourceReview.base+'/qa-status-gantt');
    const sourcePanel=sourcePage.locator('[data-status-gantt-sources]');
    await sourcePanel.getByText(/選択中の取得先 example\/status-development.*自動更新済み/).waitFor();
    const notice=sourcePanel.locator('.sg-source-notice');
    assert.equal(await notice.count(),1);
    assert.match(await notice.innerText(),/example\/status-testing.*48時間.*2026-12-13 03:00:00 UTC/);
    assert.match(await sourcePage.locator('.sg-row.sg-test').filter({hasText:'テスト計画を作る'}).innerText(),/進捗未取得 · 11\/10–11\/21 · 期限超過/);
    failTesting=true;
    await sourcePanel.getByRole('button',{name:'GitHubを再取得'}).click();
    await notice.filter({hasText:'取得失敗'}).waitFor();
    assert.match(await notice.innerText(),/example\/status-testing.*取得失敗.*2026-12-13 03:00:00 UTC/);
    await take(sourcePanel,'after-06-source-failure');
    await sourcePage.close();
  }finally{
    await new Promise(resolve=>sourceReview.server.close(resolve));
  }
  console.log(JSON.stringify({rows:4,testing:8,months:6,priorityRows:4,percent:24,rate:1.05,externalRequests:0,pageErrors:0,narrow:geometry,extended,knownEstimate:111}));
}finally{
  await browser.close();
  if(server)await new Promise(resolve=>server.close(resolve));
}
