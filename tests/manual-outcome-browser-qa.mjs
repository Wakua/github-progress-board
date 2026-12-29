import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createProgressServer} from '../server.mjs';
import {addGoal,addTask,registerProject,emptyWorkspace,STORAGE_KEY} from '../dist/workspace.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dir=await mkdtemp(join(tmpdir(),'manual-outcome-'));
const server=createProgressServer({repositories:[],githubRepository:null,statusGantt:null,testBugRepository:null,
  dataDir:join(dir,'bug'),testDataDir:join(dir,'test')});
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
try {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const page=await browser.newPage({viewport:{width:800,height:800}});
  const errors=[];
  await page.route('**/*',r=>{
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
  const {data,id}=registerProject(input,{name:'展示会'},()=> 'demo');
  addGoal(data,id,{title:'開場準備'},()=> 'g');
  for (const [key,title,owner,estimatePoints] of [
    ['a','会場の準備','担当A',10],['b','通路の確保','担当A',3],
    ['c','誘導図の出力','自動処理',1],['d','受付開始','担当B',1]
  ]) {
    const row=addTask(data,id,{title,goalId:'g',status:'todo'},()=>key);
    Object.assign(row,{owner,estimatePoints});
  }
  await page.goto(base);
  await page.evaluate(([k,w])=>{
    localStorage.setItem(k,JSON.stringify(w));
    localStorage.setItem('progress-tool.view.v1','{"tab":"iterations"}');
  },[STORAGE_KEY,input]);
  const read=()=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)).projects[0].data,STORAGE_KEY);
  const button=name=>page.getByRole('button',{name,exact:true});
  const close=()=>button('詳細を閉じる').click();
  const manage=async()=>{
    await page.locator('summary[aria-label="プロジェクトの操作"]').click();
    await button('登録・取込').click();
  };
  const photo=async name=>{
    if (process.env.QA_SCREEN_DIR) await page.screenshot({
      path:join(process.env.QA_SCREEN_DIR,name+'.jpg'),quality:64,animations:'disabled'
    });
  };
  await page.reload();
  await page.locator('#tab-iterations').click();
  await manage();
  await photo('after-01-management');
  await button('成果を登録').click();
  await page.locator('#outcome-title').fill('会場設営');
  await button('登録して保存').click();
  await button('作業を登録').click();
  await close();
  const parent=(await read()).parentIssues[0].id;
  for (const [key,role] of [['a','budget'],['b','detail'],['c','']]) {
    await page.locator('#iterations-board [data-action=task][data-id='+key+']').first().click();
    await page.locator('#task-parent').selectOption(parent);
    await page.locator('#task-estimate-role').selectOption(role);
    await button('所属を更新').click();
    await page.waitForFunction(([k,id,p])=>JSON.parse(localStorage.getItem(k)).projects[0].data.tasks
      .some(t=>t.id===id && t.parentId===p),[STORAGE_KEY,key,parent]);
    if (key==='b') {
      await page.locator('#detail-dialog').evaluate(el=>{el.scrollTop=0;});
      await photo('after-03-task');
    }
    await close();
  }
  await page.reload();
  await page.locator('#tab-iterations').click();
  await page.locator('#goal-list [data-action=overview]').first().click();
  assert.match(await page.locator('#drawer-body').innerText(),/未分解 7pt/);
  await photo('after-06-tree');
  await close();
  await page.locator('#tab-gantt').click();
  const fold=page.locator('[data-parent="local:'+parent+'"]');
  const entry=key=>page.locator('[data-task="local:'+key+'"]').first();
  await fold.waitFor();
  await photo('after-04-gantt');
  await fold.click();
  await entry('c').waitFor({state:'hidden'});
  await entry('d').waitFor();
  await photo('after-07-fold');
  await fold.focus();
  await page.keyboard.press('Enter');
  await entry('c').waitFor();
  assert.equal(await fold.evaluate(el=>document.activeElement===el),true);
  console.log('画面登録・移動、再読込後の内訳、成果の開閉と目標直下の作業を確認');

  await manage();
  // 明るいガントから開いても、暗い作業パネル内では通常の文字色を保つ。
  await button('作業を登録').click();
  const contrast = await page.locator('#registration-estimate').evaluate(input => {
    const luminance = rgb => {
      const [r,g,b] = rgb.match(/\d+/g).map(n => Number(n)/255)
        .map(c => c <= 0.04045 ? c/12.92 : ((c+0.055)/1.055)**2.4);
      return 0.2126*r + 0.7152*g + 0.0722*b;
    };
    const style = getComputedStyle(input);
    const fg = luminance(style.color), bg = luminance(style.backgroundColor);
    return (Math.max(fg,bg)+0.05)/(Math.min(fg,bg)+0.05);
  });
  assert.ok(contrast >= 4.5, '見積の文字と背景のコントラスト比 ' + contrast);
  await close();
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
  assert.equal(current.outcomes[0].id,parent);
  const create=[{op:'outcome.add',title:'案内',goalId:'g'}];
  await cli('other',current.revision,create,/一致しません/);
  const added=await cli(id,current.revision,create);
  const move=[{op:'task.update',id:'c',parentId:added.ids[0]}];
  await cli(id,current.revision,move,/版が変わりました/);
  assert.equal((await read()).tasks[2].parentId,parent);
  await cli(id,added.revision,move);
  assert.equal((await cli(id)).tasks[2].parentId,added.ids[0]);
  await page.locator('summary[aria-label="プロジェクトの操作"]').click();
  await button('切断').click();
  await page.reload();
  await page.locator('#tab-gantt').click();
  await page.locator('[data-parent="local:'+added.ids[0]+'"]').click();
  await entry('c').waitFor({state:'hidden'});
  await entry('b').waitFor();
  console.log('CLIからの成果登録・移動と競合拒否、再読込後の全作業ガントの対応を確認');
  await page.setViewportSize({width:390,height:844});
  await page.locator('#tab-iterations').click();
  await page.locator('#iterations-board [data-action=task][data-id=c]').first().click();
  await photo('after-08-narrow');
  await page.locator('#task-estimate-role').selectOption('detail');
  await button('所属を更新').click();
  await page.locator('#panel-error').waitFor();
  assert.equal((await read()).tasks[2].estimateRole,undefined);
  assert.equal(await page.locator('#task-parent').evaluate(el=>el.getBoundingClientRect().right<=innerWidth),true);
  await page.locator('#task-parent').selectOption('g');
  const beforeSave = await page.locator('#task-parent').elementHandle();
  await button('Estimateを更新').click();
  await page.waitForFunction(previous=>!previous.isConnected && !document.querySelector('main').hasAttribute('aria-busy'), beforeSave);
  assert.equal(await page.locator('#task-parent').inputValue(),'g');
  assert.equal(await page.locator('#task-estimate-role').isDisabled(),true);
  assert.equal(await page.locator('#task-estimate-role').inputValue(),'');
  assert.equal((await read()).tasks[2].parentId,added.ids[0]);
  await button('所属を更新').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(k=>JSON.parse(localStorage.getItem(k)).projects[0].data.tasks[2].parentId==='g',STORAGE_KEY);
  await page.keyboard.press('Escape');
  await page.locator('#detail-dialog').waitFor({state:'hidden'});
  await page.waitForFunction(()=>document.activeElement.matches('#iterations-board [data-action=task][data-id=c]'));
  await page.reload();
  await page.locator('#tab-gantt').click();
  await entry('c').waitFor();
  assert.equal(await page.locator('[data-parent="local:'+added.ids[0]+'"]').count(),0);
  assert.deepEqual(errors,[]);
  console.log('幅390で目標直下に戻して再読込。外部通信・画面例外なし');
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  await rm(dir,{recursive:true,force:true});
}
