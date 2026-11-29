import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createProgressServer } from '../server.mjs';
import { TestStore } from '../server/test-store.mjs';
import { proposal, save, seedCase } from './support/test-plan-fixture.mjs';

const pending = '1.4.1';
const competing = '1.4.2';
const layouts = [
  { id: 'narrow', width: 390 },
  { id: 'wide', width: 1100 },
];
const sequences = [
  { id: 'before-save', title: '保存前の失敗から再試行', interruption: 'before', otherSave: null },
  { id: 'after-save', title: '保存後の応答断から再試行', interruption: 'after', otherSave: null },
  { id: 'conflict', title: '別画面が先に保存して競合', interruption: null, otherSave: 'before-submit' },
  { id: 'retry-conflict', title: '保存失敗のあと別画面が保存し、再試行で競合', interruption: 'before', otherSave: 'before-retry' },
  { id: 'reload-discard', title: '競合後に再取得が失敗し、もう一度破棄して再取得', otherSave: 'before-submit', reloadRecovery: 'discard' },
  { id: 'reload-retry', title: '競合後に再取得が失敗し、再試行で取得', otherSave: 'before-submit', reloadRecovery: 'retry' },
  { id: 'reload-refresh', title: '競合後に上部の再取得も失敗し、再試行で取得', otherSave: 'before-submit', reloadRecovery: 'refresh' },
  { id: 'reload-select', title: '競合後に再取得が失敗し、別の計画を経由して選び直す', otherSave: 'before-submit', reloadRecovery: 'select' },
];

let browser;
let traceDir;

before(async () => {
  const modulePath = process.env.PLAYWRIGHT_MODULE;
  const { chromium } = await import(modulePath ? pathToFileURL(path.resolve(modulePath)).href : 'playwright');
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  if (process.env.QA_ARTIFACT_DIR) {
    const root = path.resolve(process.env.QA_ARTIFACT_DIR);
    await mkdir(root, { recursive: true });
    traceDir = await mkdtemp(path.join(root, 'test-plan-'));
  }
});

after(async () => browser?.close());

async function setup(t, sequence, layout) {
  const dir = await mkdtemp(path.join(tmpdir(), 'progress-board-plan-qa-'));
  const testDataDir = path.join(dir, 'testing');
  const contexts = [];
  let server;
  t.after(async () => {
    try {
      for (const { context, trace } of contexts) {
        try {
          if (trace) await context.tracing.stop({ path: trace });
        } finally {
          await context.close();
        }
      }
    } finally {
      try {
        if (server?.listening) await new Promise(resolve => server.close(resolve));
        await server?.bugClosed;
      } finally {
        assert.equal(path.dirname(path.resolve(dir)), path.resolve(tmpdir()));
        assert.ok(path.basename(dir).startsWith('progress-board-plan-qa-'));
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  const store = new TestStore(testDataDir);
  let plan, anotherPlan;
  try {
    const cases = [seedCase(store)];
    plan = save(store, proposal(store, cases));
    if (sequence.reloadRecovery === 'select') {
      anotherPlan = save(store, { ...proposal(store, cases), name: '通知の確認' });
    }
  } finally {
    store.close();
  }
  server = createProgressServer({ repositories: [], testDataDir, dataDir: path.join(dir, 'bugs') });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/testing/plans.html';
  const filename = sequence.id + '-' + layout.id;
  const errors = [];

  async function openPage(role, width) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const trace = traceDir && path.join(traceDir, filename + '-' + role + '.zip');
    contexts.push({ context, trace });
    if (trace) await context.tracing.start({ screenshots: true, snapshots: true });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => errors.push(role + ': ' + error.message));
    await page.goto(url);
    return page;
  }

  const editor = await openPage('editor', layout.width);
  const other = await openPage('other', 1100);
  return { editor, other, plan, anotherPlan, errors };
}

async function showPlanList(page) {
  const toggle = page.locator('#toggle');
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
}

async function failNextReload(page) {
  await page.route('**/api/testing/plans', route =>
    route.fulfill({ status: 503, json: { error: 'store_unavailable' } }), { times: 1 });
}

async function selectPlan(page, id) {
  await showPlanList(page);
  await page.locator('#plan-' + id).click();
  await page.locator('#plan-title').waitFor();
}

async function editVersion(page, id, version) {
  await selectPlan(page, id);
  await page.locator('#edit-plan').click();
  await page.locator('#version').fill(version);
}

async function clickSave(page) {
  await page.locator('#edit-basic').getByRole('button', { name: '保存', exact: true }).click();
}

async function checkSaved(page, id, version) {
  await page.reload();
  await selectPlan(page, id);
  await page.locator('#edit-plan').click();
  assert.equal(await page.locator('#version').inputValue(), version, '再読込み後の対象バージョン');
}

async function interruptFirstSave(page, mode) {
  let firstSave = true;
  await page.route('**/api/testing/plans', async route => {
    if (!firstSave || route.request().method() !== 'PUT') return route.continue();
    firstSave = false;
    if (mode === 'before') {
      await route.fulfill({ status: 503, json: { error: 'store_unavailable' } });
      return;
    }

    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    // 保存を確定させてから、ブラウザーに応答を渡さず切断する。
    await route.abort('connectionreset');
  });
}

async function saveOther(page, id) {
  await editVersion(page, id, competing);
  await clickSave(page);
  await page.locator('#edit-basic').waitFor({ state: 'hidden' });
}

async function reloadAfterDiscard(page, discard, status) {
  const loaded = page.waitForResponse(response =>
    response.url().endsWith('/api/testing/plans') && response.request().method() === 'GET' && response.status() === status);
  page.once('dialog', dialog => dialog.accept());
  await discard.click();
  await loaded;
  await page.locator('#app[aria-busy="false"]').waitFor();
}

for (const { id, width } of layouts) {
  for (const sequence of sequences) {
    test(sequence.title + ' (' + width + 'px)', { timeout: 30000 }, async t => {
      const { editor, other, plan, anotherPlan, errors } = await setup(t, sequence, { id, width });
      await editVersion(editor, plan.id, pending);
      if (sequence.otherSave === 'before-submit') await saveOther(other, plan.id);
      if (sequence.interruption) await interruptFirstSave(editor, sequence.interruption);
      await clickSave(editor);

      if (sequence.interruption) {
        const message = sequence.interruption === 'before' ? '保存先を利用できません' : 'サーバーから応答を受け取れませんでした';
        await editor.getByText(message, { exact: false }).waitFor();
        assert.equal(await editor.locator('#version').inputValue(), pending, '通信失敗後の編集値');
        if (sequence.otherSave === 'before-retry') await saveOther(other, plan.id);
        await editor.getByRole('button', { name: '再試行', exact: true }).click();
      }

      if (sequence.otherSave) {
        await editor.getByText('別の変更が保存されています。', { exact: false }).waitFor();
        assert.equal(await editor.locator('#version').inputValue(), pending, '競合後の編集値');
        await editor.getByText('保存済みの内容（入力は保持しています）', { exact: true }).click();
        assert.ok((await editor.locator('.global-error pre').innerText()).includes(competing), '競合時に比較できる保存済みの版');

        const discard = editor.getByRole('button', { name: '入力を破棄して再取得', exact: true });
        editor.once('dialog', dialog => dialog.dismiss());
        await discard.click();
        assert.equal(await editor.locator('#version').inputValue(), pending, '破棄の確認を取り消したあとの編集値');

        if (sequence.reloadRecovery) {
          await failNextReload(editor);
          await reloadAfterDiscard(editor, discard, 503);
          const message = editor.locator('#app .global-error p');
          assert.equal(await message.innerText(), '最新の計画を取得できませんでした。');
          assert.equal(await editor.locator('#plan-title').count(), 0, '取得が失敗したときは古い詳細を開かない');
          await showPlanList(editor);
          assert.ok(await editor.locator('#plan-' + plan.id).isVisible(), '取得に失敗しても計画が一覧に残る');
          assert.equal(await editor.locator('.plan-row').count(), anotherPlan ? 2 : 1, '取得失敗後の計画件数');
        }

        if (sequence.reloadRecovery === 'refresh') {
          await failNextReload(editor);
          await editor.locator('#refresh').click();
          await editor.locator('#app[aria-busy="false"]').waitFor();
          assert.equal(await editor.locator('#app .global-error p').innerText(), '最新の計画を取得できませんでした。');
          assert.equal(await editor.locator('#plan-title').count(), 0, '上部の再取得に失敗しても古い詳細を開かない');
        }

        if (sequence.reloadRecovery === 'select') {
          await selectPlan(editor, anotherPlan.id);
          assert.equal(await editor.locator('#plan-title').innerText(), anotherPlan.name);
          await showPlanList(editor);
          await failNextReload(editor);
          await editor.locator('#plan-' + plan.id).click();
          await editor.locator('#app[aria-busy="false"]').waitFor();
          assert.equal(await editor.locator('#app .global-error p').innerText(), '最新の計画を取得できませんでした。');
          assert.equal(await editor.locator('#plan-title').innerText(), anotherPlan.name, '対象計画の取得に失敗しても古い詳細を開かない');

          const reserved = editor.waitForResponse(response => response.url().endsWith('/api/testing/plan-ids'));
          await editor.locator('#new').click();
          assert.equal((await reserved).status(), 201, '新しい計画を作成できる');
          await editor.locator('#basics #name').fill('破棄する計画');
          await showPlanList(editor);
          await failNextReload(editor);
          await editor.locator('#plan-' + plan.id).click();
          await editor.getByRole('button', { name: '破棄する', exact: true }).click();
          await editor.locator('#app[aria-busy="false"]').waitFor();
          assert.equal(await editor.locator('#app .global-error p').innerText(), '最新の計画を取得できませんでした。');
          assert.equal(await editor.locator('#basics').count(), 0, '破棄した作成画面に戻らない');
          await editor.locator('#plan-' + plan.id).click();
          await editor.locator('#app[aria-busy="false"]').waitFor();
        } else if (sequence.reloadRecovery === 'retry' || sequence.reloadRecovery === 'refresh') {
          await editor.getByRole('button', { name: '再試行', exact: true }).click();
          await editor.locator('#app[aria-busy="false"]').waitFor();
        } else {
          await reloadAfterDiscard(editor, discard, 200);
        }
        assert.equal(await editor.locator('#modal').isVisible(), false, '破棄後は編集を閉じる');
        const detail = editor.locator('#plan-title');
        const selectedPlan = await detail.count() ? await detail.innerText() : null;

        await t.test('競合後の再取得で同じ計画の最新版へ戻る', async () => {
          assert.equal(selectedPlan, plan.name, '再取得の直後に開いている計画');
          const header = editor.locator('.panel-head');
          await header.getByText(plan.id + ' · v' + competing, { exact: true }).waitFor();
          await editor.locator('#plan-title:focus').waitFor();
        });

        await checkSaved(editor, plan.id, competing);
      } else {
        await editor.locator('#edit-basic').waitFor({ state: 'hidden' });
        await checkSaved(editor, plan.id, pending);
      }
      assert.deepEqual(errors, [], '画面のJavaScriptエラー');
    });
  }
}
