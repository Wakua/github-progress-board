import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createProgressServer } from '../server.mjs';
import { BugStore } from '../server/bug-store.mjs';
import { TestStore } from '../server/test-store.mjs';
import { proposal, recordFixture, save, seedCase } from './support/test-plan-fixture.mjs';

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
    if (sequence.runPass) cases.push(seedCase(store, '予約を取り消す'));
    const setupPlan = proposal(store, cases);
    if(sequence.version)setupPlan.version=sequence.version;
    if (sequence.runPass) setupPlan.conditions.push({id:'ios',os:'iOS',version:'18',model:'iPhone'});
    if (!sequence.empty) plan = save(store, setupPlan);
    if (sequence.runPass) plan = save(store, {...plan, state:'In Progress'});
    if (sequence.seedDraft) seedCase(store, '予約の下書き', '予約', 'Draft');
    if (sequence.seedActive) seedCase(store, '予約を取り消す', '予約');
    if (sequence.seedPayment) seedCase(store, '支払いを確認する', '決済');
    if (sequence.reloadRecovery === 'select') {
      anotherPlan = save(store, { ...proposal(store, cases), name: '通知の確認' });
    }
  } finally {
    store.close();
  }
  const dataDir=path.join(dir,'bugs');
  const options={repositories:[],testDataDir,dataDir,githubRepository:null};
  if (sequence.report) {
    const bugs=new BugStore(dataDir,{initialize:true});
    const repository='qa-fixture/reservations';
    try {
      if (sequence.existing) {
        for (const number of [101,103]) {
          const report=bugs.createReport(bugs.sharedActor(),{body:'予約が表示されない',reportedVersion:'1.'+number,requestId:'existing-'+number,uploadIds:[]});
          bugs.db.prepare("UPDATE registration_queue SET state='registered',issue_number=?,repository=? WHERE report_id=?").run(number,repository,report.id);
        }
      }
    } finally { bugs.close(); }
    options.githubClient={repository,async findIssues(){return [];},
      async createIssue(title,body){return {number:1,title,body,labels:[],html_url:'https://github.com/'+repository+'/issues/1'};}};
    options.testBugRepository=repository;
  }
  server = createProgressServer(options);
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
  return { editor, other, plan, anotherPlan, errors, testDataDir };
}

function withStore(dir, action) {
 const store = new TestStore(dir);
 try { return action(store); } finally { store.close(); }
}

function editFirstCase(dir, patch) {
 withStore(dir, store => {
  const {revision,...values} = store.load().cases.find(item=>item.id==='TC-1');
  store.save({revision,values:{...values,...patch},requestId:crypto.randomUUID()});
 });
}

for (const layout of layouts) {
  test(layout.id + '：下書きの不足項目を計画から補い、取消・保存・再取得で既存結果を保つ', async t => {
    const {editor:page,plan,testDataDir,errors} = await setup(t,{id:'resume-draft',runPass:true,seedDraft:true},layout);
    const before = withStore(testDataDir,store=>store.recordPass({
      planId:plan.id,caseId:'TC-2',envId:'windows',performer:'QA',revision:plan.revision,requestId:'previous'
    }));
    editFirstCase(testDataDir,{status:'Draft',steps:'',expected:''});
    await page.reload();
    await page.locator('#plan-'+plan.id).click();
    const resume = page.locator('[data-resume-case="TC-1"]');
    await resume.waitFor();
    assert.equal(await page.locator('[data-resume-case]').count(),1);
    assert.match(await resume.locator('xpath=..').innerText(),/下書き.*手順・期待結果/);
    assert.equal(await page.locator('[data-run-case="TC-1"]').count(),0);
    const editor = page.locator('#plan-case-editor');
    const steps = editor.locator('[name=steps]');
    const expected = editor.locator('[name=expected]');
    await resume.press('Enter');
    await steps.waitFor();
    assert.equal(await editor.locator('[name=id]').inputValue(),'TC-1');
    assert.equal(await editor.locator('[name=status]').inputValue(),'Active');
    assert.ok(await steps.evaluate(field=>field===document.activeElement));
    await steps.fill('取消予定の入力');
    await page.keyboard.press('Escape');
    await editor.getByRole('button',{name:'破棄する',exact:true}).click();
    await page.locator('#plan-case-modal').waitFor({state:'hidden'});
    await page.locator('[data-resume-case="TC-1"]:focus').waitFor();
    assert.equal(withStore(testDataDir,s=>s.load().cases.find(c=>c.id==='TC-1').steps),'');
    await resume.click();
    await steps.fill('一覧を開く');
    const saveButton=editor.getByRole('button',{name:'保存',exact:true});
    await saveButton.click();
    assert.equal(await expected.getAttribute('aria-invalid'),'true');
    await expected.fill('予約が表示される');
    await saveButton.click();
    await page.locator('[data-run-case="TC-1"]:focus').waitFor();
    assert.equal(await resume.count(),0);
    assert.equal(await page.locator('[data-run-case="TC-1"]').count(),2);
    assert.equal(await page.locator('#plan-'+plan.id).getAttribute('aria-current'),'true');
    await page.locator('#refresh').click();
    await page.locator('#plan-title:focus').waitFor();
    await page.locator('#run-TC-1-windows').click();
    assert.match(await page.locator('#modal').innerText(),/一覧を開く[\s\S]*予約が表示される/);
    assert.deepEqual(withStore(testDataDir,s=>s.loadPlans().plans[0]),before);
    assert.deepEqual(errors,[]);
  });
}

test('下書きを開く途中に取得が失敗しても、再取得で別のケースを有効化しない', async t => {
  const {editor:page,plan,testDataDir,errors} = await setup(t,{id:'resume-stale',runPass:true,seedDraft:true},layouts[1]);
  editFirstCase(testDataDir,{status:'Draft',expected:''});
  await page.reload();
  await page.locator('#plan-'+plan.id).click();
  const resume=page.locator('[data-resume-case="TC-1"]');
  await resume.waitFor();
  assert.match(await resume.locator('xpath=..').innerText(),/下書き.*期待結果/);
  assert.doesNotMatch(await resume.locator('xpath=..').innerText(),/手順/);
  await page.route('**/api/testing/cases',route=>route.abort(),{times:1});
  await resume.click();
  const retry=page.locator('#plan-case-editor').getByRole('button',{name:'再取得',exact:true});
  await retry.waitFor();
  editFirstCase(testDataDir,{status:'Active',expected:'更新済み'});
  await retry.click();
  await page.locator('#run-TC-1-windows').waitFor();
  assert.equal(await page.locator('#plan-case-modal').isVisible(),false);
  assert.equal(withStore(testDataDir,s=>s.load().cases.find(c=>c.id==='TC-3').status),'Draft');
  assert.deepEqual(withStore(testDataDir,s=>s.loadPlans().plans[0]),plan);
  assert.deepEqual(errors,[]);
});

test('追加画面から計画内の下書きを有効化しても、計画の再取得を待たず入力に戻れる', async t => {
  const {editor:page,plan,testDataDir,errors} = await setup(t,{id:'resume-picker',runPass:true},layouts[1]);
  editFirstCase(testDataDir,{status:'Draft'});
  await page.reload();
  await page.locator('#plan-'+plan.id).click();
  await page.locator('#add-cases').click();
  await page.locator('#plan-activate-case').click();
  await page.locator('#plan-case-editor [data-id="TC-1"]').click();
  await page.locator('#plan-case-editor').getByRole('button',{name:'保存',exact:true}).click();
  await page.locator('#plan-case-modal').waitFor({state:'hidden'});
  await page.keyboard.press('Escape');
  await page.locator('#run-TC-1-windows').waitFor();
  assert.deepEqual(withStore(testDataDir,s=>s.loadPlans().plans[0]),plan);
  assert.deepEqual(errors,[]);
});

test('合格後にケースを編集しても別条件の画面は初回の内容を表示する', async t => {
 const {editor:page,plan,testDataDir,errors} = await setup(t,{id:'frozen',runPass:true},layouts[0]);
 await page.locator('#plan-'+plan.id).click();
 await page.locator('#run-TC-1-windows').click();
 await page.locator('#run-performer').fill('QA');
 await page.locator('#record-pass .primary').click();
 await page.locator('#modal').getByRole('heading',{name:'予約を取り消す'}).waitFor();
 editFirstCase(testDataDir,{title:'編集後',steps:'変更した手順',expected:'変更した結果'});
 await reloadSelectedPlan(page, plan);
 await page.locator('#run-TC-1-ios').click();
 const content = await page.locator('#modal').innerText();
 assert.match(content,/予約を確認[\s\S]*一覧を開く[\s\S]*登録した内容が見える/);
 assert.doesNotMatch(content,/変更した|編集後/);
 assert.deepEqual(errors,[]);
});

test('開始後に未確定のケースが下書きになったら初回の保存を拒否し、再読込後は実施できない', async t => {
 const {editor:page,plan,testDataDir,errors} = await setup(t,{id:'draft-case',runPass:true},layouts[1]);
 await page.locator('#plan-'+plan.id).click();
 await page.locator('#run-TC-1-windows').click();
 editFirstCase(testDataDir,{status:'Draft',steps:'',expected:''});
 await page.locator('#run-performer').fill('QA');
 const sent = page.waitForResponse(r=>r.url().endsWith('/plan-results/pass'));
 await page.locator('#record-pass .primary').click();
 assert.equal((await sent).status(),409);
 await page.reload();
 await page.locator('#plan-'+plan.id).click();
 assert.equal(await page.locator('[data-run-case="TC-1"]').count(),0);
 assert.ok(await page.locator('#run-TC-2-windows').isVisible());
 assert.deepEqual(withStore(testDataDir,store=>store.loadPlans().plans[0]),plan);
 assert.deepEqual(errors,[]);
});

for (const unavailable of [false,true]) {
 test(unavailable ? '再取得失敗時は本文なしで実施させない' : '合格の応答断中に追加したケースを本文付きで開く', async t => {
 const {editor:page,plan,testDataDir,errors} = await setup(t,{id:'retry-added',runPass:true},layouts[1]);
 await page.locator('#plan-'+plan.id).click();
 await page.locator('#run-TC-1-windows').click();
 await page.locator('#run-performer').fill('QA');
 await page.route('**/api/testing/plan-results/pass',async route=>{await route.fetch();await route.abort();},{times:1});
 await page.locator('#record-pass .primary').click();
 await page.locator('#modal #retry').waitFor();
 withStore(testDataDir,store=>{
  const updated = store.loadPlans().plans[0];
  const added = seedCase(store,'新しいケース');
  save(store,{...updated,caseIds:[updated.caseIds[0],added.id,...updated.caseIds.slice(1)]});
 });
 if (unavailable) await page.route('**/api/testing/cases',route=>route.abort(),{times:1});
 await page.locator('#retry').click();
 if (unavailable) {
   await page.locator('#modal [role=status]').filter({hasText:'合格を保存しました。次のケースを取得できませんでした'}).waitFor();
   assert.equal(await page.locator('#modal #retry,#record-pass').count(),0);
   await page.keyboard.press('Escape');
   assert.equal(await page.locator('[data-run-case="TC-3"]').count(),0);
   await page.reload();
   await page.locator('#plan-'+plan.id).click();
   await page.locator('#run-TC-3-windows').click();
 }
 await page.locator('#dialog-title').filter({hasText:/新しいケース|TC-3/}).waitFor();
 assert.match(await page.locator('#modal').innerText(),/新しいケース[\s\S]*一覧を開く[\s\S]*登録した内容が見える/);
 assert.equal(withStore(testDataDir,store=>store.loadPlans().plans[0].results.filter(r=>r.status==='Passed').length),1);
 assert.deepEqual(errors,[]);
});
}

test('報告の応答だけが途切れても再取得で対応が分かり、再テスト後も元の記録に戻れる', async t => {
 const {editor:page,plan,testDataDir,errors} = await setup(t,{id:'report-retest',runPass:true,report:true},layouts[0]);
 const el=s=>page.locator(s);
 await el('#plan-'+plan.id).click();
 await el('#run-TC-1-windows').click();
 await el('#run-performer').fill('佐藤');
 await el('.build-option summary').click();
 await el('#run-build').fill('B-6');
 await el('#toggle-failure').click();
 await el('#run-actual').fill('予約が見えない');
 await el('#record-pass .primary').click();
 await el('#report-bug').click();
 assert.equal(await el('#report-failure [name=build]').inputValue(),'B-6');
 await el('#report-failure [name=title]').fill('予約が一覧に表示されない');
 const fits=async()=>assert.ok(await el('#modal').evaluate(m=>m.scrollWidth<=m.clientWidth+1));
 await fits();
 let sends=0;
 await page.route('**/plan-results/bug',async route=>{
  sends++;
  await route.fetch();
  await route.abort();
 });
 await el('#report-failure [type=submit]').click();
 await el('#reload-record').waitFor();
 assert.ok(await el('#report-failure [type=submit]').isHidden());
 await el('#reload-record').press('Enter');
 await el('.bug-link').waitFor();
 assert.equal(await el('#reload-record').count(),0);
 await el('.bug-link').click();
 await el('#detail h2').filter({hasText:'予約が一覧に表示されない'}).waitFor();
 editFirstCase(testDataDir,{title:'変更後の名前',steps:'変更後の手順',expected:'変更後の結果'});
 await page.getByRole('link',{name:'元のテスト結果'}).click();
 await el('.record-body-comparison').filter({hasText:'旧本文での結果'}).waitFor();
 await el('#require-retest').press('Enter');
 await el('#record-retest').click();
 const instructions=await el('#modal .run-instructions').innerText();
 assert.match(instructions,/一覧を開く[\s\S]*登録した内容が見える/);
 assert.doesNotMatch(instructions,/変更後/);
 await el('#run-performer').fill('田中');
 await el('#record-pass .primary').click();
 await el('.previous-run').waitFor();
 await page.reload();
 await el('.previous-run .bug-link').waitFor();
 assert.match(await el('#modal').innerText(),/Windows 11.*合格[\s\S]*田中[\s\S]*再テスト済み · 不合格[\s\S]*佐藤[\s\S]*予約が見えない/);
 await fits();
 await page.keyboard.press('Escape');
 await el('#result-TC-1-windows:focus').waitFor();
 assert.equal(sends,1);
 assert.deepEqual(errors,[]);
});

test('報告の対象バージョンは201文字を切り捨てず、200文字に直してから送信できる',async t=>{
 const version='a'.repeat(200)+'末';
 const {editor:page,plan,errors}=await setup(t,{id:'report-version',version,runPass:true,report:true},layouts[0]);
 const el=s=>page.locator(s);
 await el('#plan-'+plan.id).click();
 await el('#run-TC-1-windows').click();
 await el('#run-performer').fill('佐藤');
 await el('#toggle-failure').click();
 await el('#run-actual').fill('予約が見えない');
 await el('#record-pass .primary').click();
 await el('#report-bug').click();
 const field=el('#report-failure [name=version]');
 const sent=[];
 page.on('request',r=>{if(r.url().endsWith('/plan-results/bug'))sent.push(r.postDataJSON().fields.version);});
 assert.equal(await field.inputValue(),version);
 const submit=el('#report-failure [type=submit]');
 await submit.click();
 assert.match(await el('#report-failure').innerText(),/対象バージョン.*200文字/);
 assert.equal(await field.inputValue(),version);
 assert.equal(await field.evaluate(e=>e===document.activeElement),true);
 assert.deepEqual(sent,[]);
 await field.fill(version.slice(0,200));
 await submit.click();
 await el('.bug-link').waitFor();
 assert.deepEqual(sent,[version.slice(0,200)]);
 assert.deepEqual(errors,[]);
});

test('初回不合格のタイトルと他条件の手順はケース編集後も変わらない', async t => {
 const {editor:page,plan,testDataDir,errors} = await setup(t,{id:'frozen-failure',runPass:true},layouts[0]);
 await page.locator('#plan-'+plan.id).click();
 await page.locator('#run-TC-1-windows').click();
 await page.locator('#run-performer').fill('QA');
 await page.locator('#toggle-failure').click();
 await page.locator('#run-actual').fill('予約が見えない');
 await page.locator('#record-pass .primary').click();
 await page.locator('#modal').getByText('予約が見えない',{exact:true}).waitFor();
 editFirstCase(testDataDir,{title:'変更後の名前',steps:'変更後の手順',expected:'変更後の結果'});
 await reloadSelectedPlan(page, plan);
 await page.locator('#failure-TC-1-windows').click();
 assert.equal(await page.locator('#dialog-title').innerText(),'予約を確認');
 assert.ok(await page.locator('#modal').getByText('予約が見えない',{exact:true}).isVisible());
 await page.keyboard.press('Escape');
 await page.locator('#run-TC-1-ios').click();
 assert.match(await page.locator('#modal').innerText(),/予約を確認[\s\S]*一覧を開く[\s\S]*登録した内容が見える/);
 assert.deepEqual(errors,[]);
});

test('未到達の不合格を合格に切り替えたら旧判定の再試行からは送信しない', async t => {
 const {editor:page,plan,testDataDir,errors} = await setup(t,{id:'switch-failed',runPass:true},layouts[1]);
 await page.locator('#plan-'+plan.id).click();
 await page.locator('#run-TC-1-windows').click();
 await page.locator('#run-performer').fill('QA');
 await page.locator('#toggle-failure').click();
 await page.locator('#run-actual').fill('予約が見えない');
 const sent=[];
 await page.route('**/api/testing/plan-results/*',async route=>{
  sent.push(route.request().url().split('/').at(-1));
  if(sent.length===1) await route.abort();
  else await route.continue();
 });
 await page.locator('#record-pass .primary').click();
 await page.locator('#modal #retry').waitFor();
 await page.locator('#toggle-failure').click();
 if (await page.locator('#modal #retry').isVisible()) {
  const response = page.waitForResponse(r=>r.url().includes('/plan-results/'));
  await page.locator('#modal #retry').click();
  await response;
 }
 assert.deepEqual(sent,['fail']);
 assert.equal(await page.locator('#modal .global-error').count(),0);
 assert.deepEqual(withStore(testDataDir,store=>store.loadPlans().plans[0]),plan);
 await page.locator('#record-pass .primary').click();
 await page.locator('#modal').getByRole('heading',{name:'予約を取り消す'}).waitFor();
 assert.deepEqual(sent,['fail','pass']);
 assert.deepEqual(errors,[]);
});

for (const layout of layouts) {
 test(`one pass saves before advancing within the same condition (${layout.id})`, async t => {
  const {editor, plan, errors} = await setup(t, {id:'pass',runPass:true}, layout);
  const [first,second] = plan.caseIds;
  await editor.locator('#plan-' + plan.id).click();
  await editor.locator('#run-' + first + '-windows').click();
  await editor.getByLabel('実施者', {exact:true}).fill('テスト担当');
  assert.ok(await editor.locator('#modal').getByText('登録した内容が見える').isVisible());
  const destination = editor.locator('#pass-destination');
  const expected = await destination.innerText();
  assert.ok(expected.includes(second + '　予約を取り消す'));
  assert.match(expected, /Windows 11/);
  assert.doesNotMatch(expected, /iOS/);
  assert.ok(await editor.locator('#modal').evaluate(el => el.scrollWidth <= el.clientWidth));
  const route = '**/api/testing/plan-results/pass';
  // Simulate a lost response after SQLite has committed.
  await editor.route(route, async handler => { await handler.fetch(); await handler.abort(); }, {times:1});
  await editor.getByRole('button',{name:'合格で保存して次へ'}).click();
  await editor.locator('#modal .global-error').waitFor();
  assert.equal(await editor.locator('#dialog-title').innerText(),'予約を確認');
  assert.equal(await destination.innerText(), expected);
  await editor.locator('#retry').click();
  await editor.locator('#modal').getByRole('heading',{name:'予約を取り消す'}).waitFor();
  assert.equal(await editor.getByLabel('実施者', {exact:true}).inputValue(),'テスト担当');
  assert.match(await destination.innerText(), /合格後はこのケースに留まります/);
  assert.doesNotMatch(await destination.innerText(), /iOS|→/);
  await editor.getByRole('button',{name:'合格で保存',exact:true}).click();
  await editor.locator('#modal').getByText('合格を保存しました。').waitFor();
  assert.equal(await editor.locator('#dialog-title').innerText(), '予約を取り消す');
  await editor.getByRole('button', {name:'閉じる',exact:true}).press('Enter');
  await editor.locator('#plan-title:focus').waitFor();
  await editor.locator('#run-' + first + '-ios').press('Enter');
  await editor.locator('#modal').getByRole('heading', {name:'予約を確認'}).waitFor();
  assert.match(await editor.locator('#modal').innerText(), /iOS 18/);
  assert.equal(await editor.getByLabel('実施者', {exact:true}).inputValue(), '');
  assert.match(await destination.innerText(), /予約を取り消す[\s\S]*iOS 18/);
  await editor.keyboard.press('Escape');
  await editor.locator('#run-' + first + '-ios:focus').waitFor();
  await editor.locator('#run-' + second + '-ios').click();
  assert.match(await destination.innerText(), /予約を確認[\s\S]*iOS 18/);
  await reloadSelectedPlan(editor, plan);
  await showPlanList(editor);
  await editor.getByRole('button',{name:/2ケース × 2条件.*未実施 2\/4/}).click();
  for (const id of [first,second]) {
   const row = editor.locator('tr').filter({has:editor.locator('#assignee-' + id)});
   assert.equal(await row.locator('.badge.Passed').count(),1);
   assert.equal(await row.locator('[data-run-env="ios"]').count(),1);
  }
  assert.deepEqual(errors,[]);
 });
}

for (const layout of layouts) {
 test(`failure is saved only with an actual outcome and can be reopened (${layout.id})`, async t => {
  const {editor,plan,errors} = await setup(t,{id:'failure',runPass:true},layout);
  const first = plan.caseIds[0];
  const modal = editor.locator('#modal');
  await editor.locator('#plan-'+plan.id).click();
  await editor.locator('#run-'+first+'-windows').click();
  await modal.getByLabel('実施者').fill('テスト担当');
  await modal.getByRole('button',{name:'不合格を記録'}).click();
  const destination = modal.locator('#pass-destination');
  const submit = modal.locator('#record-pass .primary');
  assert.ok(await destination.isHidden());
  assert.equal(await submit.getAttribute('aria-describedby'), null);
  await modal.getByRole('button',{name:'合格に戻す'}).click();
  assert.ok(await destination.isVisible());
  assert.equal(await submit.getAttribute('aria-describedby'), 'pass-destination');
  await modal.getByRole('button',{name:'不合格を記録'}).click();
  await modal.getByLabel('実際の結果').fill('   ');
  await modal.getByRole('button',{name:'不合格で保存'}).click();
  assert.equal(await modal.getByLabel('実際の結果').evaluate(e=>e.validity.valid),false);
  await modal.getByLabel('実際の結果').fill('保存後も予約が表示されない');
  await modal.getByLabel('コメント（任意）').fill('予約番号は発行済み');
  await modal.getByRole('button',{name:'不合格で保存'}).click();
  await modal.getByRole('button',{name:'閉じる'}).waitFor();
  await reloadSelectedPlan(editor, plan);
  await editor.locator('#failure-'+first+'-windows').press('Enter');
  assert.ok(await modal.getByText('保存後も予約が表示されない',{exact:true}).isVisible());
  assert.ok(await modal.getByText('予約番号は発行済み',{exact:true}).isVisible());
  await editor.keyboard.press('Escape');
  assert.ok(await editor.locator('#run-'+first+'-ios').isVisible());
  assert.deepEqual(errors,[]);
 });
}

for (const layout of layouts) {
  test(`既存計画を一覧からキーボードで開き、新規作成から戻れる (${layout.id})`, async t => {
    const { editor: page, plan, anotherPlan, errors } = await setup(t, {
      id: 'entry-list', runPass: true, reloadRecovery: 'select',
    }, layout);
    const rows = page.locator('.plan-list .plan-row');
    await rows.first().waitFor();
    assert.equal(await rows.count(), 2);
    await page.locator('.plan-list .plan-row:focus').waitFor();
    assert.equal(await page.getByRole('button', { name: /計画を作る/ }).count(), 1);
    assert.equal(await page.locator('.empty').count(), 0);
    await page.locator('#new').click();
    await page.locator('#cancel-create').click();
    await page.getByRole('button', { name: '破棄する', exact: true }).click();
    await page.locator('.plan-list .plan-row:focus').waitFor();
    assert.equal(await rows.count(), 2);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const active = page.getByRole('button', { name: /予約アプリの確認.*2ケース × 2条件.*未実施 4\/4.*開く/ });
    assert.ok(await page.getByRole('button', { name: /通知の確認.*2ケース × 1条件.*未実施 2\/2/ }).isVisible());
    await active.press('Enter');
    await page.locator('#plan-title:focus').waitFor();
    assert.equal(await page.locator('#plan-title').innerText(), plan.name);
    await page.locator('#run-' + plan.caseIds[0] + '-windows').press('Enter');
    await page.locator('#modal').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#run-' + plan.caseIds[0] + '-windows:focus').waitFor();
    await selectPlan(page, anotherPlan.id);
    assert.equal(await page.locator('#plan-title').innerText(), anotherPlan.name);
    await reloadSelectedPlan(page, anotherPlan);
    await showPlanList(page);
    assert.equal(await page.locator('#plans .plan-row').count(), 2);
    assert.deepEqual(errors, []);
  });
}

test('計画がないときは最初の1件を作成し、再読込後に開ける', async t => {
  const { editor: page, errors } = await setup(t, { id: 'entry-empty', empty: true }, layouts[0]);
  await page.locator('.empty #new:focus').waitFor();
  assert.equal(await page.getByRole('button', { name: /計画を作る/ }).count(), 1);
  const id = await saveNamedDraft(page, '初回の計画');
  await reloadSelectedPlan(page, { id, name: '初回の計画' });
  // 別タブでは計画を選んでいないので、一覧の先頭からキーボードで開ける。
  const other = await page.context().newPage();
  other.setDefaultTimeout(5000);
  other.on('pageerror', error => errors.push('new tab: ' + error.message));
  await other.goto(page.url());
  const row = other.locator('#plan-' + id + ':focus');
  await row.waitFor();
  assert.doesNotMatch(await row.innerText(), /未実施|×/);
  await other.keyboard.press('Enter');
  await other.locator('#plan-title:focus').waitFor();
  assert.equal(await other.locator('#plan-title').innerText(), '初回の計画');
  await assertNarrowListClosed(other);
  assert.deepEqual(errors, []);
});

async function saveNamedDraft(page, name) {
  await page.locator('#new').click();
  await page.getByLabel('計画名', { exact: true }).fill(name);
  await page.getByRole('button', { name: '下書きを保存' }).click();
  await page.getByRole('heading', { name }).waitFor();
  return page.locator('.panel-head small').innerText();
}

test('計画一覧と見出しで先頭のvを重ねず、数字始まりと未設定の表示を保つ', async t => {
  const { editor: page, plan, testDataDir, errors } = await setup(t,
    { id: 'version-prefix', version: 'v0.11.0', runPass: true }, layouts[0]);
  const before = withStore(testDataDir, store => {
    store.recordPass({ planId: plan.id, caseId: 'TC-1', envId: 'windows',
      performer: '佐藤', revision: plan.revision, requestId: 'version-check' });
    for (const version of ['0.11.0', '']) {
      save(store, { ...proposal(store, store.load().cases), name: '別の計画', version });
    }
    return store.loadPlans().plans;
  });
  await page.reload();
  for (const { id, version } of before) {
    const label = version ? 'v0.11.0' : '対象バージョン未設定';
    await showPlanList(page);
    const row = page.locator('#plan-' + id);
    assert.equal(await row.locator('small:last-child > span:first-child').innerText(), label, id + 'の一覧');
    await selectPlan(page, id);
    await assertPlanVersion(page, id, label);
  }
  assert.deepEqual(withStore(testDataDir, store => store.loadPlans().plans), before);
  assert.deepEqual(errors, []);
});

async function setPlanVersion(page, version) {
  await page.locator('#edit-plan').click();
  await page.getByLabel('対象バージョン', { exact: true }).fill(version);
  await page.locator('#edit-basic').getByRole('button', { name: '保存', exact: true }).click();
  await page.locator('#edit-basic').waitFor({ state: 'hidden' });
}

async function fillCase(dialog, title) {
  await dialog.getByLabel('タイトル').fill(title);
  await dialog.getByLabel('手順').fill('予約画面を開く');
  await dialog.getByLabel('期待結果').fill('予約内容が表示される');
}

test('別タブで有効化したケースを候補に反映する', async t => {
  const { editor: page, other, errors } = await setup(t, { id: 'latest-cases', seedDraft: true }, layouts[1]);
  await saveNamedDraft(page, '予約の候補更新');
  await page.locator('#add-cases').click();
  const draftCandidate = page.locator('#pick-TC-2');
  assert.equal(await draftCandidate.count(), 0);
  await page.getByRole('searchbox', { name: 'ケースを検索' }).fill('予約');
  await page.locator('#pick-TC-1').check();

  await other.goto(new URL('/testing/', other.url()).href);
  await other.getByRole('button', { name: /予約の下書き/ }).click();
  await other.locator('select[name="status"]').selectOption('Active');
  const saved = other.waitForResponse(response => response.url().endsWith('/api/testing/cases') &&
    response.request().method() === 'PUT' && response.ok());
  await other.getByRole('button', { name: '保存', exact: true }).click();
  await saved;

  await page.getByRole('button', { name: 'Draftを有効化' }).click();
  const dialog = page.locator('#plan-case-modal');
  await dialog.getByText('該当するケースはありません。', { exact: true }).waitFor();
  await dialog.locator('button:focus').filter({ hasText: '閉じる' }).waitFor();
  await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await draftCandidate.waitFor();
  assert.equal(await page.locator('#case-search').inputValue(), '予約');
  assert.equal(await page.locator('#pick-TC-1').isChecked(), true);
  assert.deepEqual(errors, [], '画面のJavaScriptエラー');
});

for (const layout of layouts) {
  test('候補を再取得して追加を取り消すと、計画内の下書きには結果を入力できない (' + layout.id + ')', async t => {
    const {editor:page,other,plan,testDataDir,errors} = await setup(t, {
      id:'refresh-existing',runPass:true,seedPayment:true,
    }, layout);
    await selectPlan(page, plan.id);
    await page.locator('#run-TC-1-windows').waitFor();
    await page.locator('#add-cases').click();
    await page.locator('#pick-TC-3').check();
    await page.locator('#case-search').fill('予約');
    await page.route('**/api/testing/plans', route=>route.fulfill({
      status:503,json:{error:'store_unavailable'},
    }), {times:1});
    await page.locator('#add-selected').click();
    await page.locator('#modal #retry:focus').waitFor();

    await other.goto(new URL('/testing/', other.url()).href);
    await other.getByRole('button', {name:/予約を確認/}).click();
    await other.locator('select[name="status"]').selectOption('Draft');
    await other.locator('[name="steps"]').fill('');
    await other.locator('[name="expected"]').fill('');
    const saved = other.waitForResponse(r=>r.url().endsWith('/api/testing/cases') &&
      r.request().method()==='PUT' && r.ok());
    await other.getByRole('button', {name:'保存',exact:true}).click();
    await saved;

    const refresh = page.locator('#refresh-cases');
    await page.route('**/api/testing/cases', route=>route.abort(), {times:1});
    await refresh.click();
    await page.getByText(/候補を取得できませんでした/).waitFor();
    assert.equal(await page.locator('[data-run-case="TC-1"]').count(), 2);
    await page.locator('#refresh-cases:focus').waitFor();
    await page.keyboard.press('Enter');
    await page.getByText('候補を再取得しました',{exact:true}).waitFor();
    await page.locator('#refresh-cases:focus').waitFor();
    assert.equal(await page.locator('#case-search').inputValue(),'予約');
    assert.equal(await page.locator('#add-selected').innerText(),'1ケースを追加');
    assert.equal(await page.locator('#retry').count(),1);
    assert.equal(await page.locator('#modal #retry').isEnabled(),true);
    if (layout.id === 'wide') await page.keyboard.press('Escape');
    else await page.locator('#modal [data-close]').click();
    await page.locator('#add-cases:focus').waitFor();
    assert.equal(await page.locator('[data-run-case="TC-1"]').count(),0);
    const resume = page.locator('#resume-TC-1');
    assert.match(await resume.locator('xpath=..').innerText(),/下書き.*手順・期待結果が未入力/);
    assert.equal(await page.locator('[data-run-case="TC-2"]').count(),2);
    await resume.press('Enter');
    await page.locator('#plan-case-editor [name="steps"]:focus').waitFor();
    assert.deepEqual(withStore(testDataDir, s=>s.loadPlans().plans[0]),plan);
    assert.deepEqual(errors,[]);
  });
}

async function returnToDraft(other) {
  await other.goto(new URL('/testing/', other.url()).href);
  await other.getByRole('button', { name: /予約を取り消す/ }).click();
  await other.locator('select[name="status"]').selectOption('Draft');
  const saved = other.waitForResponse(r => r.url().endsWith('/api/testing/cases') &&
    r.request().method() === 'PUT' && r.ok());
  await other.getByRole('button', { name: '保存', exact: true }).click();
  await saved;
}

for (const layout of layouts) {
  test('追加画面から候補を再取得し、通信失敗後も絞り込みと有効な選択を維持する (' + layout.id + ')', async t => {
    const { editor: page, other, plan, testDataDir, errors } = await setup(t, {
      id: 'manual-refresh', seedActive: true, seedPayment: true,
    }, layout);
    await selectPlan(page, plan.id);
    await page.locator('#add-cases').click();
    await page.locator('#pick-TC-2').check();
    await page.locator('#pick-TC-3').check();
    await page.locator('#category').selectOption('予約');
    await page.locator('#case-search').fill('予約');
    const refresh = page.getByRole('button', {name:'候補を再取得', exact:true});
    const add = page.locator('#add-selected');
    const check = async n => {
      assert.equal(await page.locator('#category').inputValue(), '予約');
      assert.equal(await page.locator('#case-search').inputValue(), '予約');
      assert.equal(await page.locator('#pick-TC-3').count(), 0);
      assert.equal(await page.locator('#modal .selection .muted').innerText(), '· 選択 ' + n + '件');
      assert.equal(await page.locator('#modal .summary').innerText(), '未実施 ＋' + n + '件');
      assert.equal(await add.innerText(), n + 'ケースを追加');
    };
    await page.route('**/api/testing/plans', route => route.fulfill({
      status:503, json:{error:'store_unavailable'},
    }), {times:1});
    await add.click();
    const retry = page.locator('#modal #retry');
    await page.locator('#modal #retry:focus').waitFor();
    await refresh.press('Enter');
    await page.getByText('候補を再取得しました',{exact:true}).waitFor();
    await check(2);
    assert.equal(await retry.isEnabled(), true);

    await returnToDraft(other);
    // 保存エラーの再試行は、選択が変わるまでは残す。
    await retry.click();
    await page.getByText(/追加するケースの状態が変わっています/).waitFor();
    await page.locator('#modal #retry:focus').waitFor();
    const url = '**/api/testing/cases';
    const pending = Promise.withResolvers();
    await page.route(url, async route => {
      await pending.promise;
      await route.fulfill({status:503,json:{error:'store_unavailable'}});
    }, {times:1});
    const requested = page.waitForRequest(url);
    await refresh.click();
    await requested;
    assert.equal(await add.isDisabled(), true);
    assert.equal(await refresh.isDisabled(), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#modal').isVisible(), true);
    pending.resolve();
    const failure = page.getByText(/候補を取得できませんでした/);
    await failure.waitFor();
    await check(2);
    assert.equal(await page.locator('#pick-TC-2').isChecked(), true);
    assert.equal(await retry.isEnabled(), true);
    await page.locator('#refresh-cases:focus').waitFor();
    await page.keyboard.press('Enter');
    await page.locator('#pick-TC-2').waitFor({state:'detached'});
    await page.locator('#refresh-cases:focus').waitFor();
    assert.equal(await failure.count(), 0);
    assert.equal(await retry.count(), 0);
    await check(1);
    assert.deepEqual(withStore(testDataDir, s=>s.loadPlans().plans[0]), plan);

    await page.locator('#case-search').fill('');
    await page.locator('#category').selectOption('');
    assert.equal(await page.locator('#pick-TC-3').isChecked(), true);
    await add.click();
    await page.locator('#modal').waitFor({state:'hidden'});
    assert.deepEqual(withStore(testDataDir, s=>s.loadPlans().plans[0].caseIds), ['TC-1','TC-3']);
    assert.deepEqual(errors, []);
  });
}

for (const layout of layouts) {
  test('候補の再取得で無効な選択だけを外す (' + layout.id + ')', async t => {
    const keepPayment = layout.id === 'wide';
    const { editor: page, other, plan, errors } = await setup(t, {
      id: 'refresh-selection', seedActive: true, seedPayment: keepPayment,
    }, layout);
    await selectPlan(page, plan.id);
    await page.locator('#add-cases').click();
    await page.locator('#pick-TC-2').check();
    if (keepPayment) {
      await page.locator('#pick-TC-3').check();
      await page.locator('#case-search').fill('予約');
      await page.locator('#pick-TC-3').waitFor({ state: 'detached' });
    }

    await returnToDraft(other);

    const add = page.locator('#add-selected');
    if (!keepPayment) {
      // 再取得前の選択で保存が失敗した場合、無効なケースを再送できないことも確かめる。
      await add.click();
      await page.locator('#modal #retry:focus').waitFor();
      await page.route('**/api/testing/cases', route=>route.fulfill({
        status:503,json:{error:'store_unavailable'},
      }), {times:1});
      await page.locator('#refresh-cases').click();
      await page.getByText(/候補を取得できませんでした/).waitFor();
      await page.locator('#refresh-cases:focus').waitFor();
      assert.equal(await page.locator('#pick-TC-2').isChecked(),true);
      // 編集画面でも未取得のまま戻ったときは、選択や失敗表示を更新しない。
      await page.route('**/api/testing/cases', route=>route.abort(), {times:1});
      await page.locator('#plan-activate-case').press('Enter');
      const failed = page.locator('#plan-case-modal');
      await failed.getByRole('button', { name: '再取得', exact: true }).waitFor();
      await page.keyboard.press('Escape');
      // ダイアログが隠れた直後には、前の編集画面のclose処理が残ることがある。
      await failed.getByRole('button', { name: '再取得', exact: true, includeHidden:true }).waitFor({state:'detached'});
      await page.locator('#plan-activate-case:focus').waitFor();
      assert.equal(await page.getByText(/候補を取得できませんでした/).count(),1);
      assert.equal(await page.locator('#pick-TC-2').isChecked(),true);
    }
    await page.locator('#plan-activate-case').press('Enter');
    const dialog = page.locator('#plan-case-modal');
    await dialog.getByRole('button', { name: /予約を取り消す/ }).waitFor();
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
    // ブラウザーはcloseイベントで候補を描き直す前に、元のボタンへフォーカスを戻すことがある。
    await page.locator('#pick-TC-2').waitFor({ state: 'detached' });
    await page.locator('#plan-activate-case:focus').waitFor();
    assert.equal(await page.getByText(/候補を取得できませんでした/).count(),0);
    const n = keepPayment ? 1 : 0;
    assert.equal(await page.locator('#modal #retry').count(), 0);
    assert.equal(await page.locator('#case-picker [data-case]').count(), 0);
    assert.equal(await page.locator('#modal .selection .muted').innerText(), '· 選択 ' + n + '件');
    assert.equal(await page.locator('#modal .summary').innerText(), '未実施 ＋' + n + '件');
    assert.equal(await add.innerText(), n + 'ケースを追加');
    assert.equal(await add.isDisabled(), !keepPayment);
    if (keepPayment) {
      await page.locator('#case-search').fill('');
      assert.equal(await page.locator('#pick-TC-3').isChecked(), true);
      assert.equal(await page.locator('#pick-TC-2').count(), 0);
      await add.click();
      await page.locator('#modal').waitFor({ state: 'hidden' });
    }
    assert.deepEqual(errors, []);
  });
}

test('下書きを開き直しても版の解除前の値を読め、同時に保存した別の履歴と区別できる', async t => {
  const { editor: page, plan, testDataDir, errors } = await setup(t, { id: 'clear-version' }, layouts[0]);
  await selectPlan(page, plan.id);
  await setPlanVersion(page, '');
  await setPlanVersion(page, '1.5.0');
  await setPlanVersion(page, '2.0.0');
  await page.locator('#edit-plan').click();
  await page.locator('#version').fill('');
  await page.locator('#name').fill('予約アプリの確認（改訂）');
  await page.locator('#edit-basic').getByRole('button', { name: '保存', exact: true }).click();
  await page.locator('#edit-basic').waitFor({ state: 'hidden' });
  const history = () => withStore(testDataDir, store => store.loadPlans().plans[0].history);
  const original = history();
  await page.reload();
  await selectPlan(page, plan.id);
  await page.locator('details.optional:has(ul.history) > summary').click();
  const rows = page.locator('.history li');
  for (const text of ['計画の項目を変更', '対象バージョンを設定：1.5.0', '対象バージョンを変更：1.5.0 → 2.0.0']) {
    assert.equal(await rows.filter({ hasText: text }).count(), 1);
  }
  const cleared = rows.filter({ hasText: '対象バージョンを解除：2.0.0' });
  await cleared.locator('summary').click();
  assert.match(await cleared.locator('pre').innerText(), /対象バージョン：2\.0\.0 → —/);
  assert.deepEqual(history(), original);
  assert.deepEqual(errors, []);
});

test('追加の応答切断後にケースを登録しても元の保存を一度だけ再試行する', async t => {
  const { editor: page, plan, errors } = await setup(t, { id: 'case-add-retry', seedActive: true }, layouts[1]);
  await selectPlan(page, plan.id);
  await page.locator('#add-cases').click();
  await page.locator('#pick-TC-2').check();
  const packets = [];
  await page.route('**/api/testing/plans', async route => {
    if (route.request().method() !== 'PUT') return route.continue();
    packets.push(route.request().postDataJSON());
    if (packets.length > 1) return route.continue();
    const committed = await route.fetch();
    if (!committed.ok()) return route.fulfill({ response: committed });
    await route.abort('connectionreset');
  });
  await page.getByRole('button', { name: '1ケースを追加', exact: true }).click();
  const planDialog = page.locator('#modal');
  const failure = planDialog.getByRole('alert').filter({ hasText: 'サーバーから応答を受け取れませんでした。' });
  await failure.waitFor();
  await page.getByRole('button', { name: 'ケースを登録' }).click();
  const caseDialog = page.locator('#plan-case-modal');
  await fillCase(caseDialog, '予約の締切を確認');
  await caseDialog.getByRole('button', { name: '保存', exact: true }).click();
  await caseDialog.waitFor({ state: 'hidden' });
  await failure.waitFor();
  assert.equal(await page.locator('#pick-TC-2').isChecked(), true);
  await planDialog.getByRole('button', { name: '再試行', exact: true }).click();
  await planDialog.waitFor({ state: 'hidden' });
  assert.equal(packets.length, 2);
  assert.deepEqual(packets[1], packets[0]);
  const savedPlan = await page.evaluate(async id => {
    const response = await fetch('/api/testing/plans', { headers: { 'x-test-client': '1' } });
    return (await response.json()).plans.find(item => item.id === id);
  }, plan.id);
  assert.deepEqual(savedPlan.caseIds, ['TC-1', 'TC-2']);
  assert.equal(savedPlan.revision, plan.revision + 1);
  assert.equal(savedPlan.results.filter(result => result.caseId === 'TC-2').length, 1);
  assert.equal(savedPlan.history.filter(entry => entry.text === 'ケースを追加：TC-2').length, 1);
  assert.deepEqual(errors, [], '画面のJavaScriptエラー');
});

for (const layout of layouts) {
  test('名前だけの下書きに条件とケースを足し、準備ができたら開始する (' + layout.id + ')', async t => {
    const { editor: page, errors } = await setup(t, { id: 'named-draft', seedDraft: true }, layout);
    const planId = await saveNamedDraft(page, '予約アプリの試験');
    await page.reload();
    await selectPlan(page, planId);
    assert.equal(await page.locator('#plan-title').innerText(), '予約アプリの試験');
    assert.equal(await page.locator('#edit-plan').innerText(), '編集');
    await page.getByText('対象バージョンを入力してください。', { exact: true }).waitFor();
    const startPlan = page.getByRole('button', { name: '実施を開始', exact: true });
    const exportPlan = page.getByRole('button', { name: '書き出す', exact: true });
    assert.equal(await startPlan.isDisabled(), true);
    assert.equal(await exportPlan.count(), 0);

    await page.locator('#add-cases').click();
    const caseEditor = page.locator('#plan-case-modal');
    const casePicker = page.locator('#case-picker');
    const firstCase = casePicker.locator('#pick-TC-1');
    const activatedCase = casePicker.locator('#pick-TC-2');
    const newCase = casePicker.locator('#pick-TC-3');
    const checkCaseSelection = async () => {
      assert.equal(new URL(page.url()).pathname, '/testing/plans.html');
      assert.equal(await page.locator('#plan-title').innerText(), '予約アプリの試験');
      assert.equal(await page.locator('#case-search').inputValue(), '予約');
      assert.equal(await firstCase.isChecked(), true);
    };
    await page.getByRole('searchbox', { name: 'ケースを検索' }).fill('予約');
    await firstCase.check();
    assert.equal(await activatedCase.count(), 0);

    await page.getByRole('button', { name: 'ケースを登録' }).click();
    const title = caseEditor.getByLabel('タイトル');
    await title.waitFor();
    await caseEditor.getByRole('button', { name: '保存', exact: true }).click();
    assert.equal(await title.getAttribute('aria-invalid'), 'true', '計画内でもケースの必須項目を検査');
    await fillCase(caseEditor, '予約の締切を確認');
    assert.equal(await caseEditor.locator('select[name="status"]').inputValue(), 'Active');
    await caseEditor.getByRole('button', { name: '保存', exact: true }).click();
    await newCase.waitFor();
    await page.locator('#plan-create-case:focus').waitFor();
    await checkCaseSelection();
    await newCase.check();

    await page.getByRole('button', { name: 'Draftを有効化' }).click();
    await caseEditor.locator('.case-row:focus').waitFor();
    await caseEditor.getByRole('button', { name: /予約の下書き/ }).click();
    await caseEditor.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await caseEditor.waitFor({ state: 'hidden' });
    assert.equal(await activatedCase.count(), 0, '選択しただけで状態を変えない');
    await page.locator('#plan-activate-case:focus').waitFor();

    await page.getByRole('button', { name: 'Draftを有効化' }).click();
    await caseEditor.getByRole('button', { name: /予約の下書き/ }).click();
    assert.equal(await caseEditor.locator('select[name="status"]').inputValue(), 'Active');
    await caseEditor.getByLabel('タイトル').fill('予約の下書き・変更中');
    await page.route('**/api/testing/cases', route => {
      if (route.request().method() !== 'PUT') return route.continue();
      return route.fulfill({ status: 503, json: { error: 'store_unavailable' } });
    }, { times: 1 });
    await caseEditor.getByRole('button', { name: '保存', exact: true }).click();
    await caseEditor.getByRole('alert').filter({ hasText: '保存先を利用できません' }).waitFor();
    assert.equal(await caseEditor.getByLabel('タイトル').inputValue(), '予約の下書き・変更中');
    assert.equal(await newCase.isChecked(), true);
    await checkCaseSelection();

    await page.keyboard.press('Escape');
    await page.getByRole('dialog', { name: '変更を破棄しますか？' }).getByRole('button', { name: '破棄する' }).click();
    await page.locator('#plan-activate-case:focus').waitFor();
    await checkCaseSelection();
    assert.equal(await newCase.isChecked(), true);
    assert.equal(await activatedCase.count(), 0);

    await page.getByRole('button', { name: 'Draftを有効化' }).click();
    await caseEditor.getByRole('button', { name: /予約の下書き/ }).click();
    assert.equal(await caseEditor.getByLabel('タイトル').inputValue(), '予約の下書き');
    await caseEditor.getByRole('button', { name: '保存', exact: true }).click();
    await activatedCase.waitFor();
    await activatedCase.check();
    await checkCaseSelection();
    assert.equal(await newCase.isChecked(), true);

    await page.getByRole('button', { name: 'ケースを登録' }).click();
    await fillCase(caseEditor, '予約の下書きを新規登録');
    await caseEditor.locator('select[name="status"]').selectOption('Draft');
    await caseEditor.getByRole('button', { name: '保存', exact: true }).click();
    await page.locator('#plan-create-case:focus').waitFor();
    assert.equal(await casePicker.locator('#pick-TC-4').count(), 0);
    await page.getByRole('button', { name: 'Draftを有効化' }).click();
    await caseEditor.getByRole('button', { name: /予約の下書きを新規登録/ }).waitFor();
    await caseEditor.getByRole('button', { name: '閉じる', exact: true }).click();
    await page.locator('#plan-activate-case:focus').waitFor();

    await page.getByRole('button', { name: '3ケースを追加', exact: true }).click();
    await page.locator('table.results tbody tr').last().waitFor();
    assert.equal(await page.locator('table.results tbody tr').count(), 3);
    assert.equal(await startPlan.isDisabled(), true);
    assert.equal(await exportPlan.count(), 0);

    await page.locator('#manage-env').click();
    const conditions = page.getByRole('dialog', { name: '実施条件' });
    await conditions.locator('#new-os').selectOption('Windows');
    await conditions.getByLabel('OSバージョン').fill('11');
    await conditions.getByRole('button', { name: '条件を追加' }).click();
    await conditions.getByText('Windows 11 / なし（共通）', { exact: true }).waitFor();
    await conditions.getByRole('button', { name: '閉じる' }).click();
    assert.equal(await startPlan.isDisabled(), true, 'ケースと条件があっても対象バージョンが必要');
    assert.equal(await exportPlan.count(), 0);

    await setPlanVersion(page, '2.1.0');
    await exportPlan.waitFor();
    assert.equal(await startPlan.isEnabled(), true);
    await startPlan.click();
    await page.locator('.panel-head').getByText('実施中', { exact: true }).waitFor();
    assert.match(await page.locator('.summary').first().innerText(), /3ケース × 1条件[\s\S]*全3件[\s\S]*未実施/);
    await page.reload();
    await selectPlan(page, planId);
    await page.locator('.panel-head').getByText('実施中', { exact: true }).waitFor();
    assert.deepEqual(errors, [], '画面のJavaScriptエラー');
  });

  test('条件追加でOSを選べ、既存の未実施計画を書き出せる (' + layout.id + ')', async t => {
    const { editor: page, plan, errors } = await setup(t, { id: 'os-picker' }, layout);
    await selectPlan(page, plan.id);
    for (const [format, extension] of [['Markdown', '.md'], ['Excel', '.xlsx']]) {
      await page.getByRole('button', { name: '書き出す', exact: true }).click();
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: format, exact: true }).click();
      assert.ok((await download).suggestedFilename().endsWith(extension));
    }

    await page.getByRole('button', { name: '条件を編集', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '実施条件' });
    const os = dialog.locator('#new-os');
    const custom = dialog.locator('#new-os-custom');
    const osVersion = dialog.getByLabel('OSバージョン');
    const model = dialog.getByLabel('モデル');
    const add = dialog.getByRole('button', { name: '条件を追加' });
    await os.selectOption('Windows');
    await osVersion.fill('18');
    await model.fill('iPhone');
    assert.equal(await custom.isDisabled(), true);
    assert.equal(await custom.isVisible(), false);

    await os.selectOption('other');
    assert.equal(await custom.isVisible(), true);
    assert.equal(await custom.evaluate(input => input.required && !input.validity.valid), true);
    await add.click();
    assert.equal(await dialog.getByText('Windows 11 / なし（共通）', { exact: true }).count(), 1);
    await custom.fill('iOS');
    await os.selectOption('macOS');
    assert.equal(await custom.isDisabled(), true);
    assert.equal(await osVersion.inputValue(), '18');
    assert.equal(await model.inputValue(), 'iPhone');
    await os.selectOption('other');
    assert.equal(await custom.inputValue(), 'iOS');
    await add.click();
    await dialog.getByText('iOS 18 / iPhone', { exact: true }).waitFor();

    await os.selectOption('macOS');
    await osVersion.fill('15');
    await add.click();
    await dialog.getByText('macOS 15 / なし（共通）', { exact: true }).waitFor();
    await os.selectOption('macOS');
    await osVersion.fill('15');
    await add.click();
    await dialog.getByText('同じ実施条件が重複しています。').waitFor();
    assert.equal(await os.inputValue(), 'macOS');
    assert.equal(await osVersion.inputValue(), '15');
    await dialog.getByRole('button', { name: '閉じる' }).click();
    await page.reload();
    await selectPlan(page, plan.id);
    assert.match(await page.locator('.summary').first().innerText(), /1ケース × 3条件/);
    assert.equal(await page.getByText('iOS 18 / iPhone', { exact: true }).count(), 1);
    assert.equal(await page.getByText('macOS 15 / なし（共通）', { exact: true }).count(), 1);
    assert.deepEqual(errors, [], '画面のJavaScriptエラー');
  });
}

// 同じタブで再読込すると、選択中の計画が開く。狭い画面では一覧は閉じている。
async function reloadSelectedPlan(page, { id, name }) {
  await page.reload();
  await page.locator('#plan-title:focus').waitFor();
  assert.equal(await page.locator('#plan-title').innerText(), name);
  assert.equal(await page.locator('.panel-head:has(#plan-title) small').innerText(), id);
  await assertNarrowListClosed(page);
}

async function assertNarrowListClosed(page) {
  if (page.viewportSize().width > 800) return;
  assert.equal(await page.locator('#toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('#plans').isVisible(), false);
}

async function assertPlanVersion(page, id, label) {
  const header = page.locator('.panel-head:has(#plan-title)');
  assert.equal(await header.locator('small').innerText(), id);
  const version = page.locator('.panel > .entry-version');
  const expected = '確認する版　' + label;
  await version.filter({ hasText: expected }).waitFor();
  assert.equal(await version.innerText(), expected);
}

async function showPlanList(page) {
  const toggle = page.locator('#toggle');
  if (await toggle.isVisible() && await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
}

async function failNextReload(page) {
  await page.route('**/api/testing/plans', route =>
    route.fulfill({ status: 503, json: { error: 'store_unavailable' } }), { times: 1 });
}

async function selectPlan(page, id) {
  await showPlanList(page);
  await page.locator('#plan-' + id).click();
  await page.locator('#plan-title').waitFor();
  await assertNarrowListClosed(page);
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
          await editor.locator('#create-draft #name').fill('破棄する計画');
          await showPlanList(editor);
          await failNextReload(editor);
          await editor.locator('#plan-' + plan.id).click();
          await editor.getByRole('button', { name: '破棄する', exact: true }).click();
          await editor.locator('#app[aria-busy="false"]').waitFor();
          assert.equal(await editor.locator('#app .global-error p').innerText(), '最新の計画を取得できませんでした。');
          assert.equal(await editor.locator('#create-draft').count(), 0, '破棄した作成画面に戻らない');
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
          await editor.locator('#plan-title:focus').waitFor();
          await assertPlanVersion(editor, plan.id, 'v' + competing);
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

for (const layout of layouts) {
 test(layout.id + '：保留・スキップ・対象外の記録と訂正、応答断の再送で履歴を重複させない', async t=>{
  const {editor:page,plan,testDataDir,errors}=await setup(t,{id:'verdict',runPass:true},layout);
  const at=selector=>page.locator(selector);
  const click=selector=>at(selector).click();
  const read=()=>withStore(testDataDir,s=>s.loadPlans().plans[0]);
  await click('#plan-'+plan.id);
  for (const [caseId,condition,status] of [['TC-1','windows','Skipped'],['TC-2','windows','Blocked'],['TC-1','ios','Not Applicable']]) {
   await click('#run-'+caseId+'-'+condition);
   await at('#run-performer').fill('佐藤');
   await click('[data-verdict="'+status+'"]');
   await at('#run-comment').fill('メモ：'+status);
   assert.ok(await at('#pass-destination').isHidden());
   assert.ok(await at('#modal').evaluate(node=>node.scrollWidth<=node.clientWidth));
   await click('#record-pass .primary');
   await at('#correct-result').waitFor();
   assert.match(await at('#modal').innerText(),new RegExp('メモ：'+status));
   await click('#modal [data-close]');
  }
  assert.match(await at('.result-rates').innerText(),/進捗率 0%.*0 \/ 3[\s\S]*合格率 —/);
  assert.match(await at('.totals .badge.Skipped').innerText(),/1\s*スキップ/);
  const original=read();
  await click('#result-TC-1-windows');
  await click('#correct-result');
  await at('#correction-status').selectOption('Failed');
  await click('#cancel-correction');
  assert.deepEqual(read(),original);
  await click('#correct-result');
  await at('#correction-status').selectOption('Failed');
  await at('#corrector').fill('田中');
  await click('#correction-form .primary');
  assert.deepEqual(read(),original);
  await at('#correction-actual').fill('一覧から予約が消えない');
  await page.route('**/api/testing/plan-results/correct',async route=>{
   const response=await route.fetch();
   assert.equal(response.status(),200);
   await route.abort();
  },{times:1});
  await click('#correction-form .primary');
  await at('#modal #retry').waitFor();
  withStore(testDataDir,store=>{
   const latest=store.loadPlans().plans[0];
   const added=seedCase(store,'訂正の応答待ちに追加したケース');
   save(store,{...latest,caseIds:[...latest.caseIds,added.id]});
  });
  await click('#retry');
  await at('#result-history').waitFor();
  await page.keyboard.press('Escape');
  await click('#run-TC-3-windows');
  assert.match(await at('#modal').innerText(),/訂正の応答待ちに追加したケース[\s\S]*一覧を開く/);
  await reloadSelectedPlan(page, plan);
  await click('#failure-TC-1-windows');
  const history=await at('#result-history').innerText();
  assert.match(history,/田中[\s\S]*訂正前.*スキップ[\s\S]*訂正後.*不合格.*一覧から予約が消えない/);
  const saved=read();
  await at('.record-body summary').click();
  assert.match(await at('.record-body').innerText(),/一覧を開く[\s\S]*登録した内容が見える/);
  assert.deepEqual(saved.caseSnapshots['TC-1'],original.caseSnapshots['TC-1']);
  const fixes=saved.history.filter(h=>h.corrector);
  assert.equal(fixes.length,1);
  assert.equal(fixes[0].after.performer,'佐藤');
  assert.equal(fixes[0].corrector,'田中');
  assert.ok(await at('#modal').evaluate(node=>node.scrollWidth<=node.clientWidth));
  await page.keyboard.press('Escape');
  assert.match(await at('.result-rates').innerText(),/進捗率 20%.*1 \/ 5/);
  assert.equal(await at('#run-TC-2-ios').count(),1);
  assert.deepEqual(errors,[]);
 });
}

for (const layout of layouts) {
 test(layout.id+'：訂正の競合で同じケース・条件の最新結果だけを自分の入力と比較できる', async t=>{
  const {editor,other,plan,testDataDir,errors}=await setup(t,{id:'correction-conflict',runPass:true},layout);
  const read=()=>withStore(testDataDir,s=>s.loadPlans().plans[0]);
  withStore(testDataDir,store=>{
   let saved=plan;
   for (const [caseId,envId,comment] of [['TC-1','windows','訂正前'],['TC-2','windows','別ケース'],['TC-1','ios','別条件']]) {
    saved=store.recordFailure({planId:plan.id,caseId,envId,performer:'佐藤',actual:'元の結果'+comment,
     comment,revision:saved.revision,requestId:crypto.randomUUID()});
   }
  });
  for(const page of [editor,other]){
   await page.reload();
   await page.locator('#plan-'+plan.id).click();
   await page.locator('#failure-TC-1-windows').click();
   await page.locator('#correct-result').click();
  }
  await editor.locator('#correction-actual').fill('自分の観察');
  await editor.locator('#correction-comment').fill('送信前のメモ');
  await editor.locator('#corrector').fill('田中');
  const blocked=layout.id==='narrow';
  if(blocked)await other.locator('#correction-status').selectOption('Blocked');
  else await other.locator('#correction-actual').fill('他の担当の観察');
  await other.locator('#correction-comment').fill('相手のメモ <b>確認中</b>');
  await other.locator('#corrector').fill('鈴木');
  await other.locator('#correction-form .primary').click();
  await other.locator('#result-history').waitFor();
  await other.locator('#require-retest').click();
  await other.locator('#record-retest').waitFor();
  const first=read();
  assert.equal(first.history[0].after.retestChanged,true);
  const correctedAt=await editor.evaluate(at=>new Date(at).toLocaleString('ja-JP'),first.history[1].at);
  await editor.locator('#correction-form .primary').click();
  const comparison=editor.locator('#modal .global-error pre');
  await comparison.waitFor();
  const content=await comparison.innerText();
  assert.match(content,/TC-1.*Windows 11/);
  assert.match(content,blocked?/保留/:/不合格[\s\S]*実際の結果.*他の担当の観察/);
  assert.match(content,/相手のメモ <b>確認中<\/b>[\s\S]*訂正者.*鈴木/);
  assert.ok(content.includes('訂正者　鈴木 · '+correctedAt));
  assert.doesNotMatch(content,/元の結果|別ケース|別条件|iOS|TC-2/);
  assert.equal(await comparison.locator('b').count(),0);
  assert.equal(await editor.locator('#correction-status').inputValue(),'Failed');
  assert.equal(await editor.locator('#correction-actual').inputValue(),'自分の観察');
  assert.equal(await editor.locator('#correction-comment').inputValue(),'送信前のメモ');
  assert.equal(await editor.locator('#corrector').inputValue(),'田中');
  assert.ok(await editor.locator('#modal').evaluate(node=>node.scrollWidth<=node.clientWidth));
  assert.deepEqual(read(),first);
  assert.deepEqual(errors,[]);
 });
}

test('次のケースで不合格を保存すると前のケースの合格通知は残らない',async t=>{
 const {editor:page,plan,errors}=await setup(t,{id:'previous-notice',runPass:true},layouts[0]);
 await page.locator('#plan-'+plan.id).click();
 await page.locator('#run-TC-1-windows').click();
 await page.locator('#run-performer').fill('佐藤');
 await page.locator('#record-pass .primary').click();
 await page.locator('#notice').filter({hasText:'TC-1 の合格を保存しました'}).waitFor();
 await page.locator('#toggle-failure').click();
 assert.equal(await page.locator('#notice').textContent(),'');
 await page.locator('#run-actual').fill('一覧から消えない');
 await page.locator('#record-pass .primary').click();
 await page.locator('#correct-result').waitFor();
 assert.match(await page.locator('#modal').innerText(),/TC-2.*不合格/);
 assert.equal(await page.locator('#notice').textContent(),'');
 assert.deepEqual(errors,[]);
});

function planRequirement(id,tc,pending=false) {
 const factors=[{id:'source',name:'受付',levels:[{id:'web',name:'オンライン',pending}]}];
 const policies=[{id:'check',name:'予約の確認',method:'scenario',values:{source:'web'},
  reason:'一覧の表示',observation:'予約内容を確認できる',risk:'',factors:[],samples:[]}];
 const links=[{caseId:tc.id,step:tc.steps,expected:tc.expected,reviewedRevision:tc.revision}];
 return {id,title:'予約の確認 <'+id+'>',source:'予約仕様',outcome:'予約を表示する',reviewedBy:'確認担当',
  openQuestions:'',factors,constraints:[],policies,mappings:[{key:'check|source=web',decision:'mapped',links}]};
}

test('記録を見る：実施時の本文を保ち、開き直した時点の要求と組を選ぶ',async t=>{
 const {editor:page,plan,testDataDir,errors}=await setup(t,{id:'record-links',runPass:true},layouts[0]);
 const {saved,req}=withStore(testDataDir,store=>{
  const tc=store.load().cases.find(c=>c.id==='TC-1');
  const saved=store.recordFailure({planId:plan.id,caseId:tc.id,envId:'windows',actual:'予約がない',
   performer:'佐藤',revision:plan.revision,requestId:'record-links'});
  const req=planRequirement('R1',tc);
  store.saveCoverage({revision:0,requirements:[req]});
  return {saved,req};
 });
 await page.reload();
 await page.locator('#plan-'+plan.id).click();
 const open=page.locator('#failure-TC-1-windows'),links=page.locator('.related-requirements a');
 await open.click();
 await links.first().waitFor();
 assert.equal(await links.count(),1);
 assert.match(await page.locator('.record-body summary').innerText(),/現行本文と一致/);
 assert.match(await links.innerText(),/R1[\s\S]*オンライン/);
 await page.keyboard.press('Escape');
 editFirstCase(testDataDir,{title:'新タイトル',expected:'改訂後の期待結果'});
 withStore(testDataDir,store=>{
  const tc=store.load().cases.find(c=>c.id==='TC-1');
  store.saveCoverage({revision:1,requirements:[req,planRequirement('R2',tc,true)]});
 });
 await open.press('Enter');
 await links.nth(1).waitFor();
 assert.equal(await links.count(),2);
 assert.match(await page.locator('.record-body summary').innerText(),/旧本文での結果/);
 assert.match(await links.filter({hasText:'R1'}).innerText(),/要再確認/);
 assert.match(await links.filter({hasText:'R2'}).innerText(),/設計保留/);
 await page.locator('.record-body summary').press('Enter');
 const modal=page.locator('#modal');
 assert.match(await modal.innerText(),/予約を確認[\s\S]*予約がない[\s\S]*一覧を開く[\s\S]*登録した内容が見える/);
 assert.doesNotMatch(await modal.innerText(),/新タイトル|改訂後の期待結果/);
 assert.ok(await modal.evaluate(node=>node.scrollWidth<=node.clientWidth));
 await page.keyboard.press('Escape');
 await reloadSelectedPlan(page, plan);
 await open.click();
 await links.nth(1).waitFor();
 const target=links.filter({hasText:'R2'});
 const url=new URL(await target.getAttribute('href'),page.url());
 assert.equal(url.pathname,'/testing/coverage.html');
 assert.equal(url.searchParams.get('requirement'),'R2');
 assert.equal(url.searchParams.get('combination'),'check|source=web');
 await target.press('Enter');
 await page.waitForURL(url.href);
 await page.locator('[id="check-check|source=web"]:focus').waitFor();
 assert.deepEqual(withStore(testDataDir,s=>s.loadPlans().plans[0]),saved);
 assert.deepEqual(errors,[]);
});

test('記録を見る：遅い応答が他ケースに残らず、対応なしと取得失敗を区別できる',{timeout:20000},async t=>{
 const {editor:page,plan,testDataDir,errors}=await setup(t,{id:'record-switch',runPass:true},layouts[1]);
 withStore(testDataDir,store=>{
  let active=plan;
  for(const caseId of plan.caseIds)active=store.recordPass({planId:plan.id,caseId,envId:'ios',
   performer:'佐藤',revision:active.revision,requestId:'save-'+caseId});
  store.saveCoverage({revision:0,requirements:[planRequirement('R1',store.load().cases.find(c=>c.id==='TC-1'))]});
 });
 const back=new URL('coverage.html?requirement=R1#cases',page.url());
 await page.goto(page.url()+'?plan='+plan.id+'&requirement=R1');
 const info=page.locator('.related-requirements');
 const delayed=Promise.withResolvers();
 await page.route('**/api/testing/coverage',route=>delayed.resolve(route),{times:1});
 await page.locator('#result-TC-1-ios').click();
 const first=await delayed.promise;
 assert.match(await page.locator('.record-body summary').innerText(),/現行本文と照合中/);
 await page.keyboard.press('Escape');
 await page.locator('#result-TC-2-ios').click();
 await info.filter({hasText:'対応なし'}).waitFor();
 const arrived=page.waitForResponse('**/api/testing/coverage');
 await first.continue();
 await (await arrived).finished();
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 assert.equal(await info.innerText(),'対応なし');
 await page.keyboard.press('Escape');
 await page.route('**/api/testing/coverage',route=>route.abort(),{times:1});
 await page.locator('#result-TC-1-ios').click();
 await info.filter({hasText:'取得できません'}).waitFor();
 assert.match(await page.locator('.record-body summary').innerText(),/現行本文の照合に失敗/);
 assert.doesNotMatch(await info.innerText(),/対応なし/);
 await page.locator('.record-body summary').click();
 assert.match(await page.locator('.record-body').innerText(),/登録した内容が見える/);
 await page.locator('#correct-result').click();
 await page.locator('#cancel-correction').click();
 await info.locator('a').waitFor();
 await page.keyboard.press('Escape');
 await page.getByRole('link',{name:'点検していた要求に戻る'}).click();
 await page.waitForURL(back.href);
 assert.deepEqual(errors,[]);
});

test('記録を見る：保存本文のない旧結果を現行の内容で埋めない',async t=>{
 const {editor:page,plan,testDataDir,errors}=await setup(t,{id:'legacy-record',runPass:true},layouts[1]);
 withStore(testDataDir,store=>recordFixture(store,plan));
 await page.reload();
 await page.locator('#plan-'+plan.id).click();
 await page.locator('#result-TC-1-windows').click();
 const modal=page.locator('#modal');
 assert.match(await modal.innerText(),/記録時の本文不明/);
 assert.doesNotMatch(await modal.innerText(),/予約を確認|一覧を開く|登録した内容が見える/);
 assert.equal(await modal.locator('#correct-result,#require-retest,#record-retest,#report-bug').count(),0);
 assert.deepEqual(errors,[]);
});

test('不合格から既存のバグを選び、再取得しても同じ番号を保って報告を開く',async t=>{
 const {editor:page,other,plan,errors}=await setup(t,{id:'existing-bug',runPass:true,report:true,existing:true},layouts[0]);
 const el=s=>page.locator(s);
 await el('#plan-'+plan.id).click();
 await el('#run-TC-1-windows').click();
 await el('#run-performer').fill('佐藤');
 await el('#toggle-failure').click();
 await el('#run-actual').fill('予約が見えない');
 await el('#record-pass .primary').click();
 // 別の担当が同じ不合格の新規報告を編集中に、こちらで既存の報告に関連付ける。
 await other.reload();
 await other.locator('#plan-'+plan.id).click();
 await other.locator('#failure-TC-1-windows').click();
 await other.locator('#report-bug').click();
 await other.locator('#report-failure').waitFor();
 await el('#find-bug').click();
 const query=el('#bug-query'),submit=el('#link-bug [type=submit]');
 await query.fill('予約');
 await el('#bug-count').filter({hasText:'2件'}).waitFor();
 await query.fill('#101');
 await el('#bug-options input').check();
 await el('#refresh-bugs').click();
 await el('#bug-options input:checked').waitFor();
 assert.equal(await query.inputValue(),'#101');
 assert.ok(await el('#modal').evaluate(m=>m.scrollWidth<=m.clientWidth+1));
 await query.fill('該当しない検索');
 assert.ok(await submit.isDisabled());
 await query.fill('予約');
 await el('.bug-option').filter({hasText:'#101'}).click();
 await page.route('**/plan-results/bug-link',r=>r.abort(),{times:1});
 await el('#refresh-bugs').click();
 await el('#bug-count').filter({hasText:'取得できません'}).waitFor();
 assert.ok(await submit.isDisabled());
 await el('#refresh-bugs').click();
 await el('#bug-options input:checked').waitFor();
 assert.equal(await query.inputValue(),'予約');
 await submit.press('Enter');
 await el('.bug-link').waitFor();
 const conflict=other.waitForResponse(r=>r.url().endsWith('/plan-results/bug') && r.request().method()==='POST');
 await other.locator('#report-failure [type=submit]').click();
 assert.equal((await conflict).status(),409);
 await other.locator('#reload-record').press('Enter');
 await other.locator('.bug-link').filter({hasText:'qa-fixture/reservations #101'}).waitFor();
 assert.equal(await other.locator('#report-failure,#report-bug,#find-bug').count(),0);
 await reloadSelectedPlan(page, plan);
 await el('#failure-TC-1-windows').press('Enter');
 await el('.bug-link').filter({hasText:'qa-fixture/reservations #101'}).waitFor();
 assert.equal(await el('#report-bug,#find-bug').count(),0);
 await el('.bug-link').click();
 await el('#detail h2').filter({hasText:'予約が表示されない'}).waitFor();
 assert.equal(await page.getByRole('link',{name:'元のテスト結果'}).count(),0);
 assert.deepEqual(errors,[]);
});

test('必須の組の候補判定から訂正履歴を開き、別タブとの競合でも編集値を保つ',async t=>{
 const {editor,other,testDataDir,plan,errors}=await setup(t,{id:'scope',runPass:true,reloadRecovery:'select'},layouts[0]);
 const corrected=withStore(testDataDir,store=>{
  const unit={planId:plan.id,caseId:'TC-1',envId:'windows'};
  const failed=store.recordFailure({...unit,performer:'田中',build:'C7',actual:'表示されない',requestId:'fail',revision:plan.revision});
  const pass=store.correctResult({...unit,corrector:'佐藤',status:'Passed',requestId:'fix',revision:failed.revision});
  const again=store.setRetest({...unit,required:true,requestId:'required',revision:pass.revision});
  store.recordRetest({...unit,performer:'田中',build:'C8',status:'Failed',actual:'別の判定',requestId:'again',revision:again.revision});
  return pass.history[0].id;
 });
 for(const page of [editor,other]){
  await page.reload();
  await page.locator('#plan-TP-1').click();
  await page.locator('#plan-title:focus').waitFor();
  await page.locator('#release-conditions').click();
  await page.locator('[name=candidateBuild]').fill('C7');
  await page.locator('[data-index="0"]').check();
 }
 const [evidence]=await Promise.all([editor.context().waitForEvent('page'),editor.locator('[data-verdict-for="0"] a').click()]);
 try {
  await evidence.locator('#modal[open] h3').waitFor({timeout:5000});
  const text=await evidence.locator('#modal').innerText();
  assert.ok(text.includes('履歴 #'+corrected));
  assert.match(text,/C7 · 合格/);
  assert.match(text,/佐藤/);
  assert.doesNotMatch(text,/別の判定/);
  await evidence.keyboard.press('Escape');
  await evidence.locator('#plan-title:focus').waitFor();
  const link=evidence.url();
  await selectPlan(evidence,'TP-1');
  assert.equal(evidence.url(),link);
  await selectPlan(evidence,'TP-2');
  await evidence.locator('#plan-title:focus').waitFor();
  assert.equal(await evidence.locator('#plan-title').innerText(),'通知の確認');
  const switched=new URL(evidence.url()).search;
  await evidence.reload();
  await evidence.locator('#plan-title').waitFor();
  assert.equal(switched,'?plan=TP-2');
  await evidence.locator('#plan-title:focus').waitFor();
  assert.equal(await evidence.locator('#plan-title').innerText(),'通知の確認');
  assert.equal(await evidence.locator('#modal[open]').count(),0);
 } finally {await evidence.close();}
 await other.locator('[name=candidateBuild]').fill('C8');
 await other.locator('#release-scope [type=submit]').click();
 await other.locator('#modal').waitFor({state:'hidden'});
 await editor.locator('#release-scope [type=submit]').click();
 await editor.getByText(/計画または公開条件が変更/).waitFor();
 await editor.getByText('保存済みの公開条件').click();
 assert.match(await editor.locator('[data-stored]').innerText(),/C8 · 必須 1件/);
 assert.equal(await editor.locator('[name=candidateBuild]').inputValue(),'C7');
 assert.ok(await editor.locator('[data-index="0"]').isChecked());
 await editor.keyboard.press('Escape');
 await editor.locator('#release-conditions:focus').waitFor();
 assert.deepEqual(errors,[]);
});
