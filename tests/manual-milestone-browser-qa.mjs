import {pathToFileURL} from 'node:url';
import {savePeriod} from '../dist/manual-period.mjs';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createProgressServer} from '../server.mjs';
import {addGoal,addTask,registerProject,emptyWorkspace,STORAGE_KEY} from '../dist/workspace.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dir=await mkdtemp(join(tmpdir(),'manual-milestone-'));
const server=createProgressServer({repositories:[],githubRepository:null,statusGantt:null,testBugRepository:null,
  dataDir:join(dir,'bug'),testDataDir:join(dir,'test')});
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
try {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const context=await browser.newContext({viewport:{width:800,height:800}});
  const page=await context.newPage();
  const errors=[];
  await context.route('**/*',r=>{
    if (new URL(r.request().url()).origin===base) return r.continue();
    errors.push('外部通信');
    return r.abort();
  });
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{
    value:{writeText:async value=>{window.qaKey=value;}}
  }));
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(6000);
  const input=emptyWorkspace();
  const {data,id}=registerProject(input,{name:'市民音楽会'},()=> 'demo');
  addGoal(data,id,{title:'開演準備'},()=> 'g');
  for (const [key,title,startDate,endDate] of [['a','楽器を運ぶ','2027-01-05','2027-01-09'],['b','舞台を整える','2027-01-10','2027-01-15']]){
   const row=addTask(data,id,{title,goalId:'g',status:'todo',estimatePoints:2},()=>key);
   row.iterationId=savePeriod(data,id,{title,startDate,endDate});
  }
  await page.goto(base);
  await page.evaluate(([k,w])=>{
    localStorage.setItem(k,JSON.stringify(w));
    localStorage.setItem('progress-tool.view.v1','{"tab":"gantt"}');
  },[STORAGE_KEY,input]);
  const read=()=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)).projects[0].data,STORAGE_KEY);
  const button=name=>page.getByRole('button',{name,exact:true});
  const manage=async()=>{
    await page.locator('summary[aria-label="プロジェクトの操作"]').click();
    await button('登録・取込').click();
  };
  await page.reload();
  await page.locator('.add-checkpoint').click();
  await page.locator('#milestone-name').fill('会場下見');
  await page.locator('#milestone-date').fill('2027-01-07');
  await button('登録して保存').click();
  await page.locator('.checkpoint-row').waitFor();
  assert.equal(await page.locator('.checkpoint-row button:focus').count(),1);
  await page.keyboard.press('Enter');
  await page.locator('#milestone-name').waitFor();
  assert.equal(await page.locator('#milestone-name').inputValue(),'会場下見');
  await page.keyboard.press('Escape');
  await manage();
  await button('CLI接続を許可').click();
  await page.locator('summary[aria-label="プロジェクトの操作"]').click();
  await button('接続キーをコピー').click();
  const key=await page.evaluate(()=>window.qaKey);
  async function cli(project,revision,ops,expectedError) {
    const command=revision?['apply','--revision',revision]:['list'];
    const child=spawn(process.execPath,['scripts/manual-plan.mjs',...command,'--project',project,'--url',base],
      {env:{...process.env,MANUAL_PLAN_TOKEN:key},windowsHide:true});
    let out='',err='';
    child.stdout.setEncoding('utf8').on('data',s=>{out+=s;});
    child.stderr.setEncoding('utf8').on('data',s=>{err+=s;});
    child.stdin.end(ops?JSON.stringify(ops):'');
    const [code]=await once(child,'close');
    if (expectedError) {
      assert.equal(code,1);
      assert.match(err,expectedError);
      return;
    }
    assert.equal(code,0,err);
    return JSON.parse(out);
  }
  const current=await cli(id);
  assert.equal(current.milestones[0].date,'2027-01-07');
  const ops=[
    {op:'milestone.update',id:current.milestones[0].id,date:'2027-01-08'},
    {op:'milestone.add',goalId:'g',title:'公開リハーサル',date:'2027-01-20'},
  ];
  await cli('other',current.revision,ops,/一致しません/);
  await cli(id,current.revision,ops);
  await cli(id,current.revision,ops,/版が変わりました/);
  await page.locator('.checkpoint-row time',{hasText:'2027/01/08'}).waitFor();
  await page.locator('.checkpoint-row button',{hasText:'公開リハーサル'}).click();
  await page.locator('#milestone-date').fill('2027-01-21');
  await cli(id,(await cli(id)).revision,ops,/画面で編集中/);
  await button('更新して保存').click();
  await page.locator('#detail-dialog').waitFor({state:'hidden'});
  assert.match(await page.locator('.checkpoint-row button:focus').innerText(),/公開リハーサル/);
  const final=await cli(id);
  assert.deepEqual(final.milestones.map(m=>m.date),['2027-01-08','2027-01-21']);
  assert.deepEqual(final.tasks,current.tasks);
  assert.deepEqual((await read()).tasks,data.tasks);
  await page.clock.setFixedTime(new Date('2027-01-05T03:00:00Z'));
  await page.reload();
  await button('開演準備').click();
  async function checkRows(view) {
    await view.locator('.checkpoint-row time',{hasText:'2027/01/21'}).waitFor({timeout:4000});
    assert.equal(await view.locator('.checkpoint-row').count(),2);
    assert.equal(await view.locator('[data-checkpoint-date]').count(),2);
    // 1月5日を基準に、各目盛りで1月8日と21日の中央に旗があるかを測る。
    for (const [scale,first,days] of [['day',4,1],['week',4,7],['month',1,31]]) {
      await view.locator(`.scale-buttons button[data-scale="${scale}"]:visible`).click();
      const ticks=view.locator('.dates:visible > span');
      for (const date of [8,21]) {
        const tick=await ticks.nth(Math.floor((date-first)/days)).boundingBox();
        const flag=await view.locator(`[data-checkpoint-date="2027-01-${String(date).padStart(2,'0')}"]`).boundingBox();
        const expected=tick.x+tick.width*((date-first)%days+0.5)/days;
        const actual=flag.x+flag.width/2;
        assert.ok(Math.abs(actual-expected)<1,`${scale} 1/${date}: ${actual} vs ${expected}`);
      }
    }
  }
  await checkRows(page);
  const search=page.locator('[data-gantt-filter="search"]:visible');
  await search.fill('一致する作業なし');
  await page.locator('.gantt-filter-empty:visible').waitFor();
  assert.equal(await page.locator('.checkpoint-row:visible').count(),0);
  await search.fill('舞台を整える');
  await page.locator('.checkpoint-row:visible').first().waitFor();
  assert.equal(await page.locator('.checkpoint-row:visible').count(),2);
  await search.fill('');
  await page.locator('.goal-heading button',{hasText:'内訳'}).first().click();
  await page.locator('[data-gantt=details-body]',{hasText:'公開リハーサル'}).waitFor();
  await page.keyboard.press('Escape');
  const file=join(dir,'plan.html');
  const [download]=await Promise.all([page.waitForEvent('download'),button('HTMLを保存').click()]);
  await download.saveAs(file);
  const offline=await browser.newPage({viewport:{width:390,height:844}});
  offline.on('pageerror',e=>errors.push(e.message));
  await offline.context().setOffline(true);
  await offline.goto(pathToFileURL(file).href);
  await checkRows(offline);
  assert.equal(await offline.locator('.add-checkpoint,.checkpoint-row button').count(),0);
  // 一方のタブで保存した後、もう一方の編集中の名前で上書きできない。
  const peer=await context.newPage();
  peer.setDefaultTimeout(6000);
  peer.on('pageerror',e=>errors.push(e.message));
  await peer.goto(base);
  for (const tab of [page,peer]) {
    await tab.locator('.checkpoint-row button',{hasText:'公開リハーサル'}).click();
  }
  await page.locator('#milestone-name').fill('古いタブの変更');
  await peer.locator('#milestone-date').fill('2027-01-22');
  await peer.getByRole('button',{name:'更新して保存'}).click();
  await page.locator('#storage-warning').waitFor();
  assert.ok(await button('更新して保存').isDisabled());
  assert.deepEqual((await read()).milestones.map(m=>[m.title,m.date]),
    [['会場下見','2027-01-08'],['公開リハーサル','2027-01-22']]);
  await peer.close();
  const blank=emptyWorkspace();
  const project=registerProject(blank,{name:'次回'},()=> 'demo2');
  addGoal(project.data,project.id,{title:'開催準備'},()=> 'goal2');
  await page.evaluate(([k,w])=>localStorage.setItem(k,JSON.stringify(w)),[STORAGE_KEY,blank]);
  await page.reload();
  await manage();
  await button('中間マイルストーン').click();
  await page.locator('#milestone-name').fill('打合せ');
  await page.locator('#milestone-date').fill('2027-01-10');
  await button('登録して保存').click();
  await page.locator('#tab-gantt').click();
  await page.locator('.checkpoint-row',{hasText:'打合せ'}).waitFor();
  assert.equal((await read()).tasks.length,0);
  await page.locator('.checkpoint-row button').click();
  await page.locator('#milestone-date').fill('2099-01-01');
  await button('更新して保存').click();
  await page.locator('.checkpoint-row .unavailable',{hasText:'表示範囲外'}).waitFor();
  assert.equal(await page.locator('[data-checkpoint-date]').count(),0);
  assert.deepEqual(errors,[]);
  console.log('画面とCLIの双方向更新、別計画・競合拒否、再読込、折り畳み、オフライン表示を確認');
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  await rm(dir,{recursive:true,force:true});
}
