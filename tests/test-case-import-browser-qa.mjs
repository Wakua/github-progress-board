import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createProgressServer } from '../server.mjs';
import { TestStore } from '../server/test-store.mjs';
import { createWorkbook } from '../dist/testing/plan-workbook.mjs';
import { proposal, recordFixture, save, seedCase } from './support/test-plan-fixture.mjs';

let browser;
before(async()=>{
  const modulePath=process.env.PLAYWRIGHT_MODULE;
  const {chromium}=await import(modulePath ? pathToFileURL(path.resolve(modulePath)).href : 'playwright');
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
});
after(async()=>browser?.close());

async function setup(t,width) {
  const dir=await mkdtemp(path.join(tmpdir(),'gpb189-browser-'));
  const testDataDir=path.join(dir,'cases');
  const store=new TestStore(testDataDir);
  const server=createProgressServer({repositories:[],testDataDir,dataDir:path.join(dir,'bugs')});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const context=await browser.newContext({viewport:{width,height:720}});
  const page=await context.newPage();
  context.setDefaultTimeout(7000);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  t.after(async()=>{
    await context.close();
    await new Promise(resolve=>server.close(resolve));
    await server.bugClosed;
    store.close();
    assert.equal(path.dirname(path.resolve(dir)),path.resolve(tmpdir()));
    assert.ok(path.basename(dir).startsWith('gpb189-browser-'));
    await rm(dir,{recursive:true,force:true});
    assert.deepEqual(errors,[]);
  });
  const capture=async(name)=>{
    const directory=process.env.CASE_IMPORT_SCREEN_DIR;
    if (!directory) return;
    await mkdir(directory,{recursive:true});
    await page.screenshot({path:path.join(directory,name),type:'jpeg',quality:65});
  };
  return {base,page,store,capture};
}

async function startImport(page,base) {
  await page.goto(base+'/testing/');
  await page.getByRole('button',{name:'一括取込',exact:true}).click();
}

async function paste(page) {
  await page.getByLabel('PICTやExcelの表').fill('OS\tブラウザー\nWindows\tChrome\nmacOS\tSafari');
  await page.getByRole('button',{name:'列を選ぶ',exact:true}).click();
  await page.getByText('共通の手順・期待結果',{exact:true}).click();
  await page.getByLabel('共通の手順',{exact:true}).fill('予約一覧を開く');
  await page.getByLabel('共通の期待結果',{exact:true}).fill('予約一覧が表示される');
  await page.getByRole('button',{name:'プレビュー',exact:true}).click();
  await page.getByRole('button',{name:'2件を登録',exact:true}).waitFor();
}

test('[CI-19-4] 名前だけの計画にPICTのケースを追加し、取り消しと復元を経て同じ計画へ戻せる',async t=>{
  const {base,page,store,capture}=await setup(t,800);
  await page.goto(base+'/testing/plans.html');
  await page.locator('#new').click();
  const name='予約アプリの組み合わせ確認';
  await page.getByLabel('計画名',{exact:true}).fill(name);
  await page.getByRole('button',{name:'下書きを保存',exact:true}).click();
  await page.getByRole('heading',{name,exact:true}).waitFor();
  const named=store.loadPlans().plans[0];
  assert.equal(named.name,name);
  assert.equal(named.version,'');
  assert.deepEqual(named.conditions,[]);
  assert.deepEqual(named.caseIds,[]);

  await page.reload();
  await page.locator('#plan-'+named.id).click();
  await page.getByRole('heading',{name,exact:true}).waitFor();
  await page.locator('#edit-plan').click();
  const version='2.1.0';
  await page.getByLabel('対象バージョン',{exact:true}).fill(version);
  await page.locator('#edit-basic').getByRole('button',{name:'保存',exact:true}).click();
  await page.locator('#edit-basic').waitFor({state:'hidden'});
  await page.locator('#manage-env').click();
  const conditions=page.getByRole('dialog',{name:'実施条件'});
  await conditions.locator('#new-os').selectOption('Windows');
  await conditions.getByLabel('OSバージョン').fill('11');
  await conditions.getByRole('button',{name:'条件を追加',exact:true}).click();
  await conditions.getByText('Windows 11 / なし（共通）',{exact:true}).waitFor();
  await conditions.getByRole('button',{name:'閉じる',exact:true}).click();
  const plan=store.loadPlans().plans[0];
  assert.equal(plan.id,named.id);
  assert.equal(plan.version,version);
  assert.deepEqual(plan.caseIds,[]);
  await startImport(page,base);
  await paste(page);
  await page.getByRole('button',{name:'キャンセル',exact:true}).click();
  await page.waitForURL(base+'/testing/');
  assert.deepEqual(store.listCaseImports().imports,[]);
  await page.getByRole('button',{name:'一括取込',exact:true}).click();
  await paste(page);
  await page.getByLabel('Activeの追加先').selectOption(plan.id);
  await capture('after-02-pict-preview.jpg');
  await page.getByRole('button',{name:'2件を登録',exact:true}).click();
  await page.getByText('2件を登録しました · 計画に2件追加',{exact:true}).waitFor();
  const imported=store.loadPlans().plans[0];
  assert.equal(imported.id,plan.id);
  assert.equal(imported.caseIds.length,2);
  assert.ok(imported.results.every(row=>row.status==='Not Run' && row.recordedAt===null));
  await page.getByRole('button',{name:'この取込を取り消す',exact:true}).click();
  await page.getByText('一覧から隠す 2件 · 計画から外す 2件 · 残す 0件',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement?.textContent),'キャンセル');
  await capture('after-03-undo-preview.jpg');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(()=>document.activeElement?.textContent),'この取込を取り消す');
  await page.keyboard.press('Enter');
  await page.getByRole('button',{name:'取り消す',exact:true}).click();
  await page.getByText('2件を取り消しました',{exact:true}).waitFor();
  await page.waitForFunction(()=>document.activeElement?.id==='import-heading-1');

  const planPage=await page.context().newPage();
  await planPage.goto(base+'/testing/plans.html');
  try { await planPage.locator('#plan-'+plan.id).click(); }
  catch (cause) { throw new Error(await planPage.locator('body').innerText(),{cause}); }
  await planPage.getByText('ケースはありません。',{exact:true}).waitFor();
  const retained=store.loadPlans().plans[0];
  assert.deepEqual([retained.id,retained.name,retained.version,retained.conditions],[plan.id,name,version,plan.conditions]);
  assert.deepEqual(retained.caseIds,[]);
  assert.deepEqual(retained.results,[]);
  assert.ok(retained.history.some(entry=>entry.text.startsWith('ケースを除外')));
  assert.ok(retained.history.some(entry=>entry.text==='対象バージョンを設定：'+version));
  assert.deepEqual(retained.history.slice(-named.history.length),named.history);
  assert.equal(await planPage.getByRole('button',{name:'実施を開始',exact:true}).isEnabled(),false);
  assert.equal(await planPage.getByRole('button',{name:'計画を完了',exact:true}).count(),0);
  assert.equal(await planPage.getByRole('button',{name:'＋ ケースを追加',exact:true}).isEnabled(),true);
  assert.equal(await planPage.getByRole('heading',{name:plan.name,exact:true}).isVisible(),true);
  if (process.env.CASE_IMPORT_SCREEN_DIR) await planPage.screenshot({path:path.join(process.env.CASE_IMPORT_SCREEN_DIR,'after-04-retained-plan.jpg'),type:'jpeg',quality:65});
  await planPage.close();

  await page.getByRole('button',{name:'取り消したケースを戻す',exact:true}).click();
  await page.getByRole('button',{name:'ケースを戻す',exact:true}).click();
  await page.getByText('2件を一覧に戻しました',{exact:true}).waitFor();
  assert.deepEqual(store.loadPlans().plans[0].caseIds,[]);
  await page.getByRole('button',{name:'計画へ追加',exact:true}).click();
  await page.getByRole('button',{name:'2件を追加',exact:true}).click();
  await page.getByText('計画に2件追加しました',{exact:true}).waitFor();
  const restored=store.loadPlans().plans[0];
  assert.equal(store.listCaseImports().imports[0].hidden,0);
  assert.equal(restored.id,named.id);
  assert.deepEqual(restored.caseIds,imported.caseIds);
  assert.equal(restored.results.length,2);
  assert.ok(restored.history.length>retained.history.length);
});

test('[CI-09-1] 狭い画面でExcelの列を対応づけ、Draftをプレビューできる',async t=>{
  const {base,page,store,capture}=await setup(t,390);
  await startImport(page,base);
  const workbook=createWorkbook([{values:['観点','分類']},{values:['予約通知','予約']}]);
  await page.getByLabel('Excelファイル（.xlsx）').setInputFiles({name:'観点.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from(await new Blob(workbook).arrayBuffer())});
  const sheet=page.getByLabel('ワークシート');
  await sheet.waitFor();
  assert.equal(await sheet.locator('option').count(),1);
  await page.getByRole('button',{name:'Excelの列を選ぶ',exact:true}).click();
  try { assert.equal(await page.getByLabel('観点',{exact:true}).inputValue(),'title'); }
  catch (cause) { throw new Error(await page.locator('body').innerText(),{cause}); }
  assert.equal(await page.getByLabel('分類',{exact:true}).inputValue(),'category');
  await page.getByRole('button',{name:'プレビュー',exact:true}).click();
  await page.getByText('予約通知 · Draft',{exact:true}).waitFor();
  assert.deepEqual(await page.locator('.import-entry summary').allTextContents(),['予約通知 · Draft']);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
  await capture('after-05-excel-narrow.jpg');
  await page.getByRole('button',{name:'1件を登録',exact:true}).click();
  await page.getByText('1件を登録しました',{exact:true}).waitFor();
  assert.equal(store.load().cases.at(-1).category,'予約');
});

test('[CI-09-3][CI-09-4] Excel貼り付けの列対応と、差し替え失敗後のシート選択を確認する',async t=>{
  const {base,page,store,capture}=await setup(t,800);
  await startImport(page,base);
  await page.getByLabel('貼り付け元').selectOption('Excel');
  const text='観点\t重要度\t調査メモ\n予約通知\t高\t取込対象外';
  await page.getByLabel('PICTやExcelの表').fill(text);
  await capture('after-06-excel-paste.jpg');
  await page.getByRole('button',{name:'列を選ぶ',exact:true}).click();
  assert.equal(await page.getByLabel('観点',{exact:true}).inputValue(),'title');
  assert.equal(await page.getByLabel('重要度',{exact:true}).inputValue(),'priority');
  assert.equal(await page.getByLabel('調査メモ',{exact:true}).inputValue(),'');
  await page.getByRole('button',{name:'戻る',exact:true}).click();
  assert.equal(await page.getByLabel('貼り付け元').inputValue(),'Excel');
  assert.equal(await page.getByLabel('PICTやExcelの表').inputValue(),text);
  const workbook=createWorkbook([{values:['観点','重要度']},{values:[]},{values:['通知','不正']}]);
  const buffer=Buffer.from(await new Blob(workbook).arrayBuffer());
  const excel=(name,bytes)=>({name,mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:bytes});
  await page.getByLabel('Excelファイル（.xlsx）').setInputFiles(excel('観点.xlsx',buffer));
  await page.getByLabel('ワークシート').waitFor();
  await page.getByRole('button',{name:'Excelの列を選ぶ',exact:true}).click();
  await page.getByRole('button',{name:'プレビュー',exact:true}).click();
  await page.getByText('3行目の優先度を確認してください。',{exact:true}).waitFor();
  await page.getByRole('button',{name:'戻る',exact:true}).click();

  const brokenSheet=Buffer.from(buffer);
  const entryName=Buffer.from('xl/worksheets/sheet1.xml');
  const centralName=brokenSheet.lastIndexOf(entryName);
  assert.equal(brokenSheet.readUInt32LE(centralName-46),0x02014b50);
  brokenSheet.writeUInt16LE(8,centralName-46+10);
  await page.getByLabel('別のExcelファイルを選ぶ').setInputFiles(excel('破損シート.xlsx',brokenSheet));
  await page.getByRole('button',{name:'Excelの列を選ぶ',exact:true}).click();
  await page.getByText('Excelのシートを読み取れません。開けるシートを選び直してください。',{exact:true}).waitFor();
  assert.deepEqual(store.listCaseImports().imports,[]);
  assert.deepEqual(store.load().cases,[]);
  await page.getByLabel('別のExcelファイルを選ぶ').setInputFiles(excel('破損ファイル.xlsx',Buffer.from('broken')));
  await page.getByLabel('Excelファイル（.xlsx）').waitFor();
  assert.equal(await page.getByLabel('ワークシート').count(),0);
  assert.equal(await page.getByRole('button',{name:'Excelの列を選ぶ',exact:true}).count(),0);
  assert.deepEqual(store.load().cases,[]);
  assert.deepEqual(store.listCaseImports().imports,[]);
});

test('取り消しの確認画面と保存結果が、実施済みと別の下書きで利用中のケースを守る',async t=>{
  const {base,page,store,capture}=await setup(t,800);
  const target=save(store,proposal(store,[]));
  const active=title=>({title,steps:'予約を開く',expected:'一覧が見える',status:'Active'});
  store.actOnCaseImport({
    action:'import',source:'PICT',cases:[active('実施済み'),active('別の計画で利用'),active('未実施')],
    planId:target.id,requestId:'browser-protected'
  });
  const [recorded,reused,unused]=store.load().cases;
  const other=save(store,{...proposal(store,[reused],[]),name:'実施条件が未設定の下書き'});
  const number=id=>Number(id.slice(3));
  store.db.prepare("UPDATE plan_units SET status='Failed',performed_by='架空の担当者',performed_at='2026-11-30',recorded_at='2026-11-30' WHERE plan_id=? AND case_id=?")
    .run(number(target.id),number(recorded.id));
  await startImport(page,base);
  await page.getByRole('button',{name:'取込履歴',exact:true}).click();
  await page.getByRole('button',{name:'この取込を取り消す',exact:true}).click();
  await page.getByText('一覧から隠す 1件 · 計画から外す 1件 · 残す 2件',{exact:true}).waitFor();
  await capture('after-07-protected-undo.jpg');
  await page.getByRole('button',{name:'取り消す',exact:true}).click();
  await page.getByText('1件を取り消しました · 2件を保持',{exact:true}).waitFor();
  const {plans}=store.loadPlans();
  assert.deepEqual(plans.find(plan=>plan.id===other.id),other);
  const updated=plans.find(plan=>plan.id===target.id);
  assert.deepEqual(updated.caseIds,[recorded.id,reused.id]);
  assert.equal(updated.results.find(row=>row.caseId===recorded.id).status,'Failed');
  assert.equal(store.load().cases.some(item=>item.id===unused.id),false);
});

// The two synthetic Excel files contain matching dates stored with different date systems.
for (const [ids,dateSystem,firstDate,invalidDate] of [
  ['[CI-07-7][CI-08-4]',1900,'1900-01-01','60.5'],
  ['[CI-07-8]',1904,'1904-01-01','-1']
]) {
  test(ids+' Excelの'+dateSystem+'年方式で日付・時刻をプレビューから登録して再読込できる',async t=>{
    const {base,page,store,capture}=await setup(t,800);
    const expected=[
      ['日付と時刻','2026-12-16','12:34:56'],
      ['日時と割合','2026-12-16 07:08:09','0.125'],
      ['無効な日付と小数',invalidDate,'12.5'],
      ['文字列と小数秒','45992','12:00:01.250'],
      ['日付方式の起点と経過時間',firstDate,'1.5']
    ];
    await startImport(page,base);
    const input=new URL('./fixtures/case-import-dates-'+dateSystem+'.xlsx',import.meta.url);
    await page.getByLabel('Excelファイル（.xlsx）').setInputFiles(fileURLToPath(input));
    await page.getByRole('button',{name:'Excelの列を選ぶ',exact:true}).click();
    await page.getByRole('button',{name:'プレビュー',exact:true}).click();

    const rows=page.locator('.import-entry details');
    for (const [title] of expected.slice(0,2)) await page.getByText(title+' · Draft',{exact:true}).click();
    await capture('excel-dates-'+dateSystem+'-preview.jpg');
    for (const [index,[title,preconditions,notes]] of expected.entries()) {
      const summary=rows.nth(index).locator('summary');
      assert.equal(await summary.textContent(),title+' · Draft');
      if (index>=2) await summary.click();
      assert.deepEqual(await rows.nth(index).locator('dd').allTextContents(),[preconditions,notes]);
    }
    await page.getByRole('button',{name:'5件を登録',exact:true}).click();
    await page.getByText('5件を登録しました',{exact:true}).waitFor();
    assert.deepEqual(store.load().cases.map(record=>[record.title,record.preconditions,record.notes]),expected);

    await page.getByRole('link',{name:'テストケース',exact:true}).click();
    await page.getByText('日付と時刻',{exact:true}).click();
    await page.getByText('補足',{exact:true}).click();
    assert.equal(await page.getByLabel('事前条件',{exact:true}).inputValue(),expected[0][1]);
    assert.equal(await page.getByLabel('備考',{exact:true}).inputValue(),expected[0][2]);
    await page.getByLabel('事前条件',{exact:true}).scrollIntoViewIfNeeded();
    await capture('excel-dates-'+dateSystem+'-reloaded-date.jpg');
    await page.getByLabel('備考',{exact:true}).scrollIntoViewIfNeeded();
    await capture('excel-dates-'+dateSystem+'-reloaded.jpg');
  });
}


const importButton=(page,name)=>page.getByRole('button',{name,exact:true});
const importText=(page,value)=>page.getByText(value,{exact:true});

test('[CI-09-2] 2番目のワークシートからだけ1行ずつ登録候補を作る',async t=>{
  const {base,page,store}=await setup(t,800);
  await startImport(page,base);
  const fixture=new URL('./fixtures/case-import-two-sheets.xlsx',import.meta.url);
  await page.getByLabel('Excelファイル（.xlsx）').setInputFiles(fileURLToPath(fixture));
  const sheets=page.getByLabel('ワークシート');
  await sheets.waitFor();
  assert.deepEqual(await sheets.locator('option').allTextContents(),['午前','午後']);
  await sheets.selectOption({index:1});
  await importButton(page,'Excelの列を選ぶ').click();
  await importButton(page,'プレビュー').click();
  await importText(page,'予約の変更 · Draft').waitFor();
  assert.deepEqual(await page.locator('.import-entry summary').allTextContents(),['予約の変更 · Draft','予約の取消 · Draft']);
  await importButton(page,'2件を登録').click();
  await importText(page,'2件を登録しました').waitFor();
  assert.deepEqual(store.load().cases.map(item=>item.title),['予約の変更','予約の取消']);
});

for (const [id,count,activeCount,cancel] of [
  ['CI-10-1',2,1,true],
  ['CI-10-2',11,1,false],
  ['CI-10-3',2,0,false],
  ['CI-10-4',11,0,false]
]) {
  test('['+id+'] '+count+'件のプレビューで状態、追加先、未保存を確認する',async t=>{
    const {base,page,store}=await setup(t,800);
    const plan=save(store,proposal(store,[]));
    const input=Array.from({length:count},(_,index)=>{
      const active=index<activeCount;
      return ['予約 '+(index+1),active?'予約一覧を開く':'',active?'一覧が表示される':'',
        active?'Active':'Draft','確認内容 '+(index+1)].join('\t');
    });
    await startImport(page,base);
    await page.getByLabel('貼り付け元').selectOption('Excel');
    await page.getByLabel('PICTやExcelの表').fill(['タイトル\t手順\t期待結果\t状態\t備考',...input].join('\n'));
    await importButton(page,'列を選ぶ').click();
    await importButton(page,'プレビュー').click();
    const counts=activeCount?'1件 Active · '+(count-1)+'件 Draft':count+'件 Draft';
    await importText(page,counts).waitFor();
    const summaries=page.locator('.import-entry summary');
    assert.equal(await summaries.count(),Math.min(count,10));
    if (count===11) {
      await importButton(page,'全11件を表示').click();
      assert.equal(await summaries.count(),11);
      await summaries.nth(10).click();
      await importText(page,'確認内容 11').waitFor();
    }
    assert.deepEqual(await summaries.allTextContents(),input.map((_,index)=>
      '予約 '+(index+1)+' · '+(index<activeCount?'Active':'Draft')));
    const target=page.getByLabel('Activeの追加先');
    if (activeCount) {
      await target.selectOption(plan.id);
      assert.equal(await target.inputValue(),plan.id);
    } else assert.equal(await target.count(),0);
    if (cancel) {
      await importButton(page,'キャンセル').click();
      await page.waitForURL(base+'/testing/');
    }
    assert.deepEqual(store.load().cases,[]);
    assert.deepEqual(store.listCaseImports().imports,[]);
    assert.deepEqual(store.loadPlans().plans,[plan]);
  });
}

test('[CI-19-1][CI-19-2][CI-19-3][CI-20-1] 取込履歴から取消の件数を確認し、キャンセル・Escape・確定を区別する',async t=>{
  const {base,page,store}=await setup(t,800);
  const plan=save(store,proposal(store,[]));
  store.actOnCaseImport({
    action:'import',source:'PICT',planId:plan.id,requestId:'undo-dialog',
    cases:[{title:'予約を確認',steps:'一覧を開く',expected:'一覧が表示される',status:'Active'}]
  });
  const history=store.listCaseImports().imports;
  assert.equal(history.length,1);
  const cases=store.load().cases;
  const plans=store.loadPlans().plans;
  await startImport(page,base);
  await importButton(page,'取込履歴').click();
  const heading=page.locator('#import-heading-'+history[0].id);
  await heading.waitFor();
  const undo=importButton(heading.locator('..'),'この取込を取り消す');
  const dialog=page.getByRole('dialog',{name:'この取込を取り消す'});
  for (const close of [
    ()=>importButton(dialog,'キャンセル').click(),
    ()=>page.keyboard.press('Escape')
  ]) {
    await undo.click();
    await importText(dialog,'一覧から隠す 1件 · 計画から外す 1件 · 残す 0件').waitFor();
    await close();
    await dialog.waitFor({state:'hidden'});
    assert.deepEqual(store.listCaseImports().imports,history);
    assert.deepEqual(store.load().cases,cases);
    assert.deepEqual(store.loadPlans().plans,plans);
  }
  await undo.click();
  await importText(dialog,'一覧から隠す 1件 · 計画から外す 1件 · 残す 0件').waitFor();
  await importButton(dialog,'取り消す').click();
  await importText(page,'1件を取り消しました').waitFor();
  const [cancelled]=store.listCaseImports().imports;
  assert.equal(cancelled.id,history[0].id);
  assert.equal(cancelled.hidden,1);
});

test('[CI-19-5] 元の計画が完了した取込を復元し、別の下書き計画を選んで追加する',async t=>{
  const {base,page,store}=await setup(t,800);
  const keeper=seedCase(store,'元の計画で実施する予約確認');
  const original=save(store,{...proposal(store,[keeper]),name:'元の計画'});
  const destination=save(store,{...proposal(store,[]),name:'追加する計画'});
  store.actOnCaseImport({
    action:'import',source:'Excel',planId:original.id,requestId:'restore-other',
    cases:[{title:'復元する予約確認',steps:'一覧を開く',expected:'一覧が表示される',status:'Active'}]
  });
  const imported=store.load().cases.find(item=>item.title==='復元する予約確認');
  const currentPlan=id=>store.loadPlans().plans.find(item=>item.id===id);
  assert.ok(currentPlan(original.id).caseIds.includes(imported.id));
  await startImport(page,base);
  await importButton(page,'取込履歴').click();
  await importButton(page,'この取込を取り消す').click();
  await importButton(page,'取り消す').click();
  await importText(page,'1件を取り消しました').waitFor();
  assert.equal(store.load().cases.some(item=>item.id===imported.id),false);
  const started=save(store,{...currentPlan(original.id),state:'In Progress'});
  const recorded=recordFixture(store,started);
  const completed=save(store,{...recorded,state:'Completed'},{acknowledgeWarnings:true});
  assert.equal(completed.state,'Completed');

  await startImport(page,base);
  await importButton(page,'取込履歴').click();
  await importButton(page,'取り消したケースを戻す').click();
  await importButton(page,'ケースを戻す').click();
  await importText(page,'1件を一覧に戻しました').waitFor();
  await importButton(page,'計画へ追加').click();
  const addDialog=page.getByRole('dialog',{name:'Activeのケースを計画へ追加'});
  const target=addDialog.getByRole('combobox');
  await target.waitFor();
  assert.deepEqual(await target.locator('option').evaluateAll(options=>options.map(option=>option.value)),['',destination.id]);
  await target.selectOption(destination.id);
  await importButton(page,'1件を追加').click();
  await importText(page,'計画に1件追加しました').waitFor();
  assert.equal(store.listCaseImports().imports[0].hidden,0);
  assert.ok(store.load().cases.some(item=>item.id===imported.id));
  assert.deepEqual(currentPlan(destination.id).caseIds,[imported.id]);
  assert.deepEqual(currentPlan(original.id),completed);
});
