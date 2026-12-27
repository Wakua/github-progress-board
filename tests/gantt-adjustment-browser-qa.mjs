import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { STORAGE_KEY } from '../dist/workspace.mjs';
import { densityWorkspace } from './gantt-density-fixture.mjs';

async function compareGoals(page) {
  const dialog=page.locator('.deck-dialog[open]');
  await page.locator('.sim-compare').click();
  for(const goal of ['due','load','launch']) {
    const tab=dialog.locator('[data-goal='+goal+']');
    await tab.click();
    assert.equal(await tab.getAttribute('aria-pressed'),'true');
    if(goal==='load')assert.equal(await dialog.locator('[data-cut]').count(),0);
    if(goal==='due')assert.match(await dialog.innerText(),/超過/);
    if(goal==='launch'){
      const more=dialog.locator('[data-more]').first();
      await more.click();
      assert.equal(await more.getAttribute('aria-expanded'),'true');
      await more.click();
      assert.equal(await dialog.locator('[data-extra]:visible').count(),0);
    }
  }
  await dialog.locator('.deck-back').click();
  assert.match(await dialog.innerText(),/固定順の作業と前提/);
  await dialog.locator('[data-next=back]').click();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.sim-undo').isDisabled(),true);
}

export async function verifyAdjustment(browser,base,folder,errors) {
  const workspace=densityWorkspace(false);
  const project=workspace.projects[0];
  const snapshot=project.githubSnapshot;
  const task=(p,n)=>p.locator('[data-task$="/'+n+'"]');
  const open=p=>p.getByRole('button',{name:/新川市.*の全作業/}).click();
  const page=await browser.newPage({viewport:{width:1366,height:768}});
  const loc=q=>page.locator(q);
  const pub=p=>p.locator('.publication b').allTextContents();
  const state=p=>p.evaluate(k=>[localStorage.getItem(k),...Object.keys(localStorage)
    .filter(s=>s.startsWith('progress-tool.release-dates')||s.startsWith('progress-tool.adjustment')).sort().map(s=>localStorage[s])],STORAGE_KEY);
  async function save(p,name) {
    const download=p.waitForEvent('download',{timeout:6000});
    await p.getByRole('button',{name:'HTMLを保存'}).click();
    await (await download).saveAs(join(folder,name));
  }
  async function offline(name) {
    const p=await browser.newPage({offline:true,viewport:{width:390,height:844}});
    p.setDefaultTimeout(5500);
    p.on('pageerror',error=>errors.push(error.message));
    p.on('request',r=>{if(/^https?:/.test(r.url())) errors.push(r.url());});
    await p.goto(pathToFileURL(join(folder,name)).href);
    return p;
  }
  page.setDefaultTimeout(5500);
  page.on('pageerror',e=>errors.push(e.message));
  try {
    await page.clock.setFixedTime(new Date('2027-03-10T01:00:00Z'));
    await page.route('**/api/**',r=>r.fulfill({status:503}));
    await page.addInitScript(([k,ws])=>{
      if (!localStorage.getItem(k)) localStorage.setItem(k,JSON.stringify(ws));
      localStorage.setItem('progress-tool.view.v1',JSON.stringify({tab:'release'}));
    },[STORAGE_KEY,workspace]);
    await page.goto(base);
    await open(page);
    const before=await state(page);
    const dateForm=loc('.date-editor[open]');
    await task(page,502).click();
    await loc('[data-edit-due]').click();
    await dateForm.locator('[name=date]').fill('2027-03-09');
    await dateForm.locator('[name=certainty]').selectOption('確定');
    await dateForm.locator('[type=submit]').click();
    await dateForm.waitFor({state:'hidden'});
    await page.keyboard.press('Escape');
    assert.equal(await loc('.late-count').count(),0);
    await loc('[data-gantt=release-details]').click();
    assert.match(await loc('.date-summary').innerText(),/集計保留/);
    await page.keyboard.press('Escape');
    await page.evaluate(()=>{
      const key=Object.keys(localStorage).find(k=>k.startsWith('progress-tool.release-dates'));
      const stored=JSON.parse(localStorage[key]);
      stored.ship='missing';
      localStorage[key]=JSON.stringify(stored);
    });
    await page.reload();
    await open(page);
    assert.equal(await loc('.late-count').count(),0);
    await loc('[data-gantt=release-details]').click();
    assert.match(await loc('.date-summary').innerText(),/指定した作業を取得できません[\s\S]*集計保留/);
    await page.keyboard.press('Escape');
    await loc('.date-action').click();
    await dateForm.locator('[name=ship]').selectOption({index:25});
    await dateForm.locator('[name=date]').fill('2027-03-25');
    await dateForm.locator('[name=certainty]').selectOption('確定');
    await dateForm.locator('[type=submit]').click();
    await dateForm.waitFor({state:'hidden'});
    await loc('.late-count').first().waitFor();
    await loc('.sim-setup').click();
    await loc('.sim-dialog[open]').evaluate(d=>{
      for(const member of d.querySelectorAll('.sim-person')) {
        const set=(n,v)=>{member.querySelector('[name='+n+']').value=v;};
        set('roles','兼任、資料'); set('through','2027-04-30'); set('capacity',30); set('assigned',0);
        member.querySelector('[name=checkedTime]').checked=true;
      }
      for(const field of d.querySelectorAll('[name=send],[name=receive]')) field.value=0;
    });
    await loc('.sim-primary').click();
    await loc('.sim-history').waitFor();
    const saved=await state(page);
    assert.equal(before[0],saved[0]);
    const dates=await pub(page);
    assert.notEqual(dates[1],'不明');
    await compareGoals(page);
    await verifyRecheck(page,open,task,save,offline);
    assert.deepEqual(await state(page),saved);
    const change=async p=>{
      await task(p,508).locator('.wide-owner').click();
      await p.locator('.sim-dialog[open] [name=owner]').selectOption('長谷');
      await p.locator('.sim-dialog[open] .sim-primary').click();
      assert.equal(await task(p,508).locator('.owner-name').innerText(),'長谷');
    };
    await change(page);
    assert.deepEqual(await state(page),saved);
    const edited=await pub(page);
    assert.notDeepEqual(dates,edited);
    await loc('.wide-lines').click();
    await loc('[data-gantt-filter=search]').fill('電子錠');
    assert.deepEqual(await pub(page),edited);
    await loc('[data-gantt-filter=search]').fill('');
    await save(page,'proposal.html');
    const p=await offline('proposal.html');
    assert.deepEqual(await pub(p),edited);
    await p.locator('.sim-undo').click();
    assert.deepEqual(await pub(p),dates);
    assert.equal(await task(p,508).locator('.owner-name').innerText(),'安藤');
    await p.setViewportSize({width:390,height:490});
    const target=task(p,508);
    await target.evaluate(t=>{t.scrollIntoView({block:'center'});t.focus({preventScroll:true});});
    const top=await target.evaluate(t=>t.getBoundingClientRect().top);
    await target.press('Alt+Enter');
    await p.locator('.sim-dialog[open] [name=owner]').selectOption('長谷');
    await p.locator('.sim-dialog[open] .sim-primary').click();
    for(const step of ['apply','undo']) {
      if(step==='undo') await p.locator('.sim-undo').click();
      assert.ok(await target.evaluate((t,y)=>document.activeElement===t && Math.abs(t.getBoundingClientRect().top-y)<1,top),step);
    }
    await change(p);
    await save(p,'second.html');
    await p.close();
    const second=await offline('second.html');
    assert.deepEqual(await pub(second),edited);
    await second.locator('.sim-history').click();
    await second.locator('[data-reset]').click();
    assert.deepEqual(await pub(second),dates);
    await second.close();
    await page.reload();
    await open(page);
    assert.deepEqual(await pub(page),dates);
    assert.equal(await loc('.sim-undo:enabled').count(),0);
    assert.deepEqual(await state(page),saved);
    const next=structuredClone(snapshot);
    next.fetchedAt='2026-12-01T00:00:00Z';
    await page.evaluate(async ({snapshot,next,id})=>{
      const {createReleaseGantt}=await import('/release-gantt.mjs');
      const panel=document.getElementById('release-panel');
      const root=panel.cloneNode(false);
      panel.replaceWith(root); root.hidden=false;
      const app=createReleaseGantt(root);
      app.update(snapshot,id,true);
      window.refreshAdjustment=data=>app.update(data,id,true);
      window.nextFixture=()=>app.update(next,id,true);
    },{snapshot,next,id:project.id});
    await open(page);
    await change(page);
    await page.evaluate(()=>window.nextFixture());
    assert.equal(await loc('.sim-undo:enabled').count(),0);
    assert.deepEqual(await pub(page),dates);
    assert.deepEqual(await state(page),saved);
    await verifyChanges(page,next,task);
    console.log('公開作業未指定・取得不能と指定後の集計、条件保存、試算、再取得、オフライン再保存と取消を確認');
  } finally {await page.close();}
}

async function verifyRecheck(page,open,task,save,offline) {
  const loc=q=>page.locator(q);
  const conditions=loc('.sim-dialog[open]');
  const button=loc('.sim-setup');
  const settingsKey=await page.evaluate(()=>Object.keys(localStorage).find(k=>k.startsWith('progress-tool.adjustment.v1')));
  const read=()=>page.evaluate(k=>localStorage.getItem(k),settingsKey);
  const stored=await read();
  const reload=async value=>{
    await page.evaluate(([k,v])=>localStorage.setItem(k,v),[settingsKey,value]);
    await page.reload();await open(page);await button.waitFor();
  };
  const status=conditions.locator('[role=alert]');
  const submit=async()=>{await conditions.locator('[type=submit]').click();await conditions.waitFor({state:'hidden'});};
  const escape=async()=>{await page.keyboard.press('Escape');await conditions.waitFor({state:'hidden'});};
  for(const damaged of ['{','null','{"tasks":[]}','{"people":[]}']) {
    await reload(damaged);
    assert.match(await button.innerText(),/要確認/);
    await button.click();
    assert.match(await conditions.innerText(),/読み取れません/);
    await conditions.locator('[type=submit]').click();
    assert.equal(await read(),damaged);
    await escape();
    assert.equal(await read(),damaged);
  }
  await button.click();
  await conditions.locator('[name=confirm]').check();
  await submit();
  assert.equal(JSON.parse(await read()).enabled,true);
  const legacy=JSON.parse(stored);
  delete legacy.asOf;
  for(const t of legacy.tasks)delete t.source;
  await reload(JSON.stringify(legacy));
  assert.equal(await loc('.sim-compare').count(),0);
  await button.click();
  assert.match(await conditions.innerText(),/旧形式/);
  await escape();
  await reload(stored);
  await button.click();
  const member=conditions.locator('.sim-person').first();
  await member.locator('[data-block]').click();
  await member.locator('[name=first]').fill('2027-03-12');
  await member.locator('[name=last]').fill('2027-03-14');
  await conditions.locator('[type=submit]').click();
  assert.match(await status.innerText(),/区間1.*平日/);
  assert.equal(await read(),stored);
  await escape();
  await page.evaluate(()=>{
    const set=Storage.prototype.setItem;
    Storage.prototype.setItem=function(k,v) {
      if(k.includes('adjustment.v1'))throw new DOMException('quota','QuotaExceededError');
      set.call(this,k,v);
    };
  });
  await button.click();
  await conditions.locator('[type=submit]').click();
  await status.getByText(/保存できません/).waitFor();
  assert.equal(await read(),stored);await escape();
  await page.evaluate(()=>{
    const get=Storage.prototype.getItem;
    Storage.prototype.getItem=function(k) {
      if(k.includes('adjustment.v1'))throw new DOMException('blocked','SecurityError');
      return get.call(this,k);
    };
  });
  await page.getByRole('button',{name:/新川市.*の全作業/}).click();
  await open(page);
  await button.click();
  assert.match(await conditions.innerText(),/保存設定/);
  await escape();
  await page.reload();await open(page);
  await button.click();
  const popup=page.waitForEvent('popup');
  await page.evaluate(()=>{window.open('about:blank');});
  const other=await popup;
  try {
    const otherValue=JSON.stringify({...JSON.parse(stored),enabled:false});
    await other.evaluate(([k,v])=>localStorage.setItem(k,v),[settingsKey,otherValue]);
    await status.getByText(/別の画面/).waitFor();
    await conditions.locator('[type=submit]').click();
    assert.equal(await read(),otherValue);await escape();
    await page.locator('.sim-compare').waitFor({state:'detached'});
  } finally {await other.close();}
  await reload(stored);
  const current=JSON.parse(stored);
  for(const received of [null,0.25,'included']) {
    const item=current.tasks.find(t=>t.key.endsWith('/508'));
    item.receive=received==='included'?0.25:received;
    item.included=received==='included';
    await reload(JSON.stringify(current));
    await task(page,508).locator('.wide-owner').click();
    await conditions.locator('[name=owner]').selectOption('長谷');
    if(received===null){
      assert.match(await status.innerText(),/引継ぎ不明/);
      assert.equal(await conditions.locator('.sim-pair').count(),0);
      assert.ok(await conditions.locator('[type=submit]').isDisabled());
      await escape();
    } else {
      assert.equal((await conditions.locator('.sim-preview').innerText()).includes('0.25pt'),!item.included);
      await submit();
      await save(page,'edge.html');
      const child=await offline('edge.html');
      try {
        await task(child,508).click();
        assert.equal((await child.locator('.sim-detail').innerText()).includes('0.25pt'),!item.included);
        await child.keyboard.press('Escape');await save(child,'again.html');
        const reopened=await offline('again.html');
        try {
          await reopened.locator('.sim-undo').click();
          assert.equal(await task(reopened,508).locator('.owner-name').innerText(),'安藤');
        } finally {await reopened.close();}
      } finally {await child.close();}
    }
  }
  await reload(stored);
}

async function verifyChanges(page,snapshot,task) {
  const conditions=page.locator('.sim-dialog[open]');
  const button=page.locator('.sim-setup');
  const base=structuredClone(snapshot);
  const reload=async next=>page.evaluate(data=>window.refreshAdjustment(data),next);
  for(const [field,label] of [['start','開始可能日'],['order','計画順'],['role','役割'],['base','基準日']]) {
    const next=structuredClone(base);
    const planning=next.planning;
    const p=planning.schedule.issues.find(t=>t.key.endsWith('/508')).projects[0];
    if(field==='start'){
      p.iteration.value.startDate='2027-03-22';
      Object.assign(planning.issues.find(t=>t.number===508).projects[0].iteration,{id:'moved',startDate:'2027-03-22',duration:10});
    }
    if(field==='role')p.phase.value='資料';
    if(field==='order')planning.issues.reverse();
    if(field==='base')await page.clock.setFixedTime(new Date('2027-03-17T01:00:00Z'));
    if(field==='start')await task(page,508).locator('.wide-owner').click();
    if(field==='role')await button.click();
    await reload(next);
    assert.equal(await conditions.count(),0);
    assert.match(await button.innerText(),/要確認/);
    assert.equal(await page.locator('.sim-compare').count(),0);
    await button.click();
    const work=conditions.locator('.sim-work').filter({hasText:'#508'});
    if(field==='base')assert.match(await conditions.locator('[role=status]').innerText(),/基準日/);
    else assert.match(await work.locator('p').innerText(),new RegExp(label));
    if(field==='start')assert.equal(await work.locator('[name=start]').inputValue(),'2027-03-22');
    if(field==='role')assert.equal(await work.locator('[name=role]').inputValue(),'資料');
    if(field==='order')assert.equal(await work.locator('[name=order]').inputValue(),String(planning.issues.findIndex(t=>t.number===508)+1));
    await page.keyboard.press('Escape');
    if(field==='base')await page.clock.setFixedTime(new Date('2027-03-10T01:00:00Z'));
    await reload(base);
    assert.equal(await page.locator('.sim-compare').count(),1);
  }
}
