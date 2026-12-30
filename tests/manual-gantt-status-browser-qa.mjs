import {pathToFileURL} from 'node:url';
import {savePeriod} from '../dist/manual-period.mjs';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createProgressServer} from '../server.mjs';
import {addGoal,addTask,registerProject,emptyWorkspace,STORAGE_KEY} from '../dist/workspace.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
const dir=await mkdtemp(join(tmpdir(),'manual-links-'));
const server=createProgressServer({repositories:[],githubRepository:null,statusGantt:null,testBugRepository:null,
  dataDir:join(dir,'bug'),testDataDir:join(dir,'test')});
try {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const context=await browser.newContext({viewport:{width:800,height:760}});
  const page=await context.newPage();
  const errors=[];
  await context.route('**/*',r=>{
    if (new URL(r.request().url()).origin===base) return r.continue();
    errors.push('外部通信');return r.abort();
  });
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(4500);
  await page.clock.setFixedTime(new Date('2026-12-20T03:00:00Z'));
  const input=emptyWorkspace();
  const {data,id}=registerProject(input,{name:'市民音楽会'},()=> 'demo');
  addGoal(data,id,{title:'公演準備'},()=> 'g');
  for(const [key,title,s,e,o,status,deps] of [
  ['z','会場を予約する','12-01','12-05','青木','done',[]],
  ['a','曲目を確定する','12-17','12-23','青木','active',[]],
  ['b','案内の原稿を書く','12-14','12-18','井上','todo',['a']],
  ['c','案内を校正する','12-23','12-29','青木','review',['b']],
  ['d','会場を下見する','12-27','12-27','青木','unknown',[]],
  ['e','ポスターを印刷する','12-29','12-31','森','todo',['c']]]){
   const row=addTask(data,id,{title,goalId:'g',estimatePoints:2,criteria:['内容','時刻']},()=>key);
   row.owner=o; row.deps=deps;row.status=status;
   if(status==='active')row.criteria[0].checked=true;
   if(status==='review'||status==='done') row.criteria.forEach(k=>k.checked=true);
   if(key==='a')row.coOwners=['井上'];if(key==='b')row.coOwners=['青木'];
   row.iterationId=savePeriod(data,id,{title,startDate:'2026-'+s,endDate:'2026-'+e});
  }
  data.tasks.find(t=>t.id==='a').workProgressPercent=40;
  await page.goto(base);
  await page.evaluate(([k,w])=>{
    localStorage.setItem(k,JSON.stringify(w));
    localStorage.setItem('progress-tool.view.v1','{"tab":"gantt"}');
  },[STORAGE_KEY,input]);
  await page.reload();
  const button=name=>page.getByRole('button',{name,exact:true});
  async function checkSummary(view,expected){
    const summary=view.locator('[data-panel=overlaps]:visible');
    await summary.waitFor();
    assert.equal((await summary.innerText()).replace(/\s+/g,' '),expected);
    assert.ok(await summary.evaluate(el=>{
      const bounds=el.getBoundingClientRect();
      return bounds.left>=0 && bounds.right<=innerWidth && el.scrollWidth<=el.clientWidth;
    }));
  }
  async function inspect(view){
    await checkSummary(view,'担当の重複 複数日 1組 1日重複 1組 同日受渡 1組');
    const labels=view.locator('.task-button .manual-status');
    await labels.first().waitFor();
    assert.deepEqual(await labels.allTextContents(),['完了','作業中','未着手','確認待ち','未確認','未着手']);
    assert.ok(await labels.evaluateAll(nodes=>nodes.every(el=>
      el.clientWidth>=el.scrollWidth && el.clientHeight>=el.scrollHeight && getComputedStyle(el).clipPath==='none')));
    const active=view.locator('[data-bar="local:a"]');
    assert.match(await active.getAttribute('title'),/作業中.*40%/);
    assert.match(await view.locator('[data-bar="local:b"]').getAttribute('title'),/未着手.*未入力/);
    assert.match(await active.evaluate(el=>getComputedStyle(el).backgroundImage),/repeating-linear-gradient/);
    assert.equal(await active.evaluate(el=>el.style.getPropertyValue('--progress')),'40%');
    assert.match(await view.locator('[data-goal-bar="local:g"]').getAttribute('title'),/12\/01.*12\/31/);
    await view.locator('[data-panel=overlaps]:visible').click();
    const dialog=view.locator('dialog[open]');
    assert.match(await dialog.innerText(),/複数日\s+1組[\s\S]*井上、青木[\s\S]*1日重複\s+1組[\s\S]*同日受渡\s+1組/);
    await view.keyboard.press('Escape');
    await view.getByRole('button',{name:'担当者別',exact:true}).click();
    const warnings=view.locator('[data-task="local:a"] .owner-conflict');
    assert.equal(await warnings.count(),2);
    await view.getByRole('button',{name:'担当者別',exact:true}).click();
  }
  await page.setViewportSize({width:375,height:844});
  await inspect(page);
  const file=join(dir,'plan.html');
  const [download]=await Promise.all([page.waitForEvent('download'),button('HTMLを保存').click()]);
  await download.saveAs(file);
  const offline=await browser.newPage({viewport:{width:375,height:844}});
  offline.on('pageerror',e=>errors.push(e.message));
  await offline.context().setOffline(true);
  await offline.goto(pathToFileURL(file).href);
  await inspect(offline);
  // 主担当だけで終了日と次の開始日が同じ場合、複数日の警告と取り違えない。
  for (const task of data.tasks) {
    delete task.coOwners;
    if (task.id==='d') task.owner='田中';
  }
  await page.evaluate(([key,workspace])=>localStorage.setItem(key,JSON.stringify(workspace)),[STORAGE_KEY,input]);
  await page.reload();
  await checkSummary(page,'担当の重複 同日受渡 1組');
  assert.deepEqual(errors,[]);
} finally {
  await browser.close();server.closeAllConnections();server.close();await rm(dir,{force:true,recursive:true});
}
