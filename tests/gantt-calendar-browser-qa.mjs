import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { densityWorkspace } from './gantt-density-fixture.mjs';

async function save(page, file) {
  const download = page.waitForEvent('download');
  await page.getByRole('button',{ name:'HTMLを保存' }).click();
  await (await download).saveAs(file);
}

async function checkFlag(page) {
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  const flag = await page.locator('.mark.release').boundingBox();
  const left = await page.locator('.name-header').boundingBox();
  assert.ok(flag && flag.x >= left.x+left.width && flag.x+flag.width <= 390, JSON.stringify({flag,left}));
}

export async function verifyCalendar(browser, base, folder, errors) {
  const viewport = { width:390, height:844 };
  const workspace = densityWorkspace(false);
  const project = workspace.projects[0];
  project.githubSnapshot.planning.milestones[0].description = '公開予定: 2027-03-10\n公開見込み（算出結果）: 2027-03-12\n対象外のメモ';
  const page = await browser.newPage({viewport});
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**', route=>route.fulfill({status:503}));
  await page.clock.setFixedTime(new Date('2027-03-10T01:00:00Z'));
  const {STORAGE_KEY} = await import('../dist/workspace.mjs');
  await page.addInitScript(([key,data])=>{
    localStorage.setItem(key,JSON.stringify(data));
    localStorage.setItem('progress-tool.view.v1',JSON.stringify({tab:'release'}));
  },[STORAGE_KEY,workspace]);
  await page.goto(base);
  await page.getByRole('button',{name:/新川市.*の全作業/}).click();
  assert.deepEqual(await page.locator('.publication b').allTextContents(),['不明','不明']);
  async function open(planned, calculated, other = false) {
    await page.evaluate(async ({project, planned, calculated, other}) => {
      const {createReleaseGantt} = await import('/release-gantt.mjs');
      const current = document.getElementById('release-panel');
      const root = current.cloneNode(false);
      current.replaceWith(root);
      root.hidden = false;
      const snapshot = project.githubSnapshot;
      const url = snapshot.planning.milestones[0].url;
      const display = new Map([[other ? url+'9' : url, {planned, calculated}]]);
      createReleaseGantt(root,display).update(snapshot,project.id,true);
    },{project,planned,calculated,other});
    await page.getByRole('button',{name:/新川市.*の全作業/}).click();
  }
  try {
    await open('2027-03-10','2027-03-12',true);
    assert.deepEqual(await page.locator('.publication b').allTextContents(),['不明','不明']);
    await open('2027-02-29',null);
    assert.deepEqual(await page.locator('.publication b').allTextContents(),['不明','未設定']);
    await open('2027-03-10',null);
    await checkFlag(page);
    await open('2027-03-25','2027-03-27');
    const file = join(folder,'calendar.html');
    await checkFlag(page);
    await save(page,file);
    const source = await readFile(file,'utf8');
    assert.ok(!source.includes('対象外のメモ'));
    for (let round = 0; round < 2; round++) {
      const saved = await browser.newPage({viewport,offline:true});
      saved.on('pageerror',e=>errors.push(e.message));
      saved.on('request', req=>{if (/^https?:/.test(req.url())) errors.push(req.url());});
      await saved.goto(pathToFileURL(file).href);
      await checkFlag(saved);
      assert.deepEqual(await saved.locator('.publication b').allTextContents(),['3/25','3/27']);
      assert.equal(await saved.locator('.diff').innerText(),'2日超過');
      await saved.locator('.wide-theme').click();
      await saved.locator('.wide-owner').first().click();
      assert.match(await saved.locator('dialog[open]').innerText(),/担当の重複/);
      await saved.locator('dialog[open] [data-follow]').last().click();
      assert.match(await saved.locator('dialog[open]').innerText(),/作業進捗率/);
      await saved.keyboard.press('Escape');
      await saved.locator('[data-f=route]').click();
      assert.deepEqual(await saved.locator('[data-task]:visible').evaluateAll(rows=>rows.map(row=>row.dataset.task.split('/').at(-1))),['524']);
      await saved.locator('[data-task]').click();
      assert.ok(await saved.locator('dialog[open] [data-follow]').count());
      await saved.keyboard.press('Escape');
      if (!round) {
        await save(saved,file);
        assert.equal(await readFile(file,'utf8'),source);
      }
      await saved.close();
    }
    console.log('公開日付の出典・同日旗・CP・担当・保存とオフライン再保存を確認');
  } finally { await page.close(); }
}
