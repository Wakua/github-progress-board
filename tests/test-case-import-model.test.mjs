import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCaseValues } from '../server/test-case-values.mjs';
import { readTable, prepareImportRows, suggestMapping, caseImportRequestTooLarge } from '../dist/testing/case-import-model.mjs';

test('[CI-01-1][CI-02-2] BOM付きCRLFのPICT入力は2行を読み、未知の列名を組み合わせに割り当てる',()=>{
  const table=readTable('\uFEFFOS\tブラウザー\r\nWindows\tChrome\r\nmacOS\tSafari\r\n');
  assert.deepEqual(table.headers,['OS','ブラウザー']);
  assert.deepEqual(table.rows,[['Windows','Chrome'],['macOS','Safari']]);
  const mapping = suggestMapping(table.headers, 'PICT');
  assert.deepEqual(mapping, ['parameters', 'parameters']);
  assert.equal(prepareImportRows(table, mapping).length, 2);
});

test('PICTの列名でタイトルと実際の組み合わせを作り、共通の手順を使える',()=>{
  const table=readTable('\uFEFFOS\tブラウザー\r\nWindows\tChrome\r\nmacOS\tSafari\r\n');
  const mapping=suggestMapping(table.headers,'PICT');
  const actual=prepareImportRows(table,mapping,{steps:'サイトを開く',expected:'見える'});
  // Q-01・Q-08の既存の挙動は、決定表の合否から外して確認する。
  assert.deepEqual(actual[0],{title:'OS=Windows / ブラウザー=Chrome',preconditions:'OS=Windows\nブラウザー=Chrome',steps:'サイトを開く',expected:'見える',status:'Active'});
  assert.deepEqual(actual.map(row=>row.preconditions),['OS=Windows\nブラウザー=Chrome','OS=macOS\nブラウザー=Safari']);
  assert.equal(prepareImportRows(table,mapping)[1].status,'Draft');
});

test('[CI-01-2] LFのExcel貼り付けで引用符内の改行、タブ、引用符を保つ',()=>{
  const table=readTable('タイトル\t手順\t期待結果\n予約\t"一覧を開く\n行を選ぶ"\t"予約を ""保存""\t 確認"\n変更\t予約を開く\t変更を表示');
  assert.deepEqual(table.rows,[
    ['予約','一覧を開く\n行を選ぶ','予約を "保存"\t 確認'],
    ['変更','予約を開く','変更を表示']
  ]);
  const rows=prepareImportRows(table,suggestMapping(table.headers,'Excel'));
  assert.deepEqual(rows.map(row=>[row.title,row.steps,row.expected]),table.rows);
});

test('Excelの列対応は空欄を補完せず、引用符で括ったタブと改行をそのまま読む',()=>{
  const table=readTable('観点\t操作手順\t期待結果\t重要度\n予約\t"一覧を開く\n行を選ぶ"\t"予約を ""保存""\t 確認"\t高\n編集\t開く\t\t低');
  assert.deepEqual(table.rows,[
    ['予約','一覧を開く\n行を選ぶ','予約を "保存"\t 確認','高'],
    ['編集','開く','','低']
  ]);
  const cases=prepareImportRows(table,suggestMapping(table.headers,'Excel'));
  assert.deepEqual(cases,[
    {title:'予約',steps:'一覧を開く\n行を選ぶ',expected:'予約を "保存"\t 確認',priority:'High',status:'Active'},
    {title:'編集',steps:'開く',expected:'',priority:'Low',status:'Draft'}
  ]);
});

test('[CI-02-1] PICTの因子名がケースの項目名と同じでも組み合わせに初期対応する',()=>{
  const table=readTable('Type\tstatus\tpriority\n予約\t新規\t最優先');
  assert.deepEqual(suggestMapping(table.headers,'PICT'),['parameters','parameters','parameters']);
});

test('PICTの既存形式で項目名と同じ因子からタイトルと事前条件を作る',()=>{
  const table=readTable('Type\tstatus\tpriority\n予約\t新規\t最優先');
  const mapping=suggestMapping(table.headers,'PICT');
  const [item]=prepareImportRows(table,mapping,{steps:'開く',expected:'表示される'});
  assert.equal(item.title,'Type=予約 / status=新規 / priority=最優先');
  assert.equal(item.preconditions,'Type=予約\nstatus=新規\npriority=最優先');
  assert.equal(item.status,'Active');
});

test('Excelの項目名を対応づけ、余分な列を取り込まない初期値にする',()=>{
  assert.deepEqual(suggestMapping(['Type','status','priority','余分な列'],'Excel'),['type','status','priority','']);
});

test('貼り付けのエラーは空行と引用符内の改行を含めた行番号を示す',()=>{
  const table=readTable('観点\t重要度\r\n\r\n"予約\r\n通知"\t高\r\n\r\n編集\t誤記');
  assert.deepEqual(table.rowNumbers,[3,6]);
  assert.throws(()=>prepareImportRows(table,suggestMapping(table.headers,'Excel')),/6行目の優先度/);
});

test('共通の手順を展開したJSONはUTF-8のバイト数で上限を判定する',()=>{
  const table=readTable('画面\n'+Array.from({length:500},(_,i)=>'確認'+i).join('\n'));
  const rows=prepareImportRows(table,['parameters'],{steps:'確'.repeat(3000),expected:'表示される'});
  const request={action:'import',source:'PICT',cases:rows,planId:null,requestId:'fixture'};
  assert.equal(caseImportRequestTooLarge({...request,cases:rows.slice(0,1)}),false);
  assert.equal(caseImportRequestTooLarge(request),true);
});

test('重複割当と余分な引用符は登録前に検出する',()=>{
  assert.throws(()=>readTable('OS\tアプリ\n"Windows"x\tChrome'),/引用符/);
  const table=readTable('観点\t対象\n予約\t一覧');
  assert.throws(()=>prepareImportRows(table,['title','title']),/同じ項目/);
  assert.throws(()=>prepareImportRows(table,['','']),/取り込む値/);
});


test('[CI-03-1] 対応づけた全列の値を登録内容に入れる',()=>{
  const table=readTable('観点\t操作手順\t期待結果\t分類\n予約\t一覧を開く\t予約を表示\t予約管理');
  const [row]=prepareImportRows(table,['title','steps','expected','category']);
  assert.deepEqual(
    {title:row.title,steps:row.steps,expected:row.expected,category:row.category},
    {title:'予約',steps:'一覧を開く',expected:'予約を表示',category:'予約管理'}
  );
});

test('[CI-03-2] 取り込まない列の値を登録内容から外す',()=>{
  const table=readTable('観点\t手順\t期待結果\t状態\t備考\n予約\t一覧を開く\t予約を表示\tDraft\t取込対象外');
  const [row]=prepareImportRows(table,['title','steps','expected','status','']);
  assert.deepEqual(row,{title:'予約',steps:'一覧を開く',expected:'予約を表示',status:'Draft'});
});

test('[CI-04-1] 状態を指定しない行も入力した手順と期待結果を保持する',()=>{
  const table=readTable('タイトル\t手順\t期待結果\n予約\t一覧を開く\t予約を表示');
  const [row]=prepareImportRows(table,['title','steps','expected']);
  assert.equal(row.steps,'一覧を開く');
  assert.equal(row.expected,'予約を表示');
});

for (const [id,steps,expected,inputStatus] of [
  ['CI-04-2','一覧を開く','','Active'],
  ['CI-04-3','','予約を表示','Active'],
  ['CI-04-4','','','']
]) {
  test('['+id+'] 手順と期待結果がそろわない行は入力値を保ったDraftになる',()=>{
    const table=readTable('タイトル\t手順\t期待結果\t状態\n'+['予約',steps,expected,inputStatus].join('\t'));
    const [row]=prepareImportRows(table,['title','steps','expected','status']);
    assert.deepEqual(row,{title:'予約',steps,expected,status:'Draft'});
  });
}

test('[CI-05-1] 行が空欄なら共通の手順と期待結果を使い、指定した優先度を保持する',()=>{
  const table=readTable('タイトル\t手順\t期待結果\t優先度\n予約\t\t\tHigh');
  const shared={steps:'一覧を開く',expected:'予約を表示'};
  const [row]=prepareImportRows(table,['title','steps','expected','priority'],shared);
  assert.deepEqual(
    {title:row.title,steps:row.steps,expected:row.expected,priority:row.priority},
    {title:'予約',...shared,priority:'High'}
  );
  assert.equal(normalizeCaseValues({...row,id:'TC-1'}).priority,'High');
});

test('[CI-05-2] 手順と期待結果がそろっていても誤記した優先度を拒否する',()=>{
  const table=readTable('タイトル\t手順\t期待結果\t優先度\n予約\t一覧を開く\t予約を表示\t最優先');
  assert.throws(()=>prepareImportRows(table,['title','steps','expected','priority']),/2行目の優先度/);
});

test('[CI-05-3] 共通入力も行の値もなければ、手順・期待結果・優先度が空のDraftになる',()=>{
  const table=readTable('タイトル\t手順\t期待結果\t優先度\n予約\t\t\t');
  const [row]=prepareImportRows(table,['title','steps','expected','priority']);
  assert.deepEqual(row,{title:'予約',steps:'',expected:'',status:'Draft'});
  const validated=normalizeCaseValues({...row,id:'TC-1'});
  assert.deepEqual([validated.steps,validated.expected,validated.priority,validated.status],['','','','Draft']);
});

for (const [key,label,limit,acceptedId,rejectedId] of [
  ['title','タイトル',500,'CI-06-1','CI-06-2'],
  ['category','カテゴリ',120,'CI-06-3','CI-06-4'],
  ['reference','関連する仕様',2000,'CI-06-5','CI-06-6'],
  ['steps','手順',20000,'CI-06-7','CI-06-8']
]) {
  const rowAtLength=length=>{
    const fields={title:'予約',steps:'一覧を開く',expected:'予約を表示',[key]:'予'.repeat(length)};
    const mapping=Object.keys(fields);
    const table=readTable(mapping.join('\t')+'\n'+Object.values(fields).join('\t'));
    return ()=>prepareImportRows(table,mapping);
  };
  test('['+acceptedId+'] '+label+'の上限'+limit+'文字を保持する',()=>{
    const [row]=rowAtLength(limit)();
    assert.equal(row[key],'予'.repeat(limit));
    assert.ok(row.steps && row.expected);
    assert.equal(normalizeCaseValues({...row,id:'TC-1'})[key],row[key]);
  });
  test('['+rejectedId+'] '+label+'の上限を1文字超えた行を拒否する',()=>{
    assert.throws(rowAtLength(limit+1),new RegExp('2行目の'+label+'が長すぎる'));
  });
}
