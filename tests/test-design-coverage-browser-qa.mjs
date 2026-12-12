import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { startCoverageFixture } from './test-design-coverage-preview.mjs';

const home = '/testing/';
const button = (page, name) => page.getByRole('button', { name, exact: true });
const text = (page, name) => page.getByText(name, { exact: true });
const screenshotDir = process.env.COVERAGE_SCREEN_DIR;
async function capture(page, name) {
  if (!screenshotDir) return;
  await mkdir(screenshotDir, { recursive: true });
  await page.screenshot({ path: join(screenshotDir, name), type: 'jpeg', quality: 60 });
}
async function setup(t, width) {
  const fixture = await startCoverageFixture();
  const modulePath = process.env.PLAYWRIGHT_MODULE;
  const { chromium } = await import(modulePath ? pathToFileURL(resolve(modulePath)).href : 'playwright');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const context = await browser.newContext({ viewport: { width, height: 930 }, colorScheme: 'light' });
  await context.route('**/*', route => route.request().url().startsWith(fixture.url + '/')
    ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(7000);
  t.after(async () => {
    await browser.close();
    await fixture.close();
    assert.deepEqual(errors, []);
  });
  await page.goto(fixture.url + home);
  await page.getByRole('link', { name: '要求とテストの点検', exact: true }).click();
  await text(page, '対応 3 / 3 組').waitFor();
  const read = async resource => {
    const response = await page.request.get(fixture.url + '/api/testing/' + resource,
      { headers: { 'x-test-client': '1' } });
    assert.equal(response.status(), 200);
    return response.json();
  };
  return { fixture, page, read };
}

test('通常の一覧から点検し、実ケース1件の取消と復元を再読込後にも判定する', async t => {
  const { fixture, page, read } = await setup(t, 800);
  const [morning, draftPlan, change] = fixture.cases;
  await text(page, '不合格').waitFor();
  await text(page, '未実施').waitFor();
  await capture(page, 'after-12-product-coverage.jpg');
  const initial = await read('coverage');
  const [recorded] = fixture.plans;
  const plan = page.getByRole('link', { name: recorded.id + ' ' + recorded.name, exact: true }).first();
  await plan.click();
  await page.getByRole('heading', { name: recorded.name, exact: true }).waitFor();
  await page.getByRole('link', { name: '点検していた要求に戻る', exact: true }).click();
  await text(page, '対応 3 / 3 組').waitFor();
  await page.getByRole('link', { name: morning.id + ' ' + morning.title, exact: true }).click();
  await page.getByRole('heading', { name: morning.id + 'を編集', exact: true }).waitFor();
  assert.equal(await page.locator('input[name=id]').inputValue(), morning.id);
  await page.getByRole('link', { name: '点検していた要求に戻る', exact: true }).click();
  await text(page, '対応 3 / 3 組').waitFor();

  const importPage = await page.context().newPage();
  await importPage.goto(fixture.url + home);
  await button(importPage, '一括取込').click();
  await button(importPage, '取込履歴').click();
  // 取込一覧で1件の行を直接開き、その行だけを操作する。
  const oneCaseImport = importPage.locator('#import-heading-2');
  await oneCaseImport.waitFor();
  const target = oneCaseImport.locator('..');
  await button(target, 'この取込を取り消す').click();
  await text(importPage, '一覧から隠す 1件 · 計画から外す 0件 · 残す 0件').waitFor();
  await button(importPage, '取り消す').click();
  await text(importPage, '1件を取り消しました').waitFor();

  for (let pass = 0; pass < 2; pass++) {
    await page.reload();
    await text(page, '対応 2 / 3 組').waitFor();
    const cases = page.locator('#cases');
    assert.equal(await text(cases, 'ケース不足').count(), 1);
    await text(cases, '取込の取り消しで非表示').waitFor();
    await text(cases, '取消を確認してからの変化＝結果記録だけ増える ／ 実施条件のない別計画での利用＝利用なし').waitFor();
    assert.equal(await text(page, '不合格').count(), 1);
    assert.equal(await text(page, '未実施').count(), 1);
  }
  await capture(page, 'after-13-product-missing.jpg');
  const without = await read('coverage');
  assert.deepEqual(without.cases.map(item => item.id), [morning.id, draftPlan.id]);
  assert.deepEqual(without.requirements, initial.requirements);
  assert.deepEqual(without.plans, initial.plans);

  await page.getByRole('link', { name: 'このケースの取込履歴を開く', exact: true }).click();
  await page.locator('#import-heading-2').waitFor();
  assert.equal(await page.locator('#import-heading-2').evaluate(element => element === document.activeElement), true);
  await button(page, '取り消したケースを戻す').click();
  await button(page, 'ケースを戻す').click();
  await text(page, '1件を一覧に戻しました').waitFor();
  await page.getByRole('link', { name: '点検していた要求に戻る', exact: true }).click();
  await page.reload();
  await text(page, '対応 3 / 3 組').waitFor();
  assert.equal(await text(page, 'ケース不足').count(), 0);
  await page.getByRole('link', { name: change.id + ' ' + change.title, exact: true }).waitFor();
  assert.deepEqual(await read('coverage'), initial);
  await capture(page, 'after-14-product-restored.jpg');
  await importPage.close();
});

test('狭い画面で未分析・水準不足・期待結果不足を見分け、対応を保存する', async t => {
  const { page, fixture, read } = await setup(t, 390);
  const [, , change] = fixture.cases;
  await page.getByRole('link', { name: /^R-02/ }).click();
  await page.locator('#analysis > p').filter({ hasText: '要因未検討' }).waitFor();
  await text(page, '点検できる組なし').waitFor();
  await page.getByRole('link', { name: /^R-03/ }).click();
  await text(page, '水準不足 · 復元前の手順・期待結果 · 両方とも空欄').waitFor();
  await page.getByRole('link', { name: /^R-01/ }).click();

  const policy = page.locator('#policy-result');
  const edit = button(policy, '対応を編集');
  await edit.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('dialog', { name: '対応を編集' }).waitFor();
  await page.keyboard.press('Escape');
  await edit.waitFor();
  assert.equal(await edit.evaluate(element => document.activeElement === element), true);

  await edit.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('この条件を確かめる期待結果の記述').fill('');
  await button(dialog, '保存').click();
  await text(policy, '期待結果不足').waitFor();
  await text(page, '対応 2 / 3 組').waitFor();
  await page.reload();
  await text(policy, '期待結果不足').waitFor();

  page.once('dialog', confirm => confirm.accept());
  await button(policy, 'この組から外す').click();
  await text(policy, '対応未設定').waitFor();
  await button(policy, '作成が必要と記録').click();
  await text(policy, 'ケース未作成').waitFor();
  await button(policy, '既存ケースを対応づける').click();
  await dialog.getByLabel('保存済みケース').selectOption(change.id);
  await dialog.getByLabel('この条件を確かめる手順の記述').fill(change.steps);
  await dialog.getByLabel('この条件を確かめる期待結果の記述').fill(change.expected);
  await button(dialog, '保存').click();
  await page.reload();
  await text(page, '対応 3 / 3 組').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal((await read('coverage')).requirements[0].mappings.length, 3);
  await capture(page, 'after-15-product-narrow.jpg');
});

test('新しい要求と要因・水準を画面で登録し、制約を通る組を点検する', async t => {
  const { page, read } = await setup(t, 800);
  const dialog = page.getByRole('dialog');
  const save = async () => {
    await button(dialog, '保存').click();
    await dialog.waitFor({ state: 'hidden' });
  };
  await button(page, '＋ 要求を登録').click();
  await dialog.getByLabel(/要求ID/).fill('R-04');
  await dialog.getByLabel('利用者が達成したいこと').fill('予約が保存できるか確認する');
  await dialog.getByLabel('仕様の参照先・版').fill('架空の予約仕様 2.0');
  await dialog.getByLabel('利用者が観察できる成功条件').fill('受付時間内の予約が一覧に表示される。');
  await save();
  await text(page, '点検できる組なし').waitFor();

  for (const [name, levels] of [['受付時間', ['受付中', '終了後']], ['予約経路', ['Web', '窓口']]]) {
    await button(page, '要因を追加').click();
    await dialog.getByLabel('結果が変わる条件').fill(name);
    await save();
    const factor = page.locator('[id^="factor-"]').filter({ has: page.getByRole('heading', { name, exact: true }) });
    for (const level of levels) {
      await button(factor, '水準を追加').click();
      await dialog.getByLabel('この条件で試す値').fill(level);
      await save();
    }
  }
  await page.getByText(/^成立しない組 /).click();
  await button(page, '制約を追加').click();
  await dialog.getByLabel('受付時間').selectOption({ label: '終了後' });
  await dialog.getByLabel('予約経路').selectOption({ label: '窓口' });
  await dialog.getByLabel('この組が仕様上成立しない理由').fill('終了後は窓口が閉まり、操作自体を行えない。');
  await save();
  await button(page, '点検を記録').click();
  await dialog.getByLabel('要因・水準・制約を確認した人').fill('架空の担当者');
  await save();

  await button(page, '検証方針を追加').click();
  await dialog.getByLabel('何を確かめるか').fill('受付時間と予約経路');
  await dialog.getByLabel('検証の深さ').selectOption('pairwise');
  await dialog.getByRole('checkbox', { name: '受付時間', exact: true }).check();
  await dialog.getByRole('checkbox', { name: '予約経路', exact: true }).check();
  await dialog.getByLabel('この深さを選ぶ理由').fill('時間と経路の両方で受付可否が変わる。');
  await dialog.getByLabel('この組で観察する期待結果').fill('予約の可否が表示される。');
  await save();
  await page.locator('[id^="policy-"] summary').filter({ hasText: '制約で無効 1 組' }).click();
  await text(page.locator('#cases'), '受付時間＝終了後 ／ 予約経路＝窓口').waitFor();
  assert.equal(await text(page, '対応未設定').count(), 3);
  await page.reload();
  assert.equal((await read('coverage')).requirements.find(item => item.id === 'R-04').constraints.length, 1);
  await page.locator('[id^="policy-"] .row').first().getByText('対応未設定', { exact: true }).waitFor();
});
