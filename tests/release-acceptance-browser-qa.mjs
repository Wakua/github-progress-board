import assert from 'node:assert/strict';
import { join } from 'node:path';
import { startReleaseAcceptanceReview } from './release-acceptance-review-server.mjs';
import { issueUrl, releaseAcceptanceSnapshot, releaseUrl } from './release-acceptance-fixture.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { server, base } = process.env.QA_ACCEPTANCE_BASE_URL ? {base:process.env.QA_ACCEPTANCE_BASE_URL} : await startReleaseAcceptanceReview();
let browser;
try {
  browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
  const page = await browser.newPage({viewport:{width:800,height:800}});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://github.com/example/gantt-sample/issues/**', route =>
    route.fulfill({contentType:'text/plain;charset=utf-8',body:'架空の要求Issue ' + route.request().url()}));

  const list = page.locator('.release-list');
  const row = title => list.getByRole('button',{name:title+'の詳細',exact:true}).locator('..');
  const changed = row('予約変更'), published = row('予約の確認'), unversioned = row('公開版未記録の計画');
  const done = row('予約の再試行'), previous = row('旧版の予約変更');
  const openPending = async (release, count) => {
    const summary = release.locator('summary');
    await summary.waitFor();
    assert.equal(await summary.innerText(), '受入待ち ' + count + '件');
    await summary.press('Enter');
    await release.locator('li').first().waitFor();
  };
  const verifyLinks = async (release, numbers) => {
    const links = release.locator('details li a');
    assert.deepEqual(await links.evaluateAll(elements=>elements.map(element=>element.href)), numbers.map(issueUrl));
  };
  const save = async (locator, file) => {
    if (process.env.QA_SCREEN_DIR) await locator.screenshot({
      path:join(process.env.QA_SCREEN_DIR,file),type:'jpeg',quality:60
    });
  };

  await page.goto(base + '/qa-review');
  await changed.waitFor();
  assert.equal(await changed.getByRole('link',{name:'v0.11.0 公開済み'}).getAttribute('href'),releaseUrl('v0.11.0'));
  assert.equal(await changed.locator('details').getAttribute('open'),null);
  assert.match(await changed.innerText(),/完了 4件/);
  assert.match(await changed.innerText(),/未完了 1件/);
  assert.equal(await unversioned.locator('details').count(),0);
  await save(list,'after-01-release-list.jpg');
  await openPending(done,1);
  await verifyLinks(done,[600]);
  await done.locator('summary').press('Enter');
  assert.match(await previous.innerText(),/作業0件/);
  await openPending(previous,1);
  await verifyLinks(previous,[211]);
  await previous.locator('summary').press('Enter');

  await openPending(changed,2);
  await verifyLinks(changed,[200,210]);
  await save(changed,'after-02-requirement-list.jpg');
  for (const number of [200,210]) {
    await changed.getByRole('link',{name:new RegExp('^#'+number+' ')}).click();
    await page.waitForURL(issueUrl(number));
    assert.match(await page.locator('body').innerText(),new RegExp('/issues/'+number+'$'));
    await page.goBack();
    await changed.waitFor();
    if (await changed.locator('details').getAttribute('open') === null) await openPending(changed,2);
  }

  await openPending(published,3);
  await verifyLinks(published,[58,173,240]);
  assert.match(await published.innerText(),/完了 4件/);
  await save(published,'after-03-closed-requirements.jpg');
  await page.getByRole('button',{name:'GitHubを再取得',exact:true}).click();
  await changed.getByText('受入待ち 1件',{exact:true}).waitFor();
  assert.notEqual(await changed.locator('details').getAttribute('open'),null);
  await verifyLinks(changed,[200]);
  await verifyLinks(published,[58,173,240]);
  await save(changed,'after-04-refreshed.jpg');

  await page.goto(base + '/qa-legacy');
  await changed.getByText('受入待ち未取得',{exact:true}).waitFor();
  await published.getByText('受入待ち未取得',{exact:true}).waitFor();
  assert.equal(await list.locator('details').count(),0);
  assert.match(await published.innerText(),/完了 4件/);
  await page.setViewportSize({width:320,height:620});
  const longTitle = 'CreateTestCaseFromCurrentReservationPlanAndConfirmChangesWereApplied';
  await page.route('**/api/github/refresh', route => {
    const snapshot = releaseAcceptanceSnapshot();
    snapshot.items.find(issue=>issue.number===200).title = longTitle;
    return route.fulfill({json:snapshot});
  });
  await page.goto(base + '/qa-review');
  await openPending(changed,2);
  const longLink = changed.getByRole('link',{name:'#200 '+longTitle,exact:true});
  await longLink.waitFor();
  await verifyLinks(changed,[200,210]);
  await changed.scrollIntoViewIfNeeded();
  await save(page,'after-05-long-requirement.jpg');
  const layout = await longLink.evaluate(link => ({
    viewport:document.documentElement.clientWidth,
    pageWidth:document.documentElement.scrollWidth,
    linkRight:link.getBoundingClientRect().right,
    linkLines:link.getClientRects().length
  }));
  assert.ok(layout.pageWidth <= layout.viewport && layout.linkRight <= layout.viewport && layout.linkLines > 1,
    JSON.stringify(layout));
  console.log('長い要求リンク: '+JSON.stringify(layout));
  const summary = changed.locator('summary');
  await summary.press('Enter');
  assert.equal(await changed.locator('details').getAttribute('open'),null);
  assert.ok(await summary.evaluate(element => element === document.activeElement));
  assert.deepEqual(errors,[]);
  console.log('リリース一覧で要求の重複除外、版の照合、Issueへの遷移、Closed 3件、再取得2→1、旧snapshotを確認した。');
} finally {
  await browser?.close();
  if (server) await new Promise(resolve=>server.close(resolve));
}
