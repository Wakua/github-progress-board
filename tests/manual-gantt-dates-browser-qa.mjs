import {pathToFileURL} from 'node:url';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {createProgressServer} from '../server.mjs';
import {savePeriod} from '../dist/manual-period.mjs';
import {addGoal,addTask,registerProject,emptyWorkspace,STORAGE_KEY} from '../dist/workspace.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dir=await mkdtemp(join(tmpdir(),'manual-dates-'));
const server=createProgressServer({repositories:[],githubRepository:null,statusGantt:null,testBugRepository:null,
  dataDir:join(dir,'bug'),testDataDir:join(dir,'test')});
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
try {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const context=await browser.newContext({viewport:{width:800,height:740}});
  const page=await context.newPage();
  const errors=[];
  await context.route('**/*',r=>{
    if (new URL(r.request().url()).origin===base) return r.continue();
    errors.push('外部通信');
    return r.abort();
  });
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(5000);
  const input=emptyWorkspace();
  const {data,id}=registerProject(input,{name:'市民音楽会'},()=> 'demo');
  addGoal(data,id,{title:'開演準備'},()=> 'g');
  for (const [key,title,start,end,status,owner,deps] of [
    ['a','舞台を整える',5,8,'active','佐藤',[]],
    ['b','照明を調整する',11,15,'todo','田中',['a']],
    ['h','本番を通す',5,8,'todo','森',['b']],
  ]){
   const row=addTask(data,id,{title,goalId:'g',status:'todo',estimatePoints:2},()=>key);
   const date=n=>'2027-01-'+String(n).padStart(2,'0');
   if (start) row.iterationId=savePeriod(data,id,{title:key,startDate:date(start),endDate:date(end)});
   Object.assign(row,{status,owner,deps});
  }
  await page.clock.setFixedTime(new Date('2027-01-10T01:00:00Z'));
  await page.goto(base);
  await page.evaluate(([k,w])=>{
    localStorage.setItem(k,JSON.stringify(w));
    localStorage.setItem('progress-tool.view.v1','{"tab":"attention"}');
  },[STORAGE_KEY,input]);
  const read=()=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)).projects[0].data,STORAGE_KEY);
  await page.reload();
  await page.locator('#attention-panel').waitFor();
  const initial=await read();
  await page.locator('#tab-gantt').click();
  async function check(p) {
    const task=p.locator('.task-button[data-task="local:a"]');
    const bar=p.locator('[data-bar="local:a"]');
    const badge=task.locator('.manual-overdue');
    const detail=p.locator('dialog[open]');
    await badge.waitFor();
    assert.equal(await badge.innerText(),'期限切れ');
    assert.match(await bar.getAttribute('aria-label'),/期限切れ/);
    assert.equal(await bar.evaluate(el=>getComputedStyle(el,'::before').content),'"!"');
    await task.focus();
    await p.keyboard.press('Enter');
    await detail.waitFor();
    assert.match(await detail.innerText(),/2027-01-08\s*期限切れ/);
    await p.keyboard.press('Escape');
    await p.locator('.task-button[data-task="local:a"]:focus').waitFor();
    await p.setViewportSize({width:375,height:812});
    await p.locator('.wide-theme').click();
    const visible=await badge.evaluate(el=>{
      const bounds=el.getBoundingClientRect();
      const cell=el.closest('button').getBoundingClientRect();
      return el.scrollWidth<=el.clientWidth && bounds.left>=cell.left && bounds.right<=cell.right;
    });
    assert.ok(visible);
    const grip=p.locator('.name-grip:visible');
    for(let i=0;i<8;i++) await grip.press('ArrowLeft');
    assert.equal(await grip.getAttribute('aria-valuenow'),'144');
    assert.equal(await badge.evaluate(el=>getComputedStyle(el,'::before').display),'block');
    assert.ok(await badge.evaluate(el=>el.clientHeight<=el.closest('button').clientHeight));
    assert.match(await task.getAttribute('aria-description'),/期限切れ/);
    assert.match(await task.getAttribute('aria-label'),/舞台を整える/);
    assert.ok(await task.evaluate(el=>{
      const status=el.querySelector('.manual-status');
      const name=el.querySelector('.task-name');
      return status.scrollWidth<=status.clientWidth && status.clientHeight>=status.scrollHeight &&
        name.clientWidth>=32 && el.scrollWidth<=el.clientWidth;
    }));
    await task.focus();
    await p.keyboard.press('Enter');
    await detail.waitFor();
    assert.match(await detail.innerText(),/舞台を整える[\s\S]*期限切れ/);
    await p.keyboard.press('Escape');
    await grip.press('Enter');
    await bar.click();
    await detail.waitFor();
    assert.match(await detail.innerText(),/期限切れ/);
    await p.keyboard.press('Escape');
    const successor=p.locator('.task-button[data-task="local:h"]');
    await successor.click();
    const notice=detail.getByText(/日程の矛盾/);
    await notice.waitFor();
    assert.match(await detail.innerText(),/前提待ち/);
    assert.match(await notice.innerText(),/2027-01-05.*2027-01-15/);
    assert.ok(await detail.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await detail.locator('[data-follow="local:b"]').click();
    assert.equal(await detail.locator('li:has([data-follow="local:a"]) .warn').count(),0);
    assert.match(await detail.locator('li:has([data-follow="local:h"])').innerText(),/日程の矛盾/);
    await p.keyboard.press('Escape');
    await p.locator('.task-button[data-task="local:h"]:focus').waitFor();
    await p.setViewportSize({width:800,height:740});
  }
  await check(page);
  const file=join(dir,'chart.html');
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'HTMLを保存',exact:true}).click()]);
  await download.saveAs(file);
  const offline=await browser.newPage({viewport:{width:800,height:740}});
  offline.on('pageerror',e=>errors.push(e.message));
  await offline.context().setOffline(true);
  offline.setDefaultTimeout(5000);
  await offline.goto(pathToFileURL(file).href);
  await check(offline);
  assert.deepEqual(await read(),initial);
  assert.deepEqual(errors,[]);
  console.log('手動ガントと保存HTMLで期限切れの行・棒から詳細を開き、前提待ちと日程の矛盾、保存値を確認');
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  await rm(dir,{recursive:true,force:true});
}
