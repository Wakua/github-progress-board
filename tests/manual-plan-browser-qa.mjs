import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createProgressServer } from '../server.mjs';
import { attachSnapshot } from '../dist/github-snapshot.mjs';
import { ganttSnapshot, repositoryUrl } from './gantt-fixture.mjs';
import { STORAGE_KEY, emptyWorkspace, addTask, addGoal, registerProject } from '../dist/workspace.mjs';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dir = await mkdtemp(join(tmpdir(),'manual-plan-'));
const server = createProgressServer({repositories:[],statusGantt:null,githubRepository:null,testBugRepository:null,
  dataDir:join(dir,'bugs'),testDataDir:join(dir,'tests')});
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
try {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base = 'http://127.0.0.1:'+server.address().port;
  const context = await browser.newContext({viewport:{width:1100,height:850}});
  const errors = [];
  await context.route('**/*',r=>{
    if(new URL(r.request().url()).origin===base) return r.continue();
    errors.push('外部通信'); return r.abort();
  });
  const page = await context.newPage();
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{
    value:{writeText:async value=>{window.qaKey=value;}}
  }));
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(6500);
  const button = name=>page.getByRole('button',{name,exact:true});
  const photo = name=>process.env.QA_SCREEN_DIR && page.screenshot({path:join(process.env.QA_SCREEN_DIR,name+'.png'),animations:'disabled'});
  const manage = async () => {
    await page.locator('.entry-tools summary').click();
    await page.locator('[data-action=manage]').first().click();
  };
  const input = emptyWorkspace();
  for (const id of ['other','target']) {
    const {data}=registerProject(input,{name:'架空計画 '+id},()=>id);
    addGoal(data,id,{title:'会場を準備する'},()=> 'g');
    for(let i=1;i<=(id==='target'?13:1);i++) addTask(data,id,{title:'2027-01-04 受付の準備 '+i,goalId:'g',status:'todo'},()=> 't'+i);
  }
  await page.goto(base);
  await page.evaluate(([k,w])=>{
    localStorage.setItem(k,JSON.stringify(w));
    localStorage.setItem('progress-tool.view.v1','{"tab":"iterations"}');
  },[STORAGE_KEY,input]);
  const read=()=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)),STORAGE_KEY);
  const task=i=>page.locator('#iterations-board [data-action=task][data-id=t'+i+']');
  const deadline=page.locator('#drawer-body .task-deadline').first();
  await page.reload();
  await task(1).click();
  assert.match(await deadline.innerText(),/期限未設定/);
  await button('期間を作成して割り当てる').click();
  await page.locator('#period-name').fill('準備期間');
  await page.locator('#period-start').fill('2026-12-28');
  await page.locator('#period-end').fill('2027-01-04');
  await photo('01-create');
  await button('作成して割り当てる').click();
  await deadline.filter({hasText:'1/4まで'}).waitFor();
  await photo('02-assigned');
  await button('詳細を閉じる').click();
  await task(2).click();
  const period=(await read()).projects[1].data.iterations[0];
  assert.equal(period.durationDays,8);
  await page.locator('#task-iteration').selectOption(period.id);
  await button('割当を更新').click();
  await deadline.filter({hasText:'1/4まで'}).waitFor();
  await button('詳細を閉じる').click();
  await button('期間を編集').click();
  assert.match(await page.locator('#drawer-body').innerText(),/2件/);
  await page.locator('#period-end').fill('2026-12-27');
  await button('期間を保存').click();
  await page.locator('#panel-error').waitFor();
  assert.deepEqual((await read()).projects[1].data.iterations[0],period);
  await page.locator('#period-end').fill('2027-01-05');
  await page.locator('#period-name').fill('準備期間・変更後');
  assert.equal(await page.locator('#panel-error').count(),0);
  await page.setViewportSize({width:360,height:750});
  await photo('03-edit');
  await button('期間を保存').click();
  await page.locator('#detail-dialog').waitFor({state:'hidden'});
  await page.reload();
  const assigned=page.locator('details[data-period-id="'+period.id+'"]').first();
  if(!await task(2).isVisible()) await assigned.locator('summary').first().click();
  await task(2).click();
  assert.match(await deadline.innerText(),/1\/5まで/);
  await photo('04-updated');
  await button('詳細を閉じる').click();
  await page.setViewportSize({width:1100,height:850});
  await button('期間を作成').click();
  await page.locator('#period-name').fill('単日');
  await page.locator('#period-start').fill('2027-01-06');
  await page.locator('#period-end').fill('2027-01-06');
  await button('期間を保存').click();
  await page.locator('#detail-dialog').waitFor({state:'hidden'});
  const data=(await read()).projects[1].data;
  assert.deepEqual(data.iterations.map(i=>i.durationDays),[9,1]);
  assert.equal(data.tasks.filter(t=>!t.iterationId).length,11);
  assert.equal(data.tasks.filter(t=>t.iterationId===period.id).length,2);
  assert.deepEqual((await read()).projects[0],input.projects[0]);
  await photo('05-iterations');
  await manage();
  await button('CLI接続を許可').click();
  assert.equal(await page.locator('.entry-tools').evaluate(el=>el.open),false);
  assert.equal(await button('接続キーをコピー').evaluate(el=>el===document.activeElement),true);
  for (const control of [button('接続キーをコピー'),button('切断')]) {
    assert.ok(await control.evaluate(el=>{
      const r=el.getBoundingClientRect();
      return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight;
    }));
  }
  await button('接続キーをコピー').click();
  const key=await page.evaluate(()=>window.qaKey);
  assert.ok(/^[a-f0-9]{64}$/.test(key));
  const cli=async(project='target',revision,ops,expectedError)=>{
    const command=revision?['apply','--revision',revision]:['list'];
    const child=spawn(process.execPath,['scripts/manual-plan.mjs',...command,'--project',project,'--url',base],
      {env:{...process.env,MANUAL_PLAN_TOKEN:key},windowsHide:true});
    let stdout='',stderr='';
    child.stdout.setEncoding('utf8').on('data',s=>{stdout+=s;});
    child.stderr.setEncoding('utf8').on('data',s=>{stderr+=s;});
    child.stdin.end(ops?JSON.stringify(ops):'');
    const [code]=await once(child,'close');
    if(expectedError){
      assert.equal(code,1);
      assert.match(stderr,expectedError);
      return;
    }
    assert.equal(code,0,stderr);
    return JSON.parse(stdout);
  };
  const first=await cli();
  assert.equal(first.tasks.length,13);
  assert.equal(first.tasks[0].deadline,'2027-01-05');
  assert.equal(first.tasks[2].deadline,null);
  assert.equal(first.periods.length,2);
  await cli('other',null,null,/一致しません/);
  await cli('other',first.revision,[{op:'task.update',id:'t1',title:'保護'}],/一致しません/);
  const initial=await read();
  await cli('target',first.revision,[{op:'goal.add',title:'追加しない'},{op:'task.update',id:'t1',iterationId:'missing'}],/2件目.*iterationId.*イテレーション/);
  assert.deepEqual(await read(),initial);
  await task(1).click();
  await cli('target',first.revision,[{op:'goal.add',title:'追加しない'}],/編集中/);
  await page.locator('#task-iteration').selectOption(data.iterations[1].id);
  await button('割当を更新').click();
  await deadline.filter({hasText:'1/6まで'}).waitFor();
  await button('詳細を閉じる').click();
  await cli('target',first.revision,[{op:'task.update',id:'t1',iterationId:null}],/版が変わりました/);
  const updated=await cli();
  assert.equal(updated.tasks[0].deadline,'2027-01-06');
  const created=await cli('target',updated.revision,[
    {op:'goal.add',title:'展示会'},
    {op:'period.add',title:'設営',startDate:'2027-01-08',endDate:'2027-01-10'}
  ]);
  const [goalId,iterationId]=created.ids;
  const added=await cli('target',created.revision,[
    {op:'task.add',goalId,iterationId,title:'会場の準備',status:'todo',owner:'担当A',estimatePoints:0,criteria:['確認済み']}
  ]);
  const [id]=added.ids;
  assert.equal((await cli()).tasks.find(t=>t.id===id).estimatePoints,0);
  await cli('target',added.revision,[
    {op:'period.update',id:iterationId,endDate:'2027-01-11'},
    {op:'goal.update',id:goalId,title:'会場の設営'},
    {op:'task.update',id,owner:'担当B',title:'機材の設置'},
    {op:'task.update',id:'t13',estimatePoints:0,deps:[id]},
    {op:'progress.set',id,status:'active',criterion:0,checked:true},
    {op:'progress.set',id,status:'review',evidence:'架空の確認記録'}
  ]);
  const result=await cli();
  const entry=result.tasks.find(t=>t.id===id);
  assert.equal(entry.status,'review');
  assert.equal(entry.deadline,'2027-01-11');
  assert.equal(entry.owner,'担当B');
  assert.equal(result.tasks.find(t=>t.id==='t13').estimatePoints,0);
  assert.deepEqual(result.tasks.find(t=>t.id==='t13').deps,[id]);
  assert.equal(entry.progress.achieved,1);
  assert.equal(result.goals.find(g=>g.id===goalId).title,'会場の設営');
  await page.evaluate(()=>window.scrollTo(0,0));
  await photo('06-cli');
  await button('切断').press('Enter');
  await page.locator('.entry-tools summary:focus').waitFor();
  await cli('target',null,null,/接続待ち/);
  await page.reload();
  const row=page.locator('#iterations-board [data-action=task][data-id="'+id+'"]');
  const group=page.locator('details[data-period-id="'+iterationId+'"]').first();
  if(!await row.first().isVisible()) await group.locator('summary').first().click();
  assert.match(await group.locator('.period-progress').first().innerText(),/完了 0\/1件/);
  await row.first().click();
  assert.match(await deadline.innerText(),/1\/11まで/);
  assert.equal(await page.locator('#task-estimate').inputValue(),'0');
  await page.locator('#task-estimate').fill('');
  await button('Estimateを更新').click();
  await page.locator('.estimate-section .estimate-caption').filter({hasText:'未入力'}).waitFor();
  await photo('07-cli-reload');
  await page.keyboard.press('Escape');
  await row.first().and(page.locator(':focus')).waitFor();
  await page.keyboard.press('Enter');
  await page.locator('#task-estimate').waitFor();
  await button('詳細を閉じる').click();

  // CLIで作った作業を空欄に戻し、新規作業を0ptで登録して、両方をガントから確認する。
  await manage();
  await button('作業を登録').click();
  await page.locator('#registration-title').fill('案内図の自動点検');
  await page.locator('#registration-goal').selectOption(goalId);
  await page.locator('#registration-estimate').fill('0');
  await button('登録して保存').click();
  await page.locator('[data-action=add-goal]').waitFor();
  await button('詳細を閉じる').click();
  await page.reload();
  await page.locator('#tab-gantt').click();
  const detail = page.locator('[data-gantt=details-body]').first();
  for(const [title,estimate] of [['機材の設置','未入力'],['案内図の自動点検','0pt']]) {
    await page.locator('.gantt-wide button[data-task]').filter({hasText:title}).first().click();
    await detail.waitFor();
    assert.equal(await detail.locator('dt').filter({hasText:'見積'}).locator('+ dd').innerText(),estimate);
    await page.keyboard.press('Escape');
    await page.locator('[data-gantt=details]').waitFor({state:'hidden'});
  }
  await page.locator('#tab-iterations').click();
  await manage();
  await button('CLI接続を許可').click();
  await button('接続キーをコピー').click();
  assert.ok(await page.evaluate(old=>window.qaKey!==old,key));
  await page.locator('#project-switch').selectOption('other');
  await page.locator('.manual-connection').waitFor({state:'detached'});
  assert.deepEqual((await read()).projects[0],input.projects[0]);
  console.log('CLIの一覧・作成・更新・再読込、版の競合、入力中の拒否、一括取消、別計画の拒否、切断に合格');
  const mixed=emptyWorkspace();
  const project=registerProject(mixed,{name:'期間から計画する',repositoryUrl},()=> 'mixed');
  attachSnapshot(project,ganttSnapshot());
  await page.evaluate(([key,value])=>localStorage.setItem(key,JSON.stringify(value)),[STORAGE_KEY,mixed]);
  await page.reload();
  await page.locator('#tab-iterations').click();
  assert.equal(await page.locator('#manual-periods').isVisible(),false);
  await manage();
  await page.locator('#drawer-body [data-action=period]').click();
  await page.locator('#period-name').fill('準備');
  await page.locator('#period-start').fill('2027-02-01');
  await page.locator('#period-end').fill('2027-02-02');
  await button('期間を保存').click();
  await page.locator('#detail-dialog').waitFor({state:'hidden'});
  assert.equal(await page.locator('#manual-periods').isVisible(),true);
  const edit=page.locator('#iterations-board [data-action=period]');
  await edit.focus();
  await page.keyboard.press('Enter');
  await page.locator('#period-name').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#detail-dialog').waitFor({state:'hidden'});
  assert.equal(await edit.evaluate(el=>el===document.activeElement),true);
  await page.keyboard.press('Enter');
  await page.locator('#period-end').fill('2027-02-03');
  await button('期間を保存').click();
  await page.locator('#detail-dialog').waitFor({state:'hidden'});
  await page.reload();
  await page.locator('#manual-periods').waitFor();
  const after=(await read()).projects[0];
  assert.equal(after.data.goals.length,0);
  assert.equal(after.data.iterations[0].durationDays,3);
  assert.deepEqual(after.githubSnapshot,project.githubSnapshot);
  console.log('架空のGitHub計画がある目標0件の期間作成・キーボード復帰・編集・再読込に合格');
  assert.deepEqual(errors,[]);
  console.log('期限設定、同日、期間の変更、再読込、未割当と別プロジェクトの保持に合格');
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  await rm(dir,{recursive:true,force:true});
}
