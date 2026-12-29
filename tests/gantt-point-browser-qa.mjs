import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ganttSnapshot } from './gantt-fixture.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.QA_BASE_URL || 'http://127.0.0.1:4435/';
const screens = process.env.GANTT_SCREEN_DIR;
const viewport = {width:800, height:920};
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
const directory = await mkdtemp(join(tmpdir(),'gantt-point-'));
const errors = [], outside = [];
try {
  const board = await browser.newPage({viewport,acceptDownloads:true});
  const offline = await browser.newContext({viewport,offline:true});
  for (const context of [board.context(),offline]) {
    context.on('request',request=>{
      if (/^https?:/.test(request.url()) && !request.url().startsWith(base)) outside.push(request.url());
    });
    context.on('page',page=>page.on('pageerror',error=>errors.push(error.message)));
  }
  board.on('pageerror',error=>errors.push(error.message));
  await board.goto(new URL('qa-review',base).href);
  await board.locator('#qa-clock').evaluate(clock=>clock.hidden=true);
  await board.getByRole('button',{name:'リリースAの詳細',exact:true}).click();
  await board.getByLabel('計算に使うProject').selectOption('sample-project');
  const chart = board.locator('.gantt[data-milestone]');
  const button = (view,number) => view.locator('[data-task$="/'+number+'"]');
  const bar = (view,number) => view.locator('[data-bar$="/'+number+'"]');
  const expand = async view => {
    const collapsed = view.locator('[data-parent][aria-expanded=false]:visible');
    while(await collapsed.count()) await collapsed.first().click();
  };
  const take = async (target,name) => {
    if (screens) await target.screenshot({path:join(screens,name+'.jpg'),type:'jpeg',quality:60});
  };
  const select = (view,scale) => view.locator('button[data-scale="'+scale+'"]').click();
  const metric = locator => locator.evaluate(element=>{
    const style=getComputedStyle(element);
    return { fill:style.backgroundColor, border:parseFloat(style.borderTopWidth),
      stroke:style.borderTopColor, rotated:style.transform!=='none',
      span:parseFloat(element.style.getPropertyValue('--span')) };
  });
  const taskKinds = async (view,label) => {
    const result = {};
    for (const [number,zero,critical] of [[201,true,false],[202,false,true],[210,true,true],[301,false,false]]) {
      const task = bar(view,number);
      await task.waitFor();
      const style=await metric(task);
      assert.equal(style.rotated,zero,label+' #'+number+' の形');
      assert.equal(style.span===0,zero);
      assert.equal(await button(view,number).locator('.critical-mark').count(),critical ? 1 : 0);
      assert.doesNotMatch(await button(view,number).innerText(),/◆/);
      assert.equal((await button(view,number).getAttribute('aria-label')).includes('、0日'),zero);
      assert.equal((await task.getAttribute('aria-label')).includes('クリティカル'),critical);
      result[number]=style;
    }
    assert.equal(result[201].fill,result[210].fill);
    assert.notEqual(result[201].fill,result[301].fill);
    const [red,green,blue] = result[201].fill.match(/\d+/g).map(Number);
    assert.ok(red>green && red>blue);
    assert.ok(result[210].border > result[201].border);
    assert.ok(result[202].border > result[301].border);
    assert.equal(result[210].stroke,result[202].stroke);
    assert.ok(await view.locator('.legend').getByText('0日',{exact:true}).isVisible());
    assert.ok(await view.locator('.legend').getByText('太枠はクリティカルパス',{exact:true}).isVisible());
    assert.equal(await view.locator('[data-gantt=due-marker]').count(),1);
    assert.ok(await view.locator('.critical-edge:visible').count()>0);
    return result;
  };
  const details = async (page,view,label) => {
    await button(view,210).press('Enter');
    const dialog=view.locator('dialog[open]');
    await dialog.waitFor();
    assert.match(await dialog.innerText(),/0日/);
    const mark=dialog.getByRole('img',{name:'クリティカル',exact:true});
    assert.equal(await mark.count(),1);
    assert.equal(await mark.innerText(),'');
    if (label==='board') await take(dialog,'after-02-point-details');
    await page.keyboard.press('Escape');
    await button(view,202).press('Enter');
    const edge=dialog.getByRole('img',{name:'クリティカルな接続',exact:true});
    assert.ok(await edge.count()>0);
    assert.equal(await edge.first().innerText(),'');
    await page.keyboard.press('Escape');
  };
  const checkLeadingPoint = async (view,critical) => {
    const timeline = view.locator('.timeline-scroll');
    const point = bar(view,201);
    for (const scale of ['day','week','month']) {
      await select(view,scale);
      await timeline.evaluate(scroll=>scroll.scrollLeft=0);
      const position = await point.evaluate(element=>{
        const box=element.getBoundingClientRect();
        const name=element.closest('.row').querySelector('.name');
        return {left:box.left,width:box.width,nameRight:name.getBoundingClientRect().right,
          shadow:getComputedStyle(name).boxShadow,scroll:element.closest('.timeline-scroll').scrollLeft,
          border:parseFloat(getComputedStyle(element).borderTopWidth)};
      });
      assert.equal(position.scroll,0);
      assert.ok(position.left>=position.nameRight && position.width>0,JSON.stringify(position));
      assert.equal(position.shadow,'none');
      assert.equal(position.border,critical ? 2 : 1);
    }
  };
  const inspect = async (page,view,label,photo) => {
    await expand(view);
    const theory={};
    for(const scale of ['day','week','month']){
      await select(view,scale);
      theory[scale]=await taskKinds(view,label+' '+scale);
    }
    await take(view.getByRole('region',{name:'作業の日程と依存関係',exact:true}),photo);
    await details(page,view,label);
    await page.setViewportSize({width:320,height:700});
    assert.equal(await view.locator('.legend').evaluate(legend=>legend.scrollWidth<=legend.clientWidth),true);
    await taskKinds(view,label+' 320px');
    await checkLeadingPoint(view,false);
    await page.setViewportSize(viewport);
    return theory;
  };
  const save = async name => {
    const downloaded=board.waitForEvent('download');
    await board.getByRole('button',{name:'HTMLを保存',exact:true}).click();
    const path=join(directory,name);
    await (await downloaded).saveAs(path);
    const saved=await offline.newPage();
    await saved.goto(pathToFileURL(path).href);
    return saved;
  };

  const regular=await inspect(board,chart,'board','after-01-point-board');
  const saved=await save('release.html');
  const exported=await inspect(saved,saved.locator('.gantt'),'offline','after-03-point-html');
  assert.deepEqual(exported,regular);
  await saved.close();

  await board.locator('button[data-mode=plan]').click();
  const plan=board.locator('.gantt').first();
  await expand(plan);
  const checkPlan = async view => {
    const point=await metric(bar(view,210));
    assert.equal(point.fill,regular.month[210].fill);
    assert.equal(point.rotated,true);
    assert.equal(point.border,regular.month[201].border);
    assert.equal(await view.locator('.legend .critical-mark').isVisible(),false);
    assert.ok(await view.locator('.legend').getByText('0日',{exact:true}).isVisible());
    assert.ok(await view.locator('[data-goal-bar$="/200"]').isVisible());
  };
  await checkPlan(plan);
  const savedPlan=await save('plan.html');
  await checkPlan(savedPlan.locator('.gantt'));
  await board.locator('button[data-mode=release]').click();
  await board.route('**/api/github/refresh',route=>route.fulfill({
    json:ganttSnapshot('points',100,'2026-11-02T00:00:01Z')
  }));
  await board.getByRole('button',{name:'GitHubを再取得',exact:true}).click();
  await chart.locator('[data-bar$="/201"].critical').waitFor({state:'attached'});
  await expand(chart);
  await board.setViewportSize({width:320,height:700});
  await checkLeadingPoint(chart,true);
  const savedCritical=await save('critical.html');
  await savedCritical.setViewportSize({width:320,height:700});
  await checkLeadingPoint(savedCritical.locator('.gantt'),true);
  assert.deepEqual(outside,[]);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({checked:['日','週','月'],views:['通常','保存HTML','計画全体','計画全体の保存HTML'],
    point:regular.month[201],critical:regular.month[202],both:regular.month[210],ordinary:regular.month[301],outsideRequests:outside.length,pageErrors:errors.length}));
} finally {
  await browser.close();
  await rm(directory,{recursive:true,force:true});
}
