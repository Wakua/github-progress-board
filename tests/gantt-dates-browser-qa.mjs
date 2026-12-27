import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { STORAGE_KEY } from '../dist/workspace.mjs';
import { densityWorkspace } from './gantt-density-fixture.mjs';

export async function verifyLocalDates(browser,base,folder,errors) {
  const page = await browser.newPage({viewport:{width:1366,height:768}});
  page.setDefaultTimeout(5000);
  page.on('pageerror',error=>errors.push(error.message));
  const workspace = densityWorkspace(false);
  const project = workspace.projects[0];
  project.githubSnapshot.planning.milestones[0].dueOn = '2027-03-24T00:00:00Z';
  const timeline = p=>p.getByRole('button',{name:/新川市.*の全作業/});
  const task = (p,n)=>p.locator('[data-task$="/'+n+'"]');
  const shot = async (p,file)=>{
    if (process.env.QA_ARTIFACT_DIR) await p.screenshot({path:join(process.env.QA_ARTIFACT_DIR,file+'.jpg'),quality:84});
  };
  const save = async (p,path)=>{
    const download = p.waitForEvent('download');
    await p.getByRole('button',{name:'HTMLを保存'}).click();
    await (await download).saveAs(path);
  };
  const edit = async (n,date,state,reason)=>{
    if (n) {
      await task(page,n).click();
      await page.locator('[data-edit-due]').click();
    } else await page.locator('.date-action').click();
    const dialog = page.locator('.date-editor[open]');
    await dialog.locator('input').fill(date);
    await dialog.locator('[name=certainty]').selectOption({label:state});
    await dialog.locator('textarea').fill(reason);
    if (!n) await dialog.locator('[name=ship]').selectOption({index:24});
    if (n===502) await shot(page,'r14-input');
    await dialog.locator('[type=submit]').click();
    await dialog.waitFor({state:'hidden'});
    if (n) await page.keyboard.press('Escape');
  };
  const storage = ()=>page.evaluate(key=>localStorage.getItem(key),STORAGE_KEY);
  const counts = p=>p.locator('.publication b').allTextContents();
  const inspect = async (p,offline)=>{
    assert.equal(await p.locator('.bar.late-date').count(),1);
    assert.match(await p.locator('.bar.late-date').evaluate(el=>getComputedStyle(el,'::after').backgroundImage),/gradient/);
    assert.equal(await p.locator('.bar.tentative').evaluate(el=>getComputedStyle(el).borderTopStyle),'dashed');
    await p.locator('[data-gantt=release-details]').click();
    const details = await p.locator('.date-summary').innerText();
    assert.match(details,/貸出サービス公開/);
    assert.match(details,/広報会議/);
    assert.match(details,/個別の期日超過\s+1件/);
    assert.match(await p.locator('dialog[open]').innerText(),/3\/24|03-24/);
    await p.keyboard.press('Escape');
    await task(p,502).click();
    const panel = p.locator('dialog[open] .date-panel');
    assert.match(await panel.innerText(),/窓口 <script>確認<\/script>/);
    assert.equal(await panel.locator('script').count(),0);
    assert.equal(await panel.locator('[data-edit-due]').count(),offline?0:1);
    await p.keyboard.press('Escape');
  };
  try {
    await page.route('**/api/**',route=>route.fulfill({status:503}));
    await page.clock.setFixedTime(new Date('2027-03-10T01:00:00Z'));
    await page.addInitScript(([key,doc])=>{
      if (!localStorage.getItem(key)) localStorage.setItem(key,JSON.stringify(doc));
      localStorage.setItem('progress-tool.view.v1',JSON.stringify({tab:'release'}));
    },[STORAGE_KEY,workspace]);
    await page.goto(base);
    await timeline(page).click();
    const unchanged = await storage();
    await edit(null,'2027-03-25','確定','広報会議');
    await edit(502,'2027-03-10','確定','窓口 <script>確認</script>');
    await edit(503,'2027-03-10','仮置き','相談前');
    await edit(524,'2027-03-09','確定','公開作業');
    await page.reload();
    await timeline(page).click();
    assert.deepEqual(await counts(page),['3/25','不明']);
    await shot(page,'r14-board');
    await inspect(page,false);
    assert.equal(await storage(),unchanged);
    const file = join(folder,'dates.html');
    await save(page,file);
    const source = await readFile(file,'utf8');
    assert.ok(!source.includes('progress-tool.release-dates.v1'));
    for (const round of [1,2]) {
      const offline = await browser.newPage({viewport:{width:390,height:844},offline:true});
      offline.setDefaultTimeout(5000);
      offline.on('pageerror',e=>errors.push(e.message));
      offline.on('request',req=>{if (/^https?:/.test(req.url())) errors.push(req.url());});
      try {
        await offline.goto(pathToFileURL(file).href);
        assert.deepEqual(await counts(offline),['3/25','不明']);
        await offline.locator('.wide-theme').click();
        await shot(offline,'r14-offline');
        await inspect(offline,true);
        if (round===1) {
          await save(offline,file);
          assert.equal(await readFile(file,'utf8'),source);
        }
      } finally { await offline.close(); }
    }
    // Supply an allocator result only at the rendering boundary.
    await page.evaluate(async project=>{
      const {createReleaseGantt} = await import('/release-gantt.mjs');
      const current = document.getElementById('release-panel');
      const root = current.cloneNode(false);
      current.replaceWith(root);
      root.hidden = false;
      const snapshot = project.githubSnapshot;
      const adapter = data=>{
        if (!data.releaseKey?.endsWith('/524') || data.tasks.length!==24) throw Error('日付の受け渡し');
        return {before:{calculated:'2027-03-27',tasks:[]}};
      };
      createReleaseGantt(root,new Map([[snapshot.planning.milestones[0].url,adapter]])).update(snapshot,project.id,true);
    },project);
    await timeline(page).click();
    assert.deepEqual(await counts(page),['3/25','3/27']);
    assert.equal(await page.locator('.diff').innerText(),'2日超過');
    assert.equal(await storage(),unchanged);
    console.log('公開予定・期日・根拠・公開作業の除外・再読込・保存と再保存・見込みの受渡しを確認');
  } finally { await page.close(); }
}
