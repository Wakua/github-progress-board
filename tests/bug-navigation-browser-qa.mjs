// #120: 同じ架空の報告で、一覧の下部 → 詳細 → 一覧の位置と操作を確認する。
// QA_EXPECT_NAVIGATION=previous と QA_PRODUCT_ROOT=<main> で変更前を撮影する。
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
const root=path.resolve(process.env.QA_PRODUCT_ROOT||fileURLToPath(new URL('..',import.meta.url)));
const previous=process.env.QA_EXPECT_NAVIGATION==='previous',prefix=previous?'before':'after';
const artifacts=path.resolve(process.env.QA_ARTIFACT_DIR||'references/bug-navigation-qa');
const data=await mkdtemp(path.join(tmpdir(),'bug-navigation-')),args=[...process.argv],checks=[],errors=[],positions=[];
let fixture,browser,context;
await mkdir(artifacts,{recursive:true});
try {
  process.argv=[args[0],args[1],data,'0',root];fixture=await import('./bug-screens-server.mjs');process.argv=args;
  const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined});
  context=await browser.newContext();context.setDefaultTimeout(10000);
  const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));
  const back=()=>page.getByRole('button',{name:'← 報告一覧へ',exact:true});
  const focused=locator=>locator.evaluate(node=>node===document.activeElement);
  const location=()=>page.evaluate(()=>({x:scrollX,y:scrollY,boardX:document.querySelector('.board')?.scrollLeft??0}));
  const screenshot=name=>page.screenshot({path:path.join(artifacts,prefix+'-'+name+'.jpg'),type:'jpeg',quality:60});
  for(const width of [1100,800,390]) {
    await page.setViewportSize({width,height:width===390?844:700});
    await page.goto(fixture.origin+'/bugs/');await page.locator('.report-row').first().waitFor();
    const searched=page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname==='/api/bugs/reports/search');
    await page.locator('#search').fill('架空');await(await searched).finished();
    if(await page.locator('#filter-groups[hidden]').count())await page.locator('#more').click();
    await page.locator('[data-filter=status] summary').click();
    await page.getByRole('checkbox',{name:'確認完了を除く',exact:true}).check();
    await page.getByRole('checkbox',{name:'確認完了を除く',exact:true}).press('Escape');
    await page.waitForFunction(()=>document.querySelector('#report-count').textContent==='17 / 19件');
    assert.equal(await page.locator('#shortcuts [aria-pressed=true]').count(),0);
    assert.equal(await page.locator('#shortcuts [data-status=""]').getAttribute('aria-pressed'),'false');
    const row=page.locator('.report-row').filter({hasText:'#101'});
    await row.scrollIntoViewIfNeeded();await row.focus();
    const start=await location();assert.ok(start.y>0,'一覧下部から開始する');
    if(!previous && width===800){
      await page.route('**/api/bugs/reports',r=>r.fulfill({status:503,json:{error:'一覧の取得失敗'}}),{times:1});
      await page.reload();
      await page.getByText(/一覧の取得失敗/).first().waitFor();
      await page.reload();
      await row.waitFor();
      await page.waitForFunction(y=>Math.abs(scrollY-y)<=1,start.y);
      assert.equal(await page.locator('#search').inputValue(),'架空');
      assert.equal(await page.locator('#report-count').textContent(),'17 / 19件');
    }
    if(width===800)await screenshot('01-list-bottom');
    await row.press('Enter');await page.locator('#detail h2').filter({hasText:'予約一覧が更新されない'}).waitFor();
    if(!previous && width===800) {
      await page.reload();await back().waitFor();
    }
    if(width===800)await screenshot('02-detail');
    if(width===390)await screenshot('03-mobile-detail');
    if(previous&&width>760) {
      assert.equal(await page.locator('.list').isVisible(),true);
      assert.equal(await back().isVisible(),false);
      checks.push('変更前・幅'+width+'pxは一覧と詳細を併記し、一覧へ戻るボタンを表示しない');
      continue;
    }
    assert.equal(await page.locator('.list').isVisible(),false);
    assert.equal(await back().isVisible(),true);
    const detailTop=await back().evaluate(node=>node.getBoundingClientRect().top);
    assert.ok(detailTop>=0&&detailTop<180,'詳細の先頭が画面内にある');
    if(!previous)assert.equal(await focused(back()),true,'詳細へフォーカスを移す');
    await back().press('Enter');
    assert.equal(await page.locator('.list').isVisible(),true);
    const restored=await location();
    positions.push({width,start,restored,focused:await focused(page.locator('.report-row.active'))});
    if(width===390)await screenshot('04-mobile-return');
    if(!previous) {
      assert.equal(await page.locator('#more').getAttribute('aria-expanded'),'true');
      assert.ok(Math.abs(start.y-restored.y)<=1,'幅'+width+'pxで一覧の位置を復元する '+start.y+' → '+restored.y);
      assert.equal(await focused(page.locator('.report-row.active')),true);
      assert.equal(new URL(page.url()).searchParams.has('report'),false);
      assert.equal(await page.locator('#search').inputValue(),'架空');
      assert.equal(await page.locator('[data-filter=status] input[value=incomplete]').isChecked(),true);
      await page.locator('#refresh').click();await page.waitForFunction(()=>!document.querySelector('#refresh').disabled);
      assert.equal(await page.locator('#detail').isVisible(),false,'一覧で更新しても詳細を開き直さない');
      assert.equal(new URL(page.url()).searchParams.has('report'),false);
      checks.push('幅'+width+'pxで詳細先頭・フォーカス移動、一覧の位置・検索・絞り込み・行のフォーカスを復元し、更新後も一覧を維持');
    } else checks.push('変更前・幅390pxの詳細と戻った一覧を撮影し、復元位置とフォーカスを記録');
  }
  if(!previous) {
    for(const width of [1100,390]) {
      await page.setViewportSize({width,height:700});await page.goto(fixture.origin+'/bugs/');
      await page.locator('.report-row').first().waitFor();await page.locator('#view-board').click();
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'かんばんはページ全体を横にはみ出させない');
      const card=page.locator('.board-card').filter({hasText:'#103'});
      await card.scrollIntoViewIfNeeded();await card.focus();const start=await location();
      await card.press('Enter');await back().waitFor();
      assert.equal(await focused(back()),true);await back().press('Enter');
      const restored=await location();
      assert.ok(Math.abs(start.y-restored.y)<=1);assert.ok(Math.abs(start.boardX-restored.boardX)<=1);
      assert.equal(await focused(page.locator('.board-card.active')),true);
      positions.push({width,mode:'board',start,restored});
      const decision=page.locator('.entry-sub [aria-controls=release-readiness]');
      const inbox=page.locator('.entry-sub [aria-controls=inbox]');
      if(width===390) {
        let release;
        const held=new Promise(resolve=>{release=resolve;});
        await page.route('**/api/bugs/reports',async route=>{await held;await route.continue();},{times:1});
        await page.reload({waitUntil:'commit'});
        await decision.click();
        release();
      } else {
        await decision.click();
        await page.reload();
      }
      await page.locator('.board-card').first().waitFor({state:'attached'});
      await inbox.click();
      const reopened=await location();
      assert.ok(Math.abs(reopened.boardX-restored.boardX)<=1);
      assert.ok(Math.abs(reopened.y-restored.y)<=1);
      if(width===390) {
        let resume;
        const pause=new Promise(resolve=>{resume=resolve;});
        const path='**/api/bugs/reports/search';
        await page.route(path,async route=>{await pause;await route.continue();},{times:1});
        const pending=page.waitForRequest(path);
        await page.reload({waitUntil:'commit'});
        await pending;
        await decision.click();
        resume();
        await page.locator('.board-card').first().waitFor({state:'attached'});
        await inbox.click();
        const afterSearch=await location();
        assert.ok(Math.abs(afterSearch.boardX-restored.boardX)<=1);
        assert.ok(Math.abs(afterSearch.y-restored.y)<=1);
      }
      await page.locator('#view-list').click();
      checks.push('幅'+width+'pxのかんばんで、元の札・ページ位置・横スクロール位置を復元');
    }
    await page.goto(fixture.origin+'/bugs/');await page.locator('.report-row').first().waitFor();
    // 最初の詳細取得の失敗後も一覧を維持し、同じ行から再試行できる。
    let fail=true;
    await page.route('**/api/bugs/reports/*',async route=>{
      if(fail&&route.request().method()==='GET'){fail=false;await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'架空の読込失敗'})});}
      else await route.continue();
    });
    const first=page.locator('.report-row').first();await first.click();await page.locator('#notice.error').waitFor();
    assert.equal(await page.locator('.list').isVisible(),true);
    await first.click();await back().waitFor();await page.unroute('**/api/bugs/reports/*');
    const deepUrl=page.url();await page.reload();await back().waitFor();
    assert.equal(await page.locator('.list').isVisible(),false);await back().press('Enter');
    await page.reload();await page.locator('.report-row').first().waitFor();
    assert.equal(await page.locator('#detail').isVisible(),false);
    checks.push('詳細取得の失敗から再試行し、詳細URLの再読込みと、一覧へ戻った後の再読込みを確認');
    // 詳細の更新を待つ間に戻っても、遅い応答で再び詳細を開かない。
    await page.goto(deepUrl);await back().waitFor();
    let release,entered;const held=new Promise(resolve=>{release=resolve;}),requested=new Promise(resolve=>{entered=resolve;});
    await page.route('**/api/bugs/reports/*',async route=>{entered();await held;await route.continue();});
    await page.locator('#refresh').click();await Promise.race([requested,new Promise((_,reject)=>setTimeout(()=>reject(Error('詳細更新が始まらない')),10000))]);await back().click();release();
    await page.waitForFunction(()=>!document.querySelector('#refresh').disabled);
    assert.equal(await page.locator('.list').isVisible(),true);assert.equal(await page.locator('#detail').isVisible(),false);
    assert.equal(new URL(page.url()).searchParams.has('report'),false);
    await page.unroute('**/api/bugs/reports/*');
    checks.push('詳細の再読込中に戻ると、遅い応答が来ても一覧とURLを維持');
    await page.goto(fixture.origin+'/bugs/');await page.locator('.report-row').first().waitFor();
    if(await page.locator('#filter-groups[hidden]').count())await page.locator('#more').click();
    await page.locator('[data-filter=status] summary').click();
    await page.locator('[data-filter=status] input[value=working]').check();
    await page.locator('[data-filter=status] input[value=working]').press('Escape');
    await page.locator('.report-row').filter({hasText:'#101'}).click();await back().waitFor();
    await page.getByRole('button',{name:'修正済み・公開待ちにする',exact:true}).click();
    await page.locator('#detail > .workflow-fixed').waitFor();await back().click();
    assert.equal(await page.locator('.report-row.active').count(),0);
    assert.equal(await focused(page.locator('#list-heading')),true);
    assert.equal(await page.locator('#list-heading').evaluate(node=>{const rect=node.getBoundingClientRect();return rect.top>=0&&rect.bottom<=innerHeight;}),true);
    assert.equal(await page.locator('[data-filter=status] input[value=working]').isChecked(),true);
    checks.push('詳細で対応状況を進めて絞り込みから外れた報告は、一覧の見出しを画面内に表示してフォーカスを戻す');
    // 同じ札を異なる横位置から開く。最初のタブで列を進め、他のタブは詳細を更新してから戻る。
    const tabs=[];
    for(const x of [100,220,360]) {
      const tab=await context.newPage();tab.on('pageerror',error=>errors.push(error.message));
      await tab.setViewportSize({width:390,height:844});await tab.goto(fixture.origin+'/bugs/');
      await tab.locator('#view-board').click();
      const card=tab.locator('.board-card').filter({hasText:'#108'});
      await card.waitFor();
      const board=tab.locator('.board'),backButton=tab.getByRole('button',{name:'← 報告一覧へ',exact:true});
      await board.evaluate((node,x)=>{node.scrollLeft=x;scrollTo(0,node.getBoundingClientRect().top+scrollY-150);},x);
      // 自動スクロールで開始位置が変わらないよう、現に見えている部分を押す。
      const point=await card.evaluate(node=>{
        const rect=node.getBoundingClientRect(),area=node.closest('.board').getBoundingClientRect();
        return {x:(Math.max(rect.left,area.left)+Math.min(rect.right,area.right))/2,y:rect.top+rect.height/2,pageY:scrollY};
      });
      await tab.mouse.click(point.x,point.y);await backButton.waitFor();
      await backButton.press('Enter');
      assert.equal(await board.evaluate(node=>node.scrollLeft),x,'同じ列なら一部だけ見える札でも横位置を保つ');
      await tab.mouse.click(point.x,point.y);await backButton.waitFor();
      tabs.push({tab,card,backButton,x,pageY:point.pageY});
    }
    for(const {tab,card,backButton,x,pageY} of tabs) {
      if(x===100)await tab.getByRole('button',{name:'修正済み・公開待ちにする',exact:true}).click();
      else await tab.locator('#refresh').click();
      await tab.locator('#detail > .workflow-fixed').waitFor();await backButton.press('Enter');
      assert.equal(await focused(card),true);
      const restored=await card.evaluate(node=>{
        const board=node.closest('.board'),area=board.getBoundingClientRect(),rect=node.getBoundingClientRect();
        return {boardX:board.scrollLeft,y:scrollY,left:rect.left-area.left,right:area.right-rect.right};
      });
      assert.equal(restored.y,pageY);
      assert.ok(restored.left>=0&&restored.right>=0,'列を移った札が左右とも見える');
      if(x===360)assert.equal(restored.boardX,x,'札が収まれば横位置を保つ');
      else assert.ok(restored.boardX>x&&restored.right<1,'札の右端が見える分だけスクロールする');
      positions.push({width:390,mode:'board-moved',start:{boardX:x,y:pageY},restored});
      await tab.close();
    }
    checks.push('幅390pxのかんばんで横位置100・220・360pxから詳細を開き、同じ列の位置を保持し、別の列に移った札は全体が見える分だけ補正');
    // 更新完了の通知が表示されるため、初回表示の位置とは別に検証する。
    await page.goto(fixture.origin+'/bugs/');
    await page.locator('#view-list').click();
    await page.locator('.report-row').first().click();
    await back().waitFor();
    const refresh=page.locator('#refresh');
    await refresh.press('Enter');
    await page.waitForFunction(()=>!document.querySelector('#refresh').disabled);
    assert.ok(await focused(refresh));
    await back().press('Enter');
    checks.push('詳細で更新を終えても更新ボタンのフォーカスを保つ');
    // #284 役割の再読込だけが失敗したときは、一覧へ戻る前に警告と再取得の入口が見える。
    await page.setViewportSize({width:390,height:844});
    await page.goto(fixture.origin+'/bugs/');
    await page.locator('#view-list').click();
    // 上の試験で選んだ「対応中」を外し、受付済みの報告を開く。
    await page.locator('#shortcuts [data-status=""]').click();
    const row=page.locator('.report-row').filter({hasText:'#102'});
    await row.scrollIntoViewIfNeeded();await row.focus();
    const start=await location();assert.ok(start.y>0);
    await row.press('Enter');await back().waitFor();
    await page.route('**/api/bugs/tag-roles',route=>route.fulfill({status:503,json:{error:'保存処理を完了できませんでした。入力を保持して再試行してください。'}}),{times:1});
    await page.getByRole('button',{name:'対応を始める',exact:true}).click();
    await page.locator('#detail > .workflow-working').waitFor();
    const notice=page.locator('#notice.error');
    await notice.waitFor();
    const warning=await notice.textContent();
    assert.match(warning,/タグの役割/);
    for(const control of [notice,page.locator('#refresh'),back()]) {
      assert.ok(await control.evaluate(node=>{const rect=node.getBoundingClientRect();return rect.top>=0&&rect.bottom<=innerHeight;}));
    }
    await back().press('Enter');
    assert.ok(Math.abs((await location()).y-start.y)<=1);
    assert.equal(await focused(row),true);
    assert.equal(await notice.textContent(),warning);
    await page.locator('#refresh').click();await page.waitForFunction(()=>!document.querySelector('#refresh').disabled);
    assert.equal(await notice.count(),0);
    checks.push('幅390pxで対応状況の保存直後に警告と更新ボタンが見え、一覧復帰で元の位置・行のフォーカスを保ち、更新で警告が消える');
  }
  assert.deepEqual(errors,[]);
  const result={at:new Date().toISOString(),productCommit:execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8',windowsHide:true}).trim(),checks,positions,errors};
  await writeFile(path.join(artifacts,prefix+'-summary.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
} finally {
  process.argv=args;await context?.close();await browser?.close();
  if(fixture){await new Promise(resolve=>fixture.server.close(resolve));await fixture.server.bugClosed;}
  const relative=path.relative(tmpdir(),data);assert.ok(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative));
  await rm(data,{recursive:true,force:true});
}
