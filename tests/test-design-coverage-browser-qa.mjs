import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { startCoverageFixture } from './test-design-coverage-preview.mjs';
import { startResultContextFixture } from './test-result-context-preview.mjs';

const home = '/testing/';
const button = (page, name) => page.getByRole('button', { name, exact: true });
const text = (page, name) => page.getByText(name, { exact: true });
const screenshotDir = process.env.COVERAGE_SCREEN_DIR;
async function capture(page, name) {
  if (!screenshotDir) return;
  await mkdir(screenshotDir, { recursive: true });
  await page.screenshot({ path: join(screenshotDir, name), type: 'jpeg', quality: 60 });
}
async function setup(t, width, options) {
  const fixture = await startCoverageFixture(options);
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

test('点検から開いた計画だけ、別計画への切替後は再読込で元の結果を開かない', async t => {
  const { fixture, page, read } = await setup(t, 1100);
  const [first, second] = fixture.plans;
  // 下書きでは結果を入力できないので、移動前に未実施の計画を開始しておく。
  const coverage = page.url();
  await page.goto(fixture.url + '/testing/plans.html?plan=' + second.id);
  await page.locator('#start-plan').click();
  await text(page.locator('.panel-head'), '実施中').waitFor();
  await page.goto(coverage);
  const before = await read('plans');
  const modal = page.locator('#modal');
  const plan = id => page.locator('#plan-' + id);
  const active = page.locator('#plan-title:focus');
  const length = () => page.evaluate(() => history.length);
  for (const [status, source, target] of [['不合格', first, second], ['未実施', second, first]]) {
    const link = page.getByRole('link', { name: new RegExp('^' + status) })
      .and(page.locator('a[href*="plan=' + source.id + '&"]')).first();
    await link.click();
    await modal.waitFor();
    const original = page.url();
    const count = await length();
    const close = async () => {
      await page.keyboard.press('Escape');
      await modal.waitFor({ state: 'hidden' });
    };
    await close();
    await plan(source.id).click();
    assert.equal(page.url(), original);
    await page.reload();
    await modal.waitFor();
    await close();
    await plan(target.id).click();
    await active.waitFor();
    const expected = new URL(original);
    expected.searchParams.set('plan', target.id);
    expected.searchParams.delete('case');
    expected.searchParams.delete('env');
    assert.equal(page.url(), expected.href);
    assert.equal(await length(), count);
    await page.reload();
    await active.waitFor();
    assert.equal(await active.innerText(), target.name);
    assert.equal(await modal.isVisible(), false);
    await page.getByRole('link', { name: '点検していた要求に戻る' }).click();
    const key = expected.searchParams.get('combination');
    await page.locator('[id="check-' + key + '"]:focus').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('requirement'), expected.searchParams.get('requirement'));
  }
  assert.deepEqual(await read('plans'), before);

  for (const suffix of ['', '?plan=' + first.id]) {
    const url = fixture.url + '/testing/plans.html' + suffix;
    await page.goto(url);
    await plan(second.id).click();
    await active.waitFor();
    assert.equal(page.url(), url);
  }
});

test('点検からの計画切替を取り消したときと再取得に失敗したときはURLを保つ', async t => {
  const { fixture, page, read } = await setup(t, 1100);
  const [first, second] = fixture.plans;
  const before = await read('plans');
  await page.locator('#policy-morning').getByRole('link', { name: /^不合格/ }).click();
  const modal = page.locator('#modal');
  await modal.waitFor();
  await page.keyboard.press('Escape');
  await modal.waitFor({ state: 'hidden' });
  const original = page.url();
  const choose = id => page.locator('#plan-' + id).click();
  await page.route('**/api/testing/plan-ids', route => route.fulfill({ json: { id: 'TP-99' } }));
  await page.locator('#new').click();
  await page.locator('#name').fill('入力中');
  await choose(second.id);
  await button(modal, '戻る').click();
  assert.equal(await page.locator('#name').inputValue(), '入力中');
  assert.equal(page.url(), original);
  await page.locator('#cancel-create').click();
  await button(modal, '破棄する').click();

  // 競合後の再取得を失敗させ、次に同じ計画を選んだときも取得が必要な状態を作る。
  const endpoint = '**/api/testing/plans';
  const failOnce = () => page.route(endpoint, route => route.fulfill({
    status: 503, json: { error: 'store_unavailable' },
  }), { times: 1 });
  await page.locator('#edit-plan').click();
  await page.locator('#version').fill('3.0.0');
  await page.route(endpoint, route => route.fulfill({
    status: 409, json: { error: 'plan_conflict', current: first },
  }), { times: 1 });
  await button(page.locator('#edit-basic'), '保存').click();
  await page.locator('#discard-reload').waitFor();
  await failOnce();
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#discard-reload').click();
  const error = text(page, '最新の計画を取得できませんでした。');
  await error.waitFor();
  assert.equal(page.url(), original);
  await choose(second.id);
  const switched = page.url();
  assert.equal(new URL(switched).searchParams.get('plan'), second.id);
  await failOnce();
  await choose(first.id);
  await error.waitFor();
  assert.equal(page.url(), switched);
  assert.equal(await page.locator('#plan-title').innerText(), second.name);
  await page.locator('#retry').click();
  await page.locator('#plan-title:focus').waitFor();
  assert.equal(await page.locator('#plan-title').innerText(), first.name);
  assert.equal(new URL(page.url()).searchParams.get('plan'), first.id);
  assert.equal(await modal.isVisible(), false);
  assert.deepEqual(await read('plans'), before);
});

test('通常の一覧から点検し、実ケース1件の取消と復元を再読込後にも判定する', async t => {
  const { fixture, page, read } = await setup(t, 800);
  const [morning, draftPlan, change] = fixture.cases;
  await text(page, '不合格').waitFor();
  await text(page, '未実施').waitFor();
  await capture(page, 'after-12-product-coverage.jpg');
  const initial = await read('coverage');
  const [recorded] = fixture.plans;
  const result = page.locator('#policy-morning').getByRole('link', { name: /^不合格/ });
  await result.click();
  await text(page.locator('#modal'), '記録時の本文不明').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#failure-' + morning.id + '-windows:focus').waitFor({ state: 'attached' });
  await page.getByRole('heading', { name: recorded.name, exact: true }).waitFor();
  await page.getByRole('link', { name: '点検していた要求に戻る', exact: true }).click();
  await page.locator('[id="check-morning|batch=mixed,during=none"]:focus').waitFor();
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

test('要求と水準の変更後も記述を保持し、同番号の再確認だけで対応を戻す', async t => {
  const { page, read } = await setup(t, 800);
  const dialog = page.getByRole('dialog');
  const save = async () => {
    await button(dialog, '保存').click();
    await dialog.waitFor({ state: 'hidden' });
  };
  const before = (await read('coverage')).requirements[0];
  const words = model => model.mappings.map(item => [item.links[0].step, item.links[0].expected]);
  await button(page, '要求を編集').click();
  await dialog.getByLabel('仕様の参照先・版').fill(before.source + '。');
  await save();
  await page.reload();
  await text(page, '対応 0 / 3 組').waitFor();
  assert.deepEqual(words((await read('coverage')).requirements[0]), words(before));
  assert.equal(await page.locator('#cases .row header > .issue').filter({ hasText: /^要再確認$/ }).count(), 3);
  await capture(page, 'after-17-review-required.jpg');
  for (const key of ['morning', 'result', 'draft-plan']) {
    await button(page.locator('#policy-' + key), '対応を再確認').click();
    assert.ok(await dialog.getByLabel('この条件を確かめる期待結果の記述').inputValue());
    await dialog.getByLabel('同じ番号の手順と期待結果を使う').selectOption('1');
    await save();
  }
  await page.reload();
  await text(page, '対応 3 / 3 組').waitFor();

  await page.getByText(/^要因と水準 /).click();
  const during = page.locator('#factor-during');
  const result = during.locator('li').filter({hasText:'結果記録だけ増える'});
  await button(result, '水準を編集').click();
  await dialog.getByLabel('この条件で試す値').fill('結果記録だけ増える（見直し）');
  await save();
  await text(page, '対応 2 / 3 組').waitFor();
  await page.locator('#policy-result').getByText('要再確認', {exact:true}).waitFor();
  assert.deepEqual(words((await read('coverage')).requirements[0]), words(before));

  await button(result, '水準を編集').click();
  await dialog.getByRole('checkbox', {name:'仕様の確認が必要'}).check();
  await save();
  await page.reload();
  await text(page, '対応 2 / 2 組').waitFor();
  await text(page, '設計保留 1 組（点検件数の外）').waitFor();
  await page.locator('#policy-result').getByText('設計保留 1 組', {exact:true}).click();
  await page.locator('#policy-result').getByText('要再確認', {exact:true}).waitFor();
  assert.deepEqual(words((await read('coverage')).requirements[0]), words(before));
  await capture(page, 'after-18-review-scoped.jpg');
});

test('長文300件があっても通常画面の要求名変更が再読込後に残り、古い差分と過大入力を拒む', async t => {
  const { page, fixture, read } = await setup(t, 800, { withLargeDesign: true });
  const initial = await read('coverage');
  const large = initial.requirements.find(item => item.id === 'R-LARGE');
  assert.equal(large.mappings.length, 300);
  assert.ok(Buffer.byteLength(JSON.stringify(large)) > 262144);
  await page.getByRole('link', {name:/^R-LARGE/}).click();
  await button(page, '要求を編集').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('利用者が達成したいこと').fill('長文300件の要求名を変更');
  const request = page.waitForRequest(req => req.method() === 'PUT' && req.url().endsWith('/api/testing/coverage'));
  await button(dialog, '保存').click();
  assert.ok(Buffer.byteLength((await request).postData()) < 10000);
  await dialog.waitFor({state:'hidden'});
  await page.reload();
  await page.getByRole('heading', { name:'R-LARGE 長文300件の要求名を変更', exact:true }).waitFor();
  const after = (await read('coverage')).requirements.find(item => item.id === 'R-LARGE');
  assert.deepEqual(after.mappings, large.mappings);
  const headers = { 'x-test-client': '1', origin: fixture.url };
  const endpoint = fixture.url + '/api/testing/coverage';
  const { mappings, ...analysis } = large;
  const stale = await page.request.put(endpoint, { headers,
    data: { revision: initial.revision, change: { kind: 'analysis', analysis: { ...analysis, title:'古い画面' } } } });
  assert.equal(stale.status(), 409);
  const oversize = await page.request.put(endpoint, { headers,
    data: { revision: initial.revision + 1, change: { kind:'analysis', analysis: { ...analysis, source: '過大'.repeat(50000) } } } });
  assert.equal(oversize.status(), 413);
  assert.deepEqual((await read('coverage')).requirements.find(item => item.id === 'R-LARGE'), after);
});

test('新規ケースの入口は一度だけ採番し、取込履歴はJSが使える状態まで操作を待つ', async t => {
  const { page, fixture, read } = await setup(t, 800);
  let ids = 0;
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/api/testing/case-ids')) ids++;
  });
  await page.locator('#policy-result').getByRole('link', {name:'新しいケースを書く',exact:true}).click();
  await page.locator('input[name=id]').filter({visible:true}).waitFor();
  assert.equal(ids, 1);
  assert.equal(new URL(page.url()).searchParams.get('new'), null);
  await page.reload();
  const back = page.getByRole('link', { name:'点検していた要求に戻る',exact:true });
  await back.waitFor();
  assert.equal(await back.innerText(), '点検していた要求に戻る');
  assert.equal(await page.locator('input[name=id]').filter({visible:true}).count(), 0);
  assert.equal(ids, 1);
  assert.equal((await read('cases')).cases.length, 3);

  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/testing/case-import-view.mjs', async route => { await gate; await route.continue(); });
  await page.goto(fixture.url + '/testing/import.html', { waitUntil:'commit' });
  const history = button(page, '取込履歴');
  await history.waitFor();
  try { assert.equal(await history.isDisabled(), true); } finally { release(); }
  await history.click();
  await page.locator('#import-heading-2').waitFor();
});

test('実ケースの本文を編集し、短い部分一致・別番号・変更前の対応が残らないことを点検する', async t => {
  const { page, fixture, read } = await setup(t, 800);
  const testCase = fixture.cases[2];
  const group = page.locator('#policy-result');
  const dialog = page.getByRole('dialog');
  const editCase = async (step, expected) => {
    await group.getByRole('link', { name: testCase.id + ' ' + testCase.title, exact:true }).click();
    await page.getByRole('heading', { name:testCase.id+'を編集',exact:true }).waitFor();
    await page.locator('textarea[name=steps]').fill(step);
    await page.locator('textarea[name=expected]').fill(expected);
    await button(page, '保存').click();
    await text(page, testCase.id + 'を保存しました').waitFor();
    await page.getByRole('link', { name:'点検していた要求に戻る',exact:true }).click();
  };
  const saveMapping = async (action, fill) => {
    await button(group, action).click();
    await fill();
    await button(dialog, '保存').click();
    await dialog.waitFor({state:'hidden'});
  };
  const expected2 = '2. ケースを一覧で読み直せる。';
  const following = '\n2. ケース一覧を開く。';
  await editCase(testCase.steps + following, testCase.expected + '\n' + expected2);
  await text(group, '要再確認').waitFor();
  await saveMapping('対応を再確認', async () => {
    await dialog.getByLabel('この条件を確かめる手順の記述').fill('1');
    await dialog.getByLabel('この条件を確かめる期待結果の記述').fill('る');
  });
  await text(group, '手順不足').waitFor();
  await saveMapping('対応を編集', async () => {
    await dialog.getByLabel('この条件を確かめる手順の記述').fill(testCase.steps);
    await dialog.getByLabel('この条件を確かめる期待結果の記述').fill(expected2);
  });
  await text(group, '同じ番号の期待結果を要確認').waitFor();
  await saveMapping('対応を編集', () => dialog.getByLabel('同じ番号の手順と期待結果を使う').selectOption('1'));
  await text(page, '対応 3 / 3 組').waitFor();
  const opposite = testCase.expected.replace('ケースが残る。','ケースが残ることはない。');
  assert.notEqual(opposite, testCase.expected);
  await editCase(testCase.steps + following, opposite + '\n' + expected2);
  await page.reload();
  await text(group, '要再確認').waitFor();
  await text(page, '対応 2 / 3 組').waitFor();
  const model = (await read('coverage')).requirements[0];
  assert.equal(model.mappings.find(item => item.key.startsWith('result|')).links[0].expected, testCase.expected);
});

test('Webの新規登録が会員では成立しても、制約追加後のゲスト用ケースは要再確認になる', async t => {
  const { page, fixture, read } = await setup(t, 800);
  const initial = await read('coverage');
  const headers = { 'x-test-client': '1', origin: fixture.url };
  const reserved = await page.request.post(fixture.url + '/api/testing/case-ids', { headers, data: {} });
  assert.equal(reserved.status(), 201);
  const { id } = await reserved.json();
  const registered = await page.request.put(fixture.url + '/api/testing/cases', { headers, data: {
    requestId: 'guest-web-case', revision: null, values: {
      id, title: 'ゲストとしてWebから新規登録する', status: 'Active',
      preconditions: 'ゲストとして登録画面を開く。', steps: '1. 新規登録を送信する。',
      expected: '1. 登録の完了画面が表示される。',
    },
  } });
  assert.equal(registered.status(), 200);
  const guest = await registered.json();
  const level = (id, name) => ({ id, name, pending: false });
  const registration = {
    id: 'R-WEB', title: 'Webから登録する', source: '登録の仕様', outcome: '登録を完了できる。',
    reviewedBy: '確認者', openQuestions: '', constraints: [],
    factors: [
      { id: 'channel', name: '登録経路', levels: [level('web','Web')] },
      { id: 'action', name: '操作', levels: [level('new','新規登録')] },
      { id: 'actor', name: '利用者', levels: [level('guest','ゲスト'), level('member','会員')] },
    ],
    policies: [{
      id: 'register', name: '登録経路と操作', method: 'pairwise', reason: '登録操作を確認する。',
      observation: guest.expected, risk: '', factors: ['channel','action'], values: {}, samples: [],
    }],
    mappings: [{ key: 'register|action=new,channel=web', decision: 'mapped',
      links: [{ caseId: id, step: guest.steps, expected: guest.expected, reviewedRevision: guest.revision }] }],
  };
  const seeded = await page.request.put(fixture.url + '/api/testing/coverage', { headers, data: {
    revision: initial.revision, requirements: [...initial.requirements, registration],
  } });
  assert.equal(seeded.status(), 200);
  await page.reload();
  await page.getByRole('link', { name: 'R-WEB Webから登録する', exact: true }).click();
  const cases = page.locator('#cases > header');
  await text(cases, '対応 1 / 1 組').waitFor();
  await page.getByText(/^成立しない組 /).click();
  await button(page, '制約を追加').click();
  const modal = page.getByRole('dialog');
  await modal.getByLabel('利用者').selectOption('guest');
  await modal.getByLabel('この組が仕様上成立しない理由').fill('ゲストは登録できない。');
  await button(modal, '保存').click();
  await modal.waitFor({ state: 'hidden' });

  await page.reload();
  await text(cases, '対応 0 / 1 組').waitFor();
  const pair = page.locator('#policy-register');
  await text(pair, '登録経路＝Web ／ 操作＝新規登録').waitFor();
  await text(pair, '要再確認').waitFor();
  const saved = await read('coverage');
  const prior = registration.mappings[0].links[0];
  assert.deepEqual(saved.requirements.at(-1).mappings[0].links[0], { ...prior, requiresReview: true });
  assert.deepEqual(saved.requirements.slice(0, -1), initial.requirements);
  assert.equal(saved.cases.find(item => item.id === id).preconditions, guest.preconditions);
  await capture(page, 'constraint-guest-after.jpg');
  await button(pair, '対応を再確認').click();
  assert.equal(await modal.getByLabel('この条件を確かめる手順の記述').inputValue(), prior.step);
  assert.equal(await modal.getByLabel('この条件を確かめる期待結果の記述').inputValue(), prior.expected);
  await page.keyboard.press('Escape');
  await modal.waitFor({ state: 'hidden' });
});

test('通常の結果から選んだ要求と組に進み、旧本文と本文不明を現行の結果から分ける', async t => {
  const fixture = await startResultContextFixture();
  t.after(() => fixture.close());
  const modulePath = process.env.PLAYWRIGHT_MODULE;
  const { chromium } = await import(modulePath ? pathToFileURL(resolve(modulePath)).href : 'playwright');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 800, height: 900 }, colorScheme: 'light' });
  await context.route('**/*', route => route.request().url().startsWith(fixture.url + '/')
    ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(7000);
  const resultScreens = process.env.RESULT_CONTEXT_SCREEN_DIR;
  const screenshot = async name => {
    if (resultScreens) await page.screenshot({ path: join(resultScreens, name), type: 'jpeg', quality: 65 });
  };

  const plansHome = fixture.url + '/testing/plans.html';
  await page.goto(plansHome);
  await page.locator('#plan-' + fixture.earlier.id).click();
  assert.equal(await page.getByRole('link', { name: '点検していた要求に戻る' }).count(), 0);
  await page.getByRole('button', { name: /不合格.*記録を見る/ }).click();
  const modal = page.locator('#modal');
  const related = modal.locator('.related-requirements a');
  await related.nth(1).waitFor();
  assert.deepEqual((await related.allInnerTexts()).map(item => item.match(/R-\d+/)[0]), ['R-01', 'R-03']);
  await modal.locator('.record-body summary').press('Enter');
  await text(modal, '1. AとBは取り消されない。\n2. 下書き計画にCが残る。').waitFor();
  await screenshot('after-01-result-requests.jpg');
  const target = related.filter({ hasText: 'R-03' });
  await target.press('Enter');
  const req = page.locator('#requirement-title');
  await req.filter({ hasText: 'R-03' }).waitFor();
  const row = page.locator('[id="check-scenario|condition=example"]');
  await row.and(page.locator(':focus')).waitFor();
  await text(row, '取消前の条件＝実施条件がない別計画にCを追加').waitFor();

  async function checkGroups() {
    const listAfter = label => text(row, label).locator('xpath=following-sibling::ul[1]');
    const current = listAfter('実施結果');
    const previous = listAfter('旧本文の結果・実施予定');
    const unknown = listAfter('記録時の本文不明');
    await text(current, '合格').waitFor();
    await text(previous, '不合格').waitFor();
    await text(previous, '未実施').waitFor();
    await text(unknown, '不合格').waitFor();
    assert.equal(await current.locator('li').count(), 1);
    assert.equal(await previous.locator('li').count(), 2);
    assert.equal(await unknown.locator('li').count(), 1);
    assert.match(await current.innerText(), /12月15日の取消確認/);
    assert.match(await previous.innerText(), /12月10日の取消確認/);
    assert.match(await unknown.innerText(), /引継ぎデータの取消確認/);
  }
  await checkGroups();
  await page.reload();
  await row.and(page.locator(':focus')).waitFor();
  await checkGroups();
  await screenshot('after-02-result-body-groups.jpg');
  await page.setViewportSize({ width: 390, height: 900 });
  await page.reload();
  await row.and(page.locator(':focus')).waitFor();
  await checkGroups();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await screenshot('after-03-result-body-narrow.jpg');

  const homeLink = page.getByRole('link', { name: '点検していた要求に戻る' });
  const backToRow = async id => {
    await page.keyboard.press('Escape');
    await page.locator('#' + id + ':focus').waitFor({ state: 'attached' });
    await homeLink.click();
    await row.and(page.locator(':focus')).waitFor();
  };
  const readPlans = async () => {
    const response = await page.request.get(fixture.url + '/api/testing/plans', { headers: { 'x-test-client': '1' } });
    assert.equal(response.status(), 200);
    return response.json();
  };
  const before = await readPlans();
  const writes = [];
  page.on('request', request => {
    if (request.method() !== 'GET') writes.push(request.url());
  });
  const earlier = row.getByRole('link', { name: /^不合格/ }).filter({ hasText: 'Windows' }).and(
    row.locator('a[href*="plan=' + fixture.earlier.id + '&"]'));
  await earlier.press('Enter');
  await text(modal, '旧本文での結果').waitFor();
  await modal.locator('.record-body summary').press('Enter');
  await text(modal, '1. AとBは取り消されない。\n2. 下書き計画にCが残る。').waitFor();
  await related.nth(1).waitFor();
  await backToRow('failure-' + fixture.current.id + '-windows');

  const pending = row.getByRole('link', { name: /^未実施/ });
  const href = await pending.getAttribute('href');
  await pending.press('Enter');
  await modal.locator('#run-performer').waitFor();
  assert.match(await modal.innerText(), /macOS 15/);
  assert.match(await modal.innerText(), /AとBは取り消されない/);
  await backToRow('run-' + fixture.current.id + '-mac');
  await row.getByRole('link', { name: /^合格/ }).press('Enter');
  await text(modal, '現行本文と一致').waitFor();
  await backToRow('result-' + fixture.current.id + '-windows');

  // 初回の取得失敗後も、点検で選んだ結果を開く。消えた条件は別の記録で代替しない。
  const endpoint = '**/api/testing/plans';
  const recordedHref = await earlier.getAttribute('href');
  for (const action of ['#retry', '#discard-reload']) {
    const recover = async path => {
      await page.route(endpoint, route => route.fulfill({ status: 503, json: { error: 'store_unavailable' } }), { times: 1 });
      await page.goto(fixture.url + path);
      if (action === '#discard-reload') page.once('dialog', dialog => dialog.accept());
      await page.locator(action).click();
    };
    await recover(recordedHref);
    await text(modal, '旧本文での結果').waitFor();
    await backToRow('failure-' + fixture.current.id + '-windows');
    await recover(href);
    await modal.locator('#run-performer').waitFor();
    assert.match(await modal.innerText(), /macOS 15/);
    await backToRow('run-' + fixture.current.id + '-mac');
    await page.route(endpoint, async route => {
      const data = structuredClone(before);
      const plan = data.plans.find(item => item.id === fixture.earlier.id);
      plan.conditions = plan.conditions.filter(env => env.id !== 'mac');
      plan.results = plan.results.filter(unit => unit.envId !== 'mac');
      await route.fulfill({ json: data });
    }, { times: 1 });
    await recover(href);
    await page.locator('#notice').filter({ hasText: '見つかりません' }).waitFor();
    await page.locator('#failure-' + fixture.current.id + '-windows').waitFor();
    assert.equal(await page.locator('dialog[open]').count(), 0);
    await homeLink.click();
    await row.and(page.locator(':focus')).waitFor();
  }
  assert.deepEqual(writes, []);
  assert.deepEqual(await readPlans(), before);

  let lastPlan = fixture.earlier;
  const switchPlan = async plan => {
    await page.goto(plansHome);
    await page.locator('#plan-title:focus').waitFor();
    assert.equal(await page.locator('#plan-title').innerText(), lastPlan.name);
    await button(page, '一覧を開く').click();
    await page.locator('#plan-' + plan.id).click();
    await page.locator('#plan-title:focus').waitFor();
    assert.equal(await page.locator('#plan-title').innerText(), plan.name);
    lastPlan = plan;
  };
  await switchPlan(fixture.legacy);
  await page.getByRole('button', { name: /不合格.*記録を見る/ }).click();
  await text(modal, '記録時の本文不明').waitFor();
  assert.equal(await modal.locator('.record-body').count(), 0);
  await related.nth(1).waitFor();
  await screenshot('after-04-result-legacy.jpg');

  const api = fixture.url + '/api/testing/coverage';
  const loaded = await page.request.get(api, { headers: { 'x-test-client': '1' } });
  const design = await loaded.json();
  const [first, other, third] = design.requirements;
  const second = {
    ...first,
    policies: [...first.policies, { ...first.policies[0], id: 'second', name: '別の下書き計画での利用を残す',
      observation: fixture.current.expected.split('\n')[1] }],
    mappings: [...first.mappings, { ...third.mappings[0], key: 'second|condition=example' }],
  };
  const levels = Array.from({ length: 30 }, (_, i) => ({ id: 'v' + i, name: '水準' + i, pending: false }));
  const paged = {
    ...design.requirements[0], id: 'R-PAGED', title: '25件を超える点検の架空データ',
    factors: [
      { id: 'a', name: '要因A', levels },
      { id: 'b', name: '要因B', levels: [{ id: 'fixed', name: '固定', pending: false }] },
    ],
    policies: [{ ...design.requirements[0].policies[0], method: 'pairwise', factors: ['a', 'b'], values: {} }],
    mappings: [{ ...design.requirements[0].mappings[0], key: 'scenario|a=v29,b=fixed' }],
  };
  const response = await page.request.put(api, {
    headers: { 'x-test-client': '1', origin: fixture.url },
    data: { revision: design.revision, requirements: [second, other, third, paged] },
  });
  assert.equal(response.ok(), true);
  await button(modal, '閉じる').click();
  const showEarlier = async () => {
    await switchPlan(fixture.earlier);
    await page.getByRole('button', { name: /不合格.*記録を見る/ }).click();
  };
  const linksToFirst = related.filter({ hasText: 'R-01' });
  await showEarlier();
  await linksToFirst.nth(1).waitFor();
  assert.notEqual(await linksToFirst.nth(0).innerText(), await linksToFirst.nth(1).innerText());
  for (const [label, key, expected] of [
    ['必須のシナリオ · 手順 1', 'scenario', '1. 午前のA・Bが同じケースIDで残る。'],
    ['別の下書き計画での利用を残す · 手順 2', 'second', '2. 下書き計画にCが同じケースIDで残る。'],
  ]) {
    await linksToFirst.filter({ hasText: label }).press('Enter');
    const chosen = page.locator('[id="check-' + key + '|condition=example"]');
    await chosen.and(page.locator(':focus')).waitFor();
    await chosen.locator('details[data-key^=evidence] summary').click();
    await text(chosen, '期待結果　' + expected).waitFor();
    await showEarlier();
  }
  await related.filter({ hasText: 'R-PAGED' }).press('Enter');
  const last = page.locator('[id="check-scenario|a=v29,b=fixed"]');
  await last.and(page.locator(':focus')).waitFor();
  await text(last, '要因A＝水準29 ／ 要因B＝固定').waitFor();
  assert.deepEqual(errors, []);
});


test('[CI-20-2] 非表示ケースから1件だけの取込履歴を開き、対象を復元する', async t => {
  const { fixture, page, read } = await setup(t, 800, { withSingleImport: true });
  const hiddenCase = fixture.cases[2];
  const importPage = await page.context().newPage();
  await importPage.goto(fixture.url + home);
  await button(importPage, '一括取込').click();
  await button(importPage, '取込履歴').click();
  await importPage.locator('#import-heading-1').waitFor();
  assert.equal(await importPage.locator('[id^="import-heading-"]').count(), 1);
  await button(importPage, 'この取込を取り消す').click();
  await button(importPage, '取り消す').click();
  await text(importPage, '1件を取り消しました').waitFor();
  await page.reload();
  await text(page, '取込の取り消しで非表示').waitFor();
  await page.getByRole('link', { name: 'このケースの取込履歴を開く', exact: true }).click();
  const heading = page.locator('#import-heading-1');
  await heading.waitFor();
  assert.equal(await page.locator('[id^="import-heading-"]').count(), 1);
  await button(heading.locator('..'), '取り消したケースを戻す').click();
  await button(page, 'ケースを戻す').click();
  await text(page, '1件を一覧に戻しました').waitFor();
  assert.ok((await read('coverage')).cases.some(testCase => testCase.id === hiddenCase.id));
  await importPage.close();
});
