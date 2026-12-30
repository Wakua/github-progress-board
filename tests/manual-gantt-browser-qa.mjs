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
const dir=await mkdtemp(join(tmpdir(),'manual-links-'));
const server=createProgressServer({repositories:[],githubRepository:null,statusGantt:null,testBugRepository:null,
  dataDir:join(dir,'bug'),testDataDir:join(dir,'test')});
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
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
  await page.clock.setFixedTime(new Date('2027-01-05T03:00:00Z'));
  const input=emptyWorkspace();
  const {data,id}=registerProject(input,{name:'市民音楽会'},()=> 'demo');
  addGoal(data,id,{title:'公演準備'},()=> 'g');
  for(const [key,title,s,e,o,deps] of [
  ['a','曲目を確定する','01-11','01-17','青木',[]],
  ['b','案内の原稿を書く','01-04','01-12','井上',['a']],
  ['c','案内を校正する','01-08','01-15','中村',['b']],
  ['d','ポスターを印刷する','01-21','02-15','森',['c']]]){
   const row=addTask(data,id,{title,goalId:'g',status:'todo',estimatePoints:2},()=>key);
   row.owner=o; row.deps=deps;
   row.iterationId=savePeriod(data,id,{title,startDate:'2027-'+s,endDate:'2027-'+e});
  }
  await page.goto(base);
  await page.evaluate(([k,w])=>{
    localStorage.setItem(k,JSON.stringify(w));
    localStorage.setItem('progress-tool.view.v1','{"tab":"gantt"}');
  },[STORAGE_KEY,input]);
  await page.reload();
  const button=name=>page.getByRole('button',{name,exact:true});
  async function checkLines(view){
    await view.locator('button[data-scale=day]:visible').click();
    const edges=view.getByRole('button',{name:'全前提線'});
    if(await edges.getAttribute('aria-pressed')==='false') await edges.click();
    const timeline=view.locator('.timeline-scroll:visible');
    await view.mouse.move(5,5);
    // 前提線を隠した画面との差が、横移動後も日程欄だけに収まることを確かめる。
    const hidden={style:'.connections { visibility: hidden !important }'};
    for(const offset of [180,345,100]){
      await timeline.evaluate((scroll,x)=>scroll.scrollLeft=x,offset);
      const {x,y,width,height}=await timeline.boundingBox();
      const right=await timeline.locator('.name').first().evaluate(el=>el.getBoundingClientRect().right);
      const fixed={x,y,width:Math.floor(right-x),height};
      const dates={x:Math.ceil(right),y,width:Math.floor(width-fixed.width)-1,height};
      assert.equal(await timeline.evaluate(el=>el.scrollLeft),offset);
      const same=async clip=>(await view.screenshot({clip})).equals(await view.screenshot({clip,...hidden}));
      assert.equal(await same(fixed),true,'前提線は固定列に重ならない '+offset+'px');
      assert.equal(await same(dates),false,'日程欄には前提線が見える '+offset+'px');
    }
  }
  await checkLines(page);
  const file=join(dir,'plan.html');
  const [download]=await Promise.all([page.waitForEvent('download'),button('HTMLを保存').click()]);
  await download.saveAs(file);
  const offline=await browser.newPage({viewport:{width:375,height:844}});
  offline.on('pageerror',e=>errors.push(e.message));
  await offline.context().setOffline(true);
  await offline.goto(pathToFileURL(file).href);
  await checkLines(offline);
  assert.deepEqual(errors,[]);
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
  await rm(dir,{force:true,recursive:true});
}
