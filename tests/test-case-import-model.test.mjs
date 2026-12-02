import test from 'node:test';
import assert from 'node:assert/strict';
import { readTable, prepareImportRows, suggestMapping, caseImportRequestTooLarge } from '../dist/testing/case-import-model.mjs';

test('PICTの列名でタイトルと実際の組み合わせを作り、共通の手順を使える',()=>{
  const table=readTable('\uFEFFOS\tブラウザー\r\nWindows\tChrome\r\nmacOS\tSafari\r\n');
  const mapping=suggestMapping(table.headers,'PICT');
  const actual=prepareImportRows(table,mapping,{steps:'サイトを開く',expected:'見える'});
  assert.deepEqual(actual[0],{title:'OS=Windows / ブラウザー=Chrome',preconditions:'OS=Windows\nブラウザー=Chrome',steps:'サイトを開く',expected:'見える',status:'Active'});
  assert.equal(prepareImportRows(table,mapping)[1].status,'Draft');
});

test('Excelの列対応は空欄を補完せず、引用符で括ったタブと改行をそのまま読む',()=>{
  const table=readTable('観点\t操作手順\t期待結果\t重要度\n予約\t"一覧を開く\n行を選ぶ"\t"予約を ""保存""\t 確認"\t高\n編集\t開く\t\t低');
  const cases=prepareImportRows(table,suggestMapping(table.headers,'Excel'));
  assert.deepEqual(cases,[
    {title:'予約',steps:'一覧を開く\n行を選ぶ',expected:'予約を "保存"\t 確認',priority:'High',status:'Active'},
    {title:'編集',steps:'開く',expected:'',priority:'Low',status:'Draft'}
  ]);
});

test('PICTの因子名がケースの属性名と同じでも組み合わせとして残す',()=>{
  const table=readTable('Type\tstatus\tpriority\n予約\t新規\t最優先');
  const mapping=suggestMapping(table.headers,'PICT');
  assert.deepEqual(mapping,['parameters','parameters','parameters']);
  const [item]=prepareImportRows(table,mapping,{steps:'開く',expected:'表示される'});
  assert.equal(item.title,'Type=予約 / status=新規 / priority=最優先');
  assert.equal(item.preconditions,'Type=予約\nstatus=新規\npriority=最優先');
  assert.equal(item.status,'Active');
  assert.deepEqual(suggestMapping([...table.headers,'余分な列'],'Excel'),['type','status','priority','']);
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
