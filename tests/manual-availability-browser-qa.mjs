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
const dir=await mkdtemp(join(tmpdir(),'manual-availability-'));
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
  for (const [key,title,startDate,endDate] of [['a','楽器を運ぶ','2026-12-28','2027-01-06'],['b','舞台を整える','2027-01-04','2027-01-15']]){
   const row=addTask(data,id,{title,goalId:'g',status:'todo',estimatePoints:2},()=>key);
   row.owner=key==='a'?'青木':'井上';
   row.iterationId=savePeriod(data,id,{title,startDate,endDate});
  }
  const c=addTask(data,id,{title:'受付を整える',goalId:'g',status:'todo',estimatePoints:0},()=> 'c');
  c.owner='森';c.iterationId=data.tasks[1].iterationId;
  data.milestones=[{id:'m',projectId:id,title:'通し稽古',date:'2027-01-05',goalId:'g'}];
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
  const mode=button('担当者別');
  const state=name=>page.locator('button.staff-state[data-owner="'+name+'"]');
  await mode.click();
  assert.equal(await state('青木').textContent(),'不明');
  await page.locator('button[data-task="local:a"]').first().click();
  await button('担当を編集').click();
  await page.locator('#task-co-owners').fill('井上');
  assert.match(await page.locator('#team-warning').innerText(),/舞台を整える.*2027-01-04 ～ 2027-01-06/);
  await button('担当を更新').click();
  await page.locator('#period-warning').waitFor({state:'visible'});
  assert.match(await page.locator('#period-warning').innerText(),/舞台を整える/);
  await page.locator('#task-iteration').selectOption('');
  assert.match(await page.locator('#period-warning').innerText(),/重複未確認/);
  await page.locator('[data-task="local:a"]').nth(1).waitFor({state:'attached'});
  await button('詳細を閉じる').click();
  await state('青木').press('Enter');
  await page.locator('#activity-state').waitFor();
  assert.equal(await page.locator('#activity-task').isDisabled(),true);
  await page.keyboard.press('Escape');
  await page.locator('#detail-dialog').waitFor({state:'hidden'});
  assert.equal(await state('青木').evaluate(el=>document.activeElement===el),true);
  for (const [owner,value] of [['井上','working'],['青木','working'],['森','free']]) {
    await state(owner).click();
    await page.locator('#activity-state').selectOption(value);
    if(value==='working') await page.locator('#activity-task').selectOption('a');
    await button('稼働を記録').click();
    await page.locator('#detail-dialog').waitFor({state:'hidden'});
    assert.equal(await state(owner).evaluate(el=>document.activeElement===el),true);
  }
  assert.equal(await state('井上').textContent(),'作業中');
  assert.equal(await state('青木').textContent(),'作業中');
  assert.equal(await state('森').textContent(),'空き');
  assert.equal(await page.locator('.wide-readout').textContent(),'作業 3 / 3件');
  await page.locator('[data-gantt-filter=owner]').selectOption({label:'井上'});
  assert.equal(await page.locator('button[data-task]').count(),2);
  await page.locator('[data-gantt-filter=owner]').selectOption('');
  await mode.click();
  await page.locator('.checkpoint-row').waitFor();
  assert.equal(await page.locator('button[data-task]').count(),3);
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
  const intake=name=>page.locator('button.staff-intake[data-owner="'+name+'"]');
  const answer=async(owner,value)=>{
    await intake(owner).click();
    assert.equal(await page.locator('#activity-task').count(),0);
    await page.locator('#intake-state').selectOption(value);
    await button('可否を記録').click();
    await page.locator('#detail-dialog').waitFor({state:'hidden'});
    assert.ok(await intake(owner).evaluate(el=>el===document.activeElement));
  };
  const current=await cli(id);
  assert.deepEqual(current.tasks[0].coOwners,['井上']);
  assert.equal(current.availability.filter(a=>a.state==='working').length,2);
  assert.equal(current.assignmentWarnings.length,1);
  const ops=[{op:'task.update',id:'c',coOwners:['青木']},
    {op:'activity.set',owner:'井上',taskId:'b',state:'waiting'}];
  await cli('other',current.revision,ops,/一致しません/);
  await mode.click();
  await state('青木').click();
  await page.locator('#activity-state').selectOption('unknown');
  assert.equal(await page.locator('#activity-task').isDisabled(),true);
  await cli(id,current.revision,ops,/編集中/);
  await page.keyboard.press('Escape');
  await page.locator('#detail-dialog').waitFor({state:'hidden'});
  const changed=await cli(id,current.revision,ops);
  assert.equal(changed.assignmentWarnings.length,2);
  await cli(id,current.revision,ops,/版が変わりました/);
  assert.equal((await read()).tasks[2].estimatePoints,0);
  assert.deepEqual((await cli(id)).goals,current.goals);
  await page.setViewportSize({width:390,height:820});
  const beforeIntake=await read();
  assert.equal(await intake('森').textContent(),'依頼要確認');
  await answer('井上','yes');
  await answer('青木','no');
  const fromUI=await cli(id);
  const intakeStates=plan=>Object.fromEntries(plan.availability.map(a=>[a.owner,a.intake.state]));
  assert.deepEqual(intakeStates(fromUI),{青木:'no',井上:'yes',森:'check'});
  const updates=[{op:'intake.set',owner:'青木',state:'yes'},{op:'intake.set',owner:'井上',state:'check'}];
  await cli('other',fromUI.revision,updates,/一致しません/);
  await cli(id,fromUI.revision,updates);
  await cli(id,fromUI.revision,updates,/版が変わりました/);
  await page.reload();
  if(await mode.getAttribute('aria-pressed')!=='true') await mode.click();
  assert.equal(await state('井上').textContent(),'確認待ち');
  assert.equal(await state('青木').textContent(),'不明');
  await state('井上').click();
  assert.equal(await page.locator('#activity-task').inputValue(),'b');
  await page.keyboard.press('Escape');
  assert.equal(await intake('青木').textContent(),'依頼可');
  assert.equal(await intake('井上').textContent(),'依頼要確認');
  assert.equal(await state('井上').textContent(),'確認待ち');
  const {intake:answers,...rest}=await read();
  assert.equal(answers.length,2);
  assert.deepEqual(rest,beforeIntake);
  const file=join(dir,'plan.html');
  const [download]=await Promise.all([page.waitForEvent('download'),button('HTMLを保存').click()]);
  await download.saveAs(file);
  const offline=await browser.newPage({viewport:{width:390,height:844}});
  offline.on('pageerror',e=>errors.push(e.message));
  offline.setDefaultTimeout(4500);
  await offline.context().setOffline(true);
  await offline.goto(pathToFileURL(file).href);
  await offline.getByRole('button',{name:'担当者別',exact:true}).click();
  assert.equal(await offline.locator('.staff-state',{hasText:'確認待ち'}).count(),1);
  assert.equal(await offline.locator('button.staff-state').count(),0);
  assert.equal(await offline.locator('.staff-intake[data-state=yes]').count(),1);
  assert.equal(await offline.locator('button.staff-intake').count(),0);
  assert.equal(await offline.locator('[data-task="local:a"]').count(),2);
  await offline.locator('button[data-task="local:a"]').first().click();
  await offline.locator('[data-gantt=details-body]',{hasText:'共同担当'}).waitFor();
  assert.equal(await offline.locator('.manual-team').count(),0);
  await page.locator('button[data-task="local:a"]').first().click();
  await button('担当を編集').click();
  await button('作業を開始').click();
  await page.locator('button.staff-state[data-owner="青木"]',{hasText:'推定'}).waitFor({state:'attached'});
  await page.keyboard.press('Escape');
  assert.equal(await state('井上').textContent(),'作業中（推定）');
  await state('青木').click();
  await button('稼働を記録').click();
  await page.locator('#detail-dialog').waitFor({state:'hidden'});
  assert.equal(await state('青木').textContent(),'作業中');
  assert.equal(await state('井上').textContent(),'作業中（推定）');
  // 古いタブで共同担当や稼働を編集中に別のタブが保存しても上書きしない。
  for (const team of [true,false]) {
    const stale=await context.newPage();
    stale.setDefaultTimeout(6000);
    stale.on('pageerror',e=>errors.push(e.message));
    await stale.goto(base);
    const switcher=stale.getByRole('button',{name:'担当者別',exact:true});
    if(await switcher.getAttribute('aria-pressed')!=='true') await switcher.click();
    if(team) {
      await stale.locator('button[data-task="local:a"]').first().click();
      await stale.getByRole('button',{name:'担当を編集',exact:true}).click();
      await stale.locator('#task-co-owners').fill('森');
    } else {
      await stale.locator('button.staff-state[data-owner="青木"]').click();
      await stale.locator('#activity-state').selectOption('unknown');
    }
    await state('青木').click();
    await page.locator('#activity-state').selectOption(team?'unknown':'working');
    if(!team) await page.locator('#activity-task').selectOption('a');
    await button('稼働を記録').click();
    await page.locator('#detail-dialog').waitFor({state:'hidden'});
    await stale.locator('#panel-error',{hasText:'別のタブ'}).waitFor();
    const after=await read();
    assert.equal(await stale.locator(team?'#task-co-owners':'#activity-state').isDisabled(),true);
    if (!team) await stale.locator('form[data-form=activity]').evaluate(f=>f.requestSubmit());
    assert.deepEqual(await read(),after);
    await stale.close();
  }
  assert.deepEqual(errors,[]);
  console.log('担当別の表示、共同担当、重複、画面とCLIの稼働・新規依頼の更新、集計、競合、再読込とオフラインに合格');
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  await rm(dir,{recursive:true,force:true});
}
