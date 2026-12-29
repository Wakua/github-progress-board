import assert from 'node:assert/strict';
import { ganttSnapshot } from './gantt-fixture.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const base = process.env.QA_BASE_URL || 'http://127.0.0.1:4435/';
const failures = [];
try {
  const page = await browser.newPage({ viewport: { width:800, height:800 } });
  const card = page.locator('.gantt[data-milestone]');
  const release = card.locator('[data-gantt="release-toggle"]');
  const parent = card.locator('[data-parent$="/500"]');
  const owner = card.getByRole('combobox', { name:'担当' });
  const filter = name => card.getByRole('checkbox', { name, exact:true });
  const dialog = card.getByRole('dialog');
  let fetched = 0, changed = false;
  await page.route('**/api/github/refresh', route => {
    const stamp = new Date(Date.parse('2026-11-02T00:01:00Z') + fetched++ * 60000).toISOString();
    const snapshot = ganttSnapshot('phases', null, stamp);
    if (changed) snapshot.planning.schedule.issues.find(issue => issue.key.endsWith('/502')).projects[0].phase.value = '検証';
    return route.fulfill({ json:snapshot });
  });
  async function refresh() {
    const old = await card.elementHandle();
    await page.getByRole('button', { name:'GitHubを再取得', exact:true }).evaluate(button => button.click());
    await page.waitForFunction(element => !element.isConnected, old);
  }
  await page.goto(new URL('qa', base).href);
  await page.locator('#sample').selectOption('phases');
  await page.locator('#apply').click();
  await page.locator('#result').getByText('設定した').waitFor();
  await page.getByRole('button', { name:'QAデータを準備して開く' }).click();
  await page.getByRole('tab', { name:'リリース', exact:true }).click();
  await page.getByRole('button', { name:'予約変更の提供の詳細', exact:true }).click();
  await owner.selectOption({ label:'Codex' });
  await parent.click();
  await release.click();
  await refresh();
  if (await release.getAttribute('aria-expanded') !== 'false') failures.push('refresh opened the filtered release');
  if (await parent.getAttribute('aria-expanded') !== 'false') failures.push('refresh opened the filtered parent');

  await owner.selectOption({ label:'すべて' });
  if (await release.getAttribute('aria-expanded') === 'false') await release.click();
  if (!await page.locator('.gantt-phases').isVisible()) await page.locator('.phase-menu').click();
  for (const name of ['設計','検証','資料','公開準備','未分類']) await filter(name).uncheck();
  await owner.selectOption({ label:'Codex' });
  const implementation = card.locator('[data-task$="/502"]');
  await implementation.click();
  await dialog.getByRole('button', { name:/A 変更画面の設計/ }).click();
  changed = true;
  await refresh();
  const maintained = await dialog.isVisible();
  if (maintained) {
    await dialog.getByRole('heading', { name:/A 変更画面の設計/ }).waitFor();
    await dialog.getByRole('button', { name:'戻る', exact:true }).click();
    await dialog.getByRole('heading', { name:/B 変更処理の実装/ }).waitFor();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement?.dataset.ganttFilter === "owner");
  } else failures.push('refresh hid the open details and history with no matching rows');
  await card.getByText('該当する作業はありません', { exact:true }).waitFor();
  if (!await page.locator('.gantt-phases').isVisible()) await page.locator('.phase-menu').click();
  await filter('検証').check();
  await implementation.waitFor();
  if (await dialog.isVisible()) failures.push('changing the phase reopened dismissed details');
  if (await dialog.isVisible()) await page.keyboard.press('Escape');
  await owner.selectOption({ label:'担当未定' });
  await card.locator('[data-task$="/508"]').click();
  const fact = await dialog.evaluate(el => [...el.querySelectorAll('dt')].find(dt => dt.textContent === '担当').nextElementSibling.textContent);
  if (fact !== '担当未定') failures.push('the detail describes an empty owner as '+fact);
  assert.deepEqual(failures, []);

  const review = await browser.newPage({ viewport:{width:1000,height:830} });
  const errors = [];
  review.on('pageerror', error => errors.push(error.message));
  await review.goto(new URL('qa', base).href);
  await review.locator('#sample').selectOption('phase-review');
  await review.locator('#apply').click();
  await review.locator('#result').getByText('設定した').waitFor();
  await review.getByRole('button',{name:'QAデータを準備して開く'}).click();
  await review.getByRole('tab',{name:'リリース',exact:true}).click();
  await review.getByRole('button',{name:'予約変更の提供の詳細',exact:true}).click();
  const gantt=review.locator('.gantt[data-milestone]');
  const assignee=gantt.getByRole('combobox',{name:'担当'});
  const details=gantt.getByRole('dialog');
  for (const [label, number] of [['担当不明',509],['担当未定',505]]) {
    await assignee.selectOption({label});
    await gantt.locator('[data-task$="/'+number+'"]').click();
    const value = await details.evaluate(el => [...el.querySelectorAll('dt')]
      .find(dt => dt.textContent === '担当').nextElementSibling.textContent);
    assert.equal(value,label);
    await review.keyboard.press('Escape');
  }
  assert.deepEqual(errors,[]);

  console.log('絞り込み中の開閉、0件の再取得で詳細と履歴を保持、閉じた詳細の再表示なし、担当未定を確認した。');
} finally {
  await browser.close();
}
