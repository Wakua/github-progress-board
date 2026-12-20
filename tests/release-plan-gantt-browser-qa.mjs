import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ganttSnapshot } from './gantt-fixture.mjs';
import { qaWorkspace } from './local-github-fixture.mjs';
import { STORAGE_KEY } from '../dist/workspace.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ executablePath:process.env.CHROMIUM_PATH || undefined });
const screens = process.env.GANTT_SCREEN_DIR;
const baseUrl = process.env.QA_BASE_URL || 'http://127.0.0.1:4435/';
const baseline = process.env.GANTT_BASELINE_URL;
const page = await browser.newPage({ viewport:{width:800,height:980} });
const screenshot = async name => {
  if (screens) await page.screenshot({ path:join(screens,name+'.jpg'), type:'jpeg', quality:72 });
};

async function seed(url, snapshot) {
  await page.goto(new URL('qa-clock',url).href);
  const workspace = qaWorkspace();
  workspace.projects = workspace.projects.slice(0,1);
  workspace.projects[0].repositoryUrl = snapshot.repositoryUrl;
  workspace.projects[0].githubSnapshot = {...snapshot,projectId:workspace.projects[0].id};
  await page.evaluate(([key,value])=>localStorage.setItem(key,JSON.stringify(value)),[STORAGE_KEY,workspace]);
  await page.reload();
  await page.locator('#qa-clock').evaluate(clock=>{clock.hidden = true;});
  await page.getByRole('tab',{name:'リリース',exact:true}).click();
}

async function taskFact(chart, name, label) {
  const dialog = chart.getByRole('dialog');
  await chart.getByRole('button',{name}).click();
  const value = await factValue(dialog,label);
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  return value;
}

function factValue(dialog, label) {
  return dialog.locator('dt').filter({hasText:new RegExp('^'+label+'$')}).locator('..').locator('dd').innerText();
}

try {
  if (screens) await mkdir(screens,{recursive:true});
  await page.route('**/api/**',route=>route.fulfill({status:503}));
  const snapshot = ganttSnapshot('audio-plan',null,'2026-11-02T00:00:00Z');
  if (baseline && screens) {
    const old = structuredClone(snapshot);
    for (const issue of old.planning.issues) delete issue.planRelations;
    await seed(baseline,old);
    await page.getByRole('button',{name:'音源納品の詳細',exact:true}).click();
    await page.locator('.gantt .timeline-toolbar').evaluate(el=>el.scrollIntoView({block:'start'}));
    await screenshot('before-01-release');
  }
  await seed(baseUrl,snapshot);
  await page.getByRole('button',{name:'音源納品の詳細',exact:true}).click();
  const delivery = page.getByRole('region',{name:'音源納品',exact:true});
  await delivery.getByRole('button',{name:/ゲーム用ループ音源の納品$/}).click();
  const releaseSlack = await taskFact(delivery,/出力テストの詳細/,'余裕');
  assert.equal(releaseSlack,'6日');
  await page.getByRole('button',{name:'計画全体',exact:true}).click();
  const chart = page.getByRole('region',{name:'計画全体',exact:true});
  const relation = chart.getByRole('button',{name:'受け渡し　採用音源と版',exact:true});
  const dialog = chart.getByRole('dialog');
  const deliveryGoal = chart.locator('.gantt-plan-goal').filter({has:page.getByRole('button',{name:/ゲーム用ループ音源の納品$/})});
  const guideGoal = chart.locator('.gantt-plan-goal').filter({has:page.getByRole('button',{name:/操作ガイドの整備/})});
  assert.ok(await deliveryGoal.getByText('#23 採用音源と版を確定する → #32 正式納品',{exact:true}).isVisible());
  assert.equal(await guideGoal.getByRole('button',{name:'受け渡し　採用音源と版',exact:true}).count(),0);
  assert.deepEqual(await deliveryGoal.evaluate(group=>[
    getComputedStyle(group.querySelector('.gantt-goal-row')).borderBottomWidth,
    getComputedStyle(group).borderBottomWidth,
  ]),['0px','1px']);
  assert.ok(await chart.getByRole('button',{name:/操作ガイドの整備/}).isVisible());
  assert.ok(await chart.getByRole('button',{name:'受け渡し　採用した演奏',exact:true}).isVisible());
  await page.locator('.release-gantt-modes').evaluate(el=>el.scrollIntoView({block:'start'}));
  await screenshot('after-01-plan');
  await relation.press('Enter');
  assert.ok(await dialog.getByRole('button',{name:'#23 採用音源と版を確定する',exact:true}).isVisible());
  assert.ok(await dialog.getByRole('button',{name:'#32 正式納品',exact:true}).isVisible());
  assert.equal(await dialog.getByRole('link',{name:/根拠Issue #32/}).getAttribute('href'),snapshot.repositoryUrl+'/issues/32');
  await screenshot('after-02-handoff');
  await page.keyboard.press('Escape');
  assert.ok(await relation.evaluate(button=>document.activeElement===button));
  await chart.getByRole('button',{name:/ゲーム用ループ音源の納品$/}).click();
  assert.equal(await taskFact(chart,/出力テストの詳細/,'余裕'),releaseSlack);
  assert.match(await taskFact(chart,/出力テストの詳細/,'期間'),/2026\/11\/02/);
  assert.match(await taskFact(chart,/正式納品の詳細/,'期間'),/2026\/11\/10/);
  await chart.getByRole('button',{name:/ゲーム用ループ音源の納品$/}).evaluate(el=>el.scrollIntoView({block:'start'}));
  await screenshot('after-04-parallel-work');
  const reuse = chart.getByRole('button',{name:'再利用　伴奏編集・保存機能',exact:true});
  await reuse.click();
  assert.ok(await dialog.getByRole('button',{name:'#10 伴奏編集・保存を実装する',exact:true}).isVisible());
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:320,height:880});
  await page.getByText('対象リリース 4件',{exact:true}).click();
  await page.getByRole('checkbox',{name:'モバイル',exact:true}).uncheck();
  assert.equal(await chart.getByRole('button',{name:/短時間のモバイル作曲/}).count(),0);
  await page.getByRole('checkbox',{name:'モバイル',exact:true}).check();
  await page.getByText('対象リリース 4件',{exact:true}).click();
  assert.ok(await reuse.isVisible());
  await reuse.press('Enter');
  assert.ok(await dialog.getByRole('link',{name:/根拠Issue #41/}).isVisible());
  await screenshot('after-03-narrow');
  const width = await page.evaluate(()=>[document.documentElement.scrollWidth,document.documentElement.clientWidth]);
  assert.equal(width[0],width[1]);
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'リリース別',exact:true}).click();
  assert.ok(await page.getByRole('region',{name:'音源納品',exact:true}).isVisible());
  await page.getByRole('button',{name:'計画全体',exact:true}).click();
  await page.getByText('対象リリース 4件',{exact:true}).click();
  for (const name of ['伴奏','作曲','音源納品','モバイル']) await page.getByRole('checkbox',{name,exact:true}).uncheck();
  assert.ok(await page.getByText('表示するリリースを選択',{exact:true}).isVisible());
  await page.getByRole('checkbox',{name:'音源納品',exact:true}).check();
  assert.ok(await chart.getByRole('button',{name:/ゲーム用ループ音源の納品$/}).isVisible());
  await page.setViewportSize({width:800,height:850});
  await page.goto(new URL('qa-text200',baseUrl).href);
  await page.getByRole('tab',{name:'リリース',exact:true}).click();
  await page.getByRole('button',{name:'計画全体',exact:true}).click();
  await relation.click();
  assert.ok(await dialog.getByRole('link',{name:/根拠Issue #32/}).isVisible());
  const textWidth = await dialog.evaluate(el=>[el.scrollWidth,el.clientWidth]);
  assert.equal(textWidth[0],textWidth[1]);
  await screenshot('after-05-large-text');
  await page.setViewportSize({width:320,height:880});
  await seed(baseUrl,ganttSnapshot('audio-plan-closed',null,'2026-11-02T00:00:00Z'));
  await page.getByRole('button',{name:'計画全体',exact:true}).click();
  const releasePicker = page.locator('.release-plan-picker');
  await releasePicker.locator('summary').click();
  assert.equal(await releasePicker.getByRole('checkbox',{name:'伴奏編集（終了）',exact:true}).isChecked(),false);
  await releasePicker.locator('summary').click();
  await reuse.click();
  await dialog.getByRole('button',{name:'#10 伴奏編集・保存を実装する',exact:true}).click();
  assert.equal(await factValue(dialog,'期間'),'完了済み（実績日不明）');
  assert.equal(await factValue(dialog,'担当'),'伴奏担当');
  const editingPrerequisite = dialog.getByRole('button',{name:'#9 伴奏編集の要件を決める',exact:true});
  const editingSuccessor = dialog.getByRole('button',{name:'#12 伴奏編集・保存を確認する',exact:true});
  assert.ok(await editingPrerequisite.isVisible());
  assert.ok(await editingSuccessor.isVisible());
  await screenshot('after-09-unselected-reuse-source');
  await editingPrerequisite.click();
  assert.ok(await dialog.getByRole('heading',{name:'#9 伴奏編集の要件を決める',exact:true}).isVisible());
  await dialog.getByRole('button',{name:'戻る',exact:true}).click();
  await editingSuccessor.click();
  assert.ok(await dialog.getByRole('heading',{name:'#12 伴奏編集・保存を確認する',exact:true}).isVisible());
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await releasePicker.locator('summary').click();
  const composition = releasePicker.getByRole('checkbox',{name:'作曲（終了）',exact:true});
  const optionLayout = await composition.evaluate(input=>{
    const text = document.createRange();
    text.selectNode(input.parentNode.lastChild);
    return { lines:text.getClientRects().length, width:input.getBoundingClientRect().width };
  });
  assert.equal(optionLayout.lines,1);
  assert.ok(optionLayout.width > 0 && optionLayout.width <= 24);
  await composition.check();
  await releasePicker.evaluate(el=>el.scrollIntoView({block:'center'}));
  await screenshot('after-06-release-picker');
  await releasePicker.locator('summary').click();
  await page.setViewportSize({width:800,height:980});
  const compositionGoal = chart.getByRole('button',{name:/曲の生成・候補採用$/});
  assert.ok(await chart.getByText('作曲（終了）',{exact:true}).isVisible());
  await compositionGoal.click();
  const subgoal = chart.locator('.gantt-goal-row').filter({has:page.getByRole('button',{name:/#220 音源の採用$/})});
  assert.ok(await subgoal.isVisible());
  assert.equal(await subgoal.evaluate(row=>getComputedStyle(row).borderBottomWidth),'1px');
  await chart.getByRole('button',{name:/ゲーム用ループ音源の納品$/}).click();
  const sourceIssue = snapshot.repositoryUrl+'/issues/23';
  const destinationIssue = snapshot.repositoryUrl+'/issues/32';
  const sourceBar = chart.locator('[data-bar="'+sourceIssue+'"]');
  const pairKey = 'pair:'+JSON.stringify([sourceIssue,destinationIssue]);
  const finishToStart = chart.locator('path[data-pair='+JSON.stringify(pairKey)+']');
  assert.ok(await sourceBar.isVisible());
  assert.ok(await finishToStart.isVisible());
  assert.match(await taskFact(chart,/採用音源と版を確定するの詳細/,'期間'),/2026\/11\/06[\s\S]*2026\/11\/09/);
  await compositionGoal.evaluate(el=>el.scrollIntoView({block:'start'}));
  await screenshot('after-07-closed-prerequisite');
  await releasePicker.locator('summary').click();
  for (const name of ['伴奏','音源納品','モバイル']) await releasePicker.getByRole('checkbox',{name,exact:true}).uncheck();
  const closedGoal = chart.locator('.gantt-plan-goal').filter({has:page.getByRole('button',{name:/曲の生成・候補採用$/})});
  assert.equal(await sourceBar.count(),0);
  assert.equal(await closedGoal.locator(':scope > .gantt-goal-row .unavailable').innerText(),'リリース終了');
  const sourceRow = closedGoal.locator('.row').filter({has:page.getByRole('button',{name:/採用音源と版を確定するの詳細/})});
  assert.equal(await sourceRow.locator('.unavailable').innerText(),'リリース終了');
  await sourceRow.getByRole('button',{name:/採用音源と版を確定するの詳細/}).click();
  assert.equal(await factValue(dialog,'期間'),'リリース終了');
  assert.equal(await factValue(dialog,'担当'),'サウンド担当');
  assert.ok(await dialog.getByRole('heading',{name:'前提',exact:true}).isVisible());
  assert.ok(await dialog.getByRole('heading',{name:'後続',exact:true}).isVisible());
  const prerequisite = dialog.getByRole('button',{name:'#21 採用した演奏で曲を生成する',exact:true});
  const successor = dialog.getByRole('button',{name:'#32 正式納品',exact:true});
  await screenshot('after-08-closed-task-details');
  await prerequisite.click();
  assert.ok(await dialog.getByRole('heading',{name:'#21 採用した演奏で曲を生成する',exact:true}).isVisible());
  await dialog.getByRole('button',{name:'戻る',exact:true}).click();
  await successor.click();
  assert.ok(await dialog.getByRole('heading',{name:'#32 正式納品',exact:true}).isVisible());
  console.log('選択外の再利用元、終了作業の担当・前提・後続、下位目標の区切り線、幅320pxと文字200%を確認した。');
} finally {
  await browser.close();
}
