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
const page = await browser.newPage({ viewport:{width:800,height:850} });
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
  await page.getByRole('button',{name:'計画全体',exact:true}).click();
  const chart = page.getByRole('region',{name:'計画全体',exact:true});
  const relation = chart.getByRole('button',{name:'受け渡し　採用音源と版',exact:true});
  const dialog = chart.getByRole('dialog');
  assert.ok(await chart.getByRole('button',{name:/操作ガイドの整備/}).isVisible());
  assert.ok(await chart.getByRole('button',{name:'受け渡し　採用した演奏',exact:true}).isVisible());
  await chart.locator('.timeline-toolbar').evaluate(el=>el.scrollIntoView({block:'start'}));
  await screenshot('after-01-plan');
  await relation.press('Enter');
  assert.ok(await dialog.getByRole('button',{name:'#23 採用音源と版を確定する',exact:true}).isVisible());
  assert.ok(await dialog.getByRole('button',{name:'#32 正式納品',exact:true}).isVisible());
  assert.equal(await dialog.getByRole('link',{name:/根拠Issue #32/}).getAttribute('href'),snapshot.repositoryUrl+'/issues/32');
  await screenshot('after-02-handoff');
  await page.keyboard.press('Escape');
  assert.ok(await relation.evaluate(button=>document.activeElement===button));
  await chart.getByRole('button',{name:/ゲーム用ループ音源の納品$/}).click();
  const start = async name => {
    await chart.getByRole('button',{name}).click();
    const period = await dialog.locator('dt').filter({hasText:'期間'}).locator('..').innerText();
    await page.keyboard.press('Escape');
    return period;
  };
  assert.match(await start(/出力テストの詳細/),/2026\/11\/02/);
  assert.match(await start(/正式納品の詳細/),/2026\/11\/10/);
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
  console.log('共通の時間軸、関係と根拠、正式納品と出力テストの日程、狭い幅、文字200%、選択の復旧、リリース別への復帰を確認した。');
} finally {
  await browser.close();
}
