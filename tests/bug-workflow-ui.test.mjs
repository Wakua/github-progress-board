import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createBugDom,loadBugApp} from './support/bug-ui.mjs';
import {createFilterPanelStub} from './filter-panel-stub.mjs';
import * as view from '../dist/bugs/view.mjs';

// 実際の画面のコードの「対応状況と次の操作」の帯を、擬似DOMと偽のAPIで動かし、入力欄の開き方と送信を検証する。
const report=(overrides={})=>({id:'r1',title:'予約一覧が更新されない',status:'received',revision:3,targetVersion:'',developerNote:'',isOwn:true,...overrides});

function fixture({role='admin',shared=false,fail=null,loadRoles=async()=>null,reports=[],detailError='',listError=''}={}) {
  const requests=[],routes=[];
  let timer;
  const {node,document}=createBugDom();
  Object.defineProperty(node('#report-form'),'elements',{value:{files:{}}});
  const fetch=async (url,options={})=>{
    const route=url.replace('/api/bugs/','');
    routes.push(route);
    if(route==='reports')return{ok:!listError,status:listError?503:200,json:async()=>({reports,error:listError})};
    if(route==='reports/r1'&&detailError)return{ok:false,status:503,json:async()=>({error:detailError})};
    requests.push({route,body:JSON.parse(options.body)});
    if(fail)return{ok:false,status:fail.status,json:async()=>({error:fail.error})};
    return{ok:true,status:200,json:async()=>({matchesTarget:true})};
  };
  const panel=createFilterPanelStub();
  const context=vm.createContext({...view,mountFilterPanel:panel.mountFilterPanel,mountTagRoles:()=>({load:()=>{routes.push('tag-roles');return loadRoles();},tags:()=>[]}),document,fetch,URL,location:{href:'http://127.0.0.1:4327/bugs/'},crypto:{randomUUID:()=>'request-1'},
    setTimeout:(callback,ms)=>{timer={callback,ms};return timer;},clearTimeout:()=>{timer=null;}});
  loadBugApp(context);
  vm.runInContext('actor={id:"local-shared",role:"'+role+'",shared:'+shared+',github:{enabled:false}};',context);
  if(detailError)vm.runInContext('selected="r1";document.querySelector("#detail").classList.add("mobile-open");',context);
  return {
    routes,notify:context.notice,
    tick:async()=>{assert.equal(timer?.ms,5000);await timer.callback();},
    setFailure:value=>{fail=value;},
    setListError:value=>{listError=value;},
    document,requests,notice:()=>node('#notice').textContent,warning:()=>node('#notice').classList.contains('error'),
    build:value=>{context.__report=value;return vm.runInContext('renderWorkflow(__report)',context);}
  };
}
const buttons=box=>box.descendants().filter(child=>child.tag==='button');
const named=(box,text)=>buttons(box).find(button=>button.textContent===text);
const form=box=>box.children.find(child=>child.tag==='form');
const visibleNames=box=>buttons(box).filter(button=>!button.hidden&&!box.descendants().some(parent=>parent.hidden&&parent.contains(button))&&!(form(box).hidden&&form(box).descendants().includes(button))).map(button=>button.textContent);

test('受付済みと対応中は、入力欄を閉じたまま、ボタン1回で次へ進め、既存のバージョンと連絡を保つ',async()=>{
  for(const [status,label] of [['received','対応を始める'],['working','修正済み・公開待ちにする']]) {
    const fx=fixture(),box=fx.build(report({status,targetVersion:'QA-1',developerNote:'調査中です。'}));
    assert.equal(form(box).hidden,true);assert.deepEqual(visibleNames(box),[label,'入力して進める']);
    await named(box,label).onclick();
    assert.deepEqual(fx.requests,[{route:'reports/r1/status',body:{targetVersion:'QA-1',developerNote:'調査中です。',revision:3,requestId:'request-1'}}]);
    assert.equal(fx.notice(),'対応状況を更新しました。');
  }
});
test('対応状況を保存した後で役割を読めないときは、保存成功と警告を併記し、次の保存で読めたら警告を消す',async()=>{
  let failure=new Error('分類の設定に接続できません。');
  const fx=fixture({loadRoles:async()=>failure});
  await named(fx.build(report({status:'working'})),'修正済み・公開待ちにする').onclick();
  assert.deepEqual(fx.requests.map(request=>request.route),['reports/r1/status']);
  assert.match(fx.notice(),/対応状況を更新しました。/);
  assert.match(fx.notice(),/タグの役割を読み込めませんでした。/);
  assert.match(fx.notice(),/分類の設定に接続できません。/);
  assert.match(fx.notice(),/「更新」/);
  assert.equal(fx.warning(),true);

  failure=null;
  await named(fx.build(report({id:'r2'})),'対応を始める').onclick();
  assert.equal(fx.notice(),'対応状況を更新しました。');
  assert.equal(fx.warning(),false);
});
test('対応状況の保存後に役割の取得が汎用エラーを返しても、保存の再試行を促さない',async()=>{
  const error=new Error('保存処理を完了できませんでした。入力を保持して再試行してください。');
  const fx=fixture({loadRoles:async()=>error});
  await named(fx.build(report()),'対応を始める').onclick();
  assert.match(fx.notice(),/対応状況を更新しました。/);
  assert.match(fx.notice(),/サーバーエラーでタグの役割を読み込めませんでした。/);
  assert.match(fx.notice(),/分類は前回のままです。「更新」/);
  assert.doesNotMatch(fx.notice(),/保存処理|再試行/);
});
test('次の対応状況の保存が失敗したら、直前の成功表示を消し、未解消の役割の警告は残す',async()=>{
  for(const failure of [null,new Error('役割を取得できません。')]) {
    const fx=fixture({loadRoles:async()=>failure});
    await named(fx.build(report()),'対応を始める').onclick();
    assert.match(fx.notice(),/対応状況を更新しました。/);
    fx.setFailure({status:503,error:'保存できませんでした。'});
    const next=fx.build(report({id:'r2'}));
    await named(next,'対応を始める').onclick();
    assert.match(next.querySelector('.error-text').textContent,/保存できませんでした。/);
    assert.doesNotMatch(fx.notice(),/対応状況を更新しました/);
    assert.equal(fx.warning(),Boolean(failure));
    if(failure)assert.match(fx.notice(),/役割を取得できません。/);
  }
});
const listed=(id,state)=>report({id,github:{state,repository:'qa/booking',tags:{state:'ok',labels:[]}}});

test('保存後に役割と詳細の両方を読み込めなくても、保存成功と失敗した処理を区別し、同じ変更を再送させない',async()=>{
  const fx=fixture({reports:[listed('r1','registered')],detailError:'詳細の取得がタイムアウトしました。',loadRoles:async()=>new Error('分類設定に接続できません。')});
  const button=named(fx.build(report()),'対応を始める');
  await button.onclick();
  assert.deepEqual(fx.routes,['reports/r1/status','reports','tag-roles','reports/r1']);
  assert.match(fx.notice(),/対応状況を更新しました。/);
  assert.match(fx.notice(),/分類設定に接続できません。/);
  assert.match(fx.notice(),/詳細の取得がタイムアウトしました。/);
  assert.match(fx.notice(),/「更新」/);
  assert.equal(fx.warning(),true);
  assert.equal(button.disabled,true);
});

test('保存済みの対応状況を一覧へ再取得できない場合は保存の再試行を促さない',async()=>{
  const fx=fixture({listError:'保存処理を完了できませんでした。入力を保持して再試行してください。'});
  await named(fx.build(report()),'対応を始める').onclick();
  assert.match(fx.notice(),/対応状況を更新しました。/);
  assert.match(fx.notice(),/一覧/);
  assert.doesNotMatch(fx.notice(),/保存処理|再試行/);
  assert.equal(fx.warning(),true);
});

test('登録待ちの5秒後の自動更新で分類を読めたら、保存成功を残して古い警告を消す',async()=>{
  const failures=[new Error('分類を取得できません。'),null];
  const fx=fixture({reports:[listed('r2','pending')],loadRoles:async()=>failures.shift()});
  await named(fx.build(report()),'対応を始める').onclick();
  assert.match(fx.notice(),/分類を取得できません。/);
  await fx.tick();
  assert.equal(fx.notice(),'対応状況を更新しました。');
  assert.equal(fx.warning(),false);
  assert.equal(fx.requests.length,1);
});

test('登録中の自動更新で再び失敗したときは、最新の理由と保存成功を残し、復旧後は警告だけを消す',async()=>{
  const failures=[new Error('分類のタイムアウト'),new Error('保存処理を完了できませんでした。入力を保持して再試行してください。'),null];
  const fx=fixture({reports:[listed('r2','creating')],loadRoles:async()=>failures.shift()});
  await named(fx.build(report()),'対応を始める').onclick();
  await fx.tick();
  assert.match(fx.notice(),/対応状況を更新しました。/);
  assert.match(fx.notice(),/サーバーエラーでタグの役割/);
  assert.doesNotMatch(fx.notice(),/タイムアウト|再試行/);
  await fx.tick();
  assert.equal(fx.notice(),'対応状況を更新しました。');
  assert.equal(fx.requests.length,1);
});

test('別の通知が出た後の自動更新では、その通知を保ち、以前の成功を復活させない',async()=>{
  const failures=[null,new Error('役割を取得できません。'),null];
  const fx=fixture({reports:[listed('r2','pending')],loadRoles:async()=>failures.shift()});
  await named(fx.build(report()),'対応を始める').onclick();
  fx.notify('別の処理のエラー',true);
  await fx.tick();
  assert.match(fx.notice(),/別の処理のエラー/);
  assert.match(fx.notice(),/役割を取得できません。/);
  await fx.tick();
  assert.equal(fx.notice(),'別の処理のエラー');
  assert.equal(fx.warning(),true);
});

test('保存後の自動更新で一覧が503なら成功と分類警告を保ち、次に読めたら警告だけを消す',async()=>{
  const failures=[new Error('分類設定の取得がタイムアウトしました。'),null];
  const fx=fixture({reports:[listed('r2','pending')],loadRoles:async()=>failures.shift()});
  await named(fx.build(report()),'対応を始める').onclick();
  assert.match(fx.notice(),/対応状況を更新しました。/);
  assert.match(fx.notice(),/分類設定の取得がタイムアウトしました。/);

  fx.setListError('保存処理を完了できませんでした。入力を保持して再試行してください。');
  await fx.tick();
  assert.deepEqual(fx.routes,['reports/r1/status','reports','tag-roles','reports']);
  assert.match(fx.notice(),/対応状況を更新しました。/);
  assert.match(fx.notice(),/分類設定の取得がタイムアウトしました。/);
  assert.match(fx.notice(),/サーバーエラーで報告一覧/);
  assert.doesNotMatch(fx.notice(),/保存処理|再試行/);
  assert.equal(fx.warning(),true);

  fx.setListError('');
  await fx.tick();
  assert.deepEqual(fx.routes.slice(4),['reports','tag-roles']);
  assert.equal(fx.notice(),'対応状況を更新しました。');
  assert.equal(fx.warning(),false);
  assert.equal(fx.requests.length,1);
});

test('「入力して進める」で入力欄が帯の下に開き、同じ名前のボタンが2つ並ばず、閉じると戻る',async()=>{
  const fx=fixture(),box=fx.build(report());
  named(box,'入力して進める').onclick();
  assert.equal(form(box).hidden,false);assert.deepEqual(visibleNames(box),['対応を始める','閉じる']);
  form(box).elements.developerNote.value='調査を始めます。';
  await form(box).onsubmit({preventDefault(){}});
  assert.deepEqual(fx.requests.map(request=>request.body.developerNote),['調査を始めます。']);
  named(box,'閉じる').onclick();
  assert.equal(form(box).hidden,true);assert.deepEqual(visibleNames(box),['対応を始める','入力して進める']);
});
test('修正済みから確認待ちへは、バージョンの指定が要るため、入力欄を開いてから送る',async()=>{
  const fx=fixture(),box=fx.build(report({status:'fixed'}));
  assert.deepEqual(visibleNames(box),['公開してテスターへ確認を依頼する…']);
  named(box,'公開してテスターへ確認を依頼する…').onclick();
  assert.deepEqual(visibleNames(box),['公開してテスターへ確認を依頼する','閉じる']);
  assert.equal(form(box).elements.targetVersion.required,true);
  form(box).elements.targetVersion.value='QA-2';
  await form(box).onsubmit({preventDefault(){}});
  assert.deepEqual(fx.requests.map(request=>request.body.targetVersion),['QA-2']);
});
test('確認待ちの報告は、確認結果の入力欄を開いてから送る',async()=>{
  const fx=fixture({shared:true}),box=fx.build(report({status:'checking',targetVersion:'QA-2'}));
  assert.deepEqual(visibleNames(box),['確認結果を入力する']);
  named(box,'確認結果を入力する').onclick();
  assert.deepEqual(visibleNames(box),['確認結果を送る','閉じる']);
  const elements=form(box).elements;elements.version.value='QA-2';elements.result.value='resolved';elements.note.value='';
  await form(box).onsubmit({preventDefault(){}});
  assert.deepEqual(fx.requests,[{route:'reports/r1/confirmations',body:{version:'QA-2',result:'resolved',note:'',revision:3,requestId:'request-1'}}]);
});
test('ボタン1回の送信に失敗したときは、帯に理由を出し、ボタンを押せる状態に戻す',async()=>{
  const fx=fixture({fail:{status:503,error:'保存処理を完了できませんでした。'}}),box=fx.build(report());
  await named(box,'対応を始める').onclick();
  const error=box.children.find(child=>child.className==='error-text');
  assert.match(error.textContent,/保存処理を完了できませんでした。/);assert.match(error.textContent,/「更新」で保存結果を確認/);
  assert.doesNotMatch(error.textContent,/入力は保持しています/);
  assert.doesNotMatch(fx.notice(),/対応状況を更新しました/);
  assert.equal(named(box,'対応を始める').disabled,false);
});
test('操作できない利用者には、帯に案内だけを出し、ボタンも入力欄も出さない',()=>{
  const fx=fixture({role:'tester'}),box=fx.build(report({status:'received'}));
  assert.equal(buttons(box).length,0);assert.equal(form(box),undefined);
  assert.ok(box.descendants().some(child=>child.className==='next-action'&&child.textContent.length>0));
});
test('操作する人には、案内の文を出さず、修正が含まれたバージョンとボタンだけを、1行にまとめる',()=>{
  const box=fixture().build(report({status:'working',targetVersion:'QA-1'}));
  assert.equal(box.descendants().some(child=>child.tag==='h3'),false);
  const line=box.children[0];assert.equal(line.className,'workflow-line');
  assert.deepEqual(line.children.map(child=>child.className),['meta','workflow-actions']);
});

test('入力欄を開くと最初の入力欄へ、閉じるともとのボタンへ、フォーカスを移す',()=>{
  const fx=fixture(),box=fx.build(report());
  named(box,'入力して進める').onclick();
  assert.equal(fx.document.activeElement,form(box).elements[0]);assert.equal(fx.document.activeElement.name,'targetVersion');
  named(box,'閉じる').onclick();
  assert.equal(fx.document.activeElement,named(box,'対応を始める'));
  const fixed=fx.build(report({status:'fixed'}));
  named(fixed,'公開してテスターへ確認を依頼する…').onclick();
  assert.equal(fx.document.activeElement.name,'targetVersion');
  named(fixed,'閉じる').onclick();
  assert.equal(fx.document.activeElement,named(fixed,'公開してテスターへ確認を依頼する…'));
});
test('入力欄を送信して失敗したときは、入力を保持していることを、帯に出す',async()=>{
  const fx=fixture({fail:{status:503,error:'保存処理を完了できませんでした。'}}),box=fx.build(report());
  named(box,'入力して進める').onclick();
  await form(box).onsubmit({preventDefault(){}});
  assert.match(box.children.find(child=>child.className==='error-text').textContent,/入力は保持しています/);
});
test('帯は、詳細をスクロールしても残るが、入力欄を開いている間は固定しない',()=>{
  const css=readFileSync(new URL('../dist/bugs/style.css',import.meta.url),'utf8').replace(/\s+/g,'');
  assert.ok(css.includes('.workflow-panel{position:sticky;top:0;'));
  assert.ok(css.includes('.workflow-panel:has(form:not([hidden])){position:static}'));
});

test('操作する人（共通の利用者・管理者）には、どの状況でも、案内の文を出さない',()=>{
  for(const options of [{shared:true},{role:'admin'}])
    for(const status of ['received','working','fixed','checking','complete']) {
      const box=fixture(options).build(report({status}));
      assert.equal(box.descendants().some(child=>child.className==='next-action'),false,status);
    }
});
test('操作も表示するものもない報告（確認完了）では、帯を出さない',()=>{
  const box=fixture({shared:true}).build(report({status:'complete'}));
  assert.equal(box.hidden,true);assert.equal(buttons(box).length,0);
  assert.equal(fixture({shared:true}).build(report({status:'complete',targetVersion:'QA-2'})).hidden,false);
});
test('確認結果の入力欄に、説明の文を置かない',()=>{
  const box=fixture({shared:true}).build(report({status:'checking'}));
  assert.equal(form(box).descendants().some(child=>child.className==='muted'),false);
});

test('対象版と実際の版を隣接して表示し、確認の保存失敗後は入力を保ち成功通知を消す',async()=>{
  const fx=fixture({shared:true,fail:{status:503,error:'保存できませんでした。'}});
  const box=fx.build(report({status:'checking',targetVersion:'QA-2'}));
  named(box,'確認結果を入力する').onclick();
  const input=form(box),{version,result}=input.elements;
  assert.equal(input.children[0].textContent,'修正が含まれたバージョン：QA-2');
  assert.equal(input.children[0].id,version.attributes['aria-describedby']);
  assert.ok(input.children[1].contains(version));
  assert.equal(version.value,'');
  version.value='1.5.0';result.value='resolved';
  fx.notify('確認結果を保存しました。');
  await input.onsubmit({preventDefault(){}});
  assert.equal(fx.requests[0].body.version,'1.5.0');
  assert.equal(version.value,'1.5.0');assert.equal(result.value,'resolved');
  assert.equal(version.disabled,false);assert.equal(input.hidden,false);
  assert.match(box.querySelector('.error-text').textContent,/入力は保持/);
  assert.doesNotMatch(fx.notice(),/確認完了|保存しました/);
});

test('版名は数字の項ごとに比較し、順序不明、同じ版、後続版に注意を出さない',()=>{
  for(const [actual,fix] of [['v1.9','v1.10'],['1.2.0','v1.2.1'],['v2','V10'],[' 1.003 ','1.4'],['9007199254740992','9007199254740993']]) {
    assert.equal(view.beforeFixVersion(actual,fix),true);
    assert.equal(view.beforeFixVersion(fix,actual),false);
  }
  for(const [actual,fix] of [['v1.3','1.3.0'],['1.10','V1.010'],['QA-1','QA-2'],['v1.5','QA-2'],['1.0-rc','2.0'],['1..0','2'],['','1']]) {
    assert.equal(view.beforeFixVersion(actual,fix),false);
    assert.equal(view.beforeFixVersion(fix,actual),false);
  }
});

test('修正前の版は警告後の明示送信だけを受け付け、訂正後は前の警告を引き継がない',async()=>{
  for(const correct of [true,false]){
    const fx=fixture({shared:true}),box=fx.build(report({status:'checking',targetVersion:'v1.10'}));
    named(box,'確認結果を入力する').onclick();
    const input=form(box),{version,result,note}=input.elements,warning=box.querySelector('.version-warning');
    version.value='v1.9';result.value='unresolved';note.value='再現した';
    const send=submitter=>input.onsubmit({preventDefault(){},submitter});
    await send();await send();assert.equal(fx.requests.length,0);assert.equal(warning.hidden,false);
    assert.equal(fx.document.activeElement,named(box,'版を訂正'));
    if(correct){
      named(box,'版を訂正').onclick();assert.equal(fx.document.activeElement,version);
      version.value='v1.11';input.oninput();assert.equal(warning.hidden,true);await send();
    }else{
      version.value='v1.8';input.oninput();assert.equal(warning.hidden,true);
      await send(named(box,'このまま送信'));assert.equal(fx.requests.length,0);assert.equal(warning.hidden,false);
      await send(named(box,'このまま送信'));
    }
    assert.equal(fx.requests.length,1);
    assert.deepEqual(fx.requests[0].body,{version:version.value,result:'unresolved',note:'再現した',revision:3,requestId:'request-1'});
  }
});

test('他のテスターの報告では確認結果の送信操作を出さない',()=>{
  const fx=fixture({role:'tester'});
  const box=fx.build(report({status:'checking',targetVersion:'QA-2',isOwn:false}));
  assert.equal(form(box),undefined);
  assert.equal(buttons(box).length,0);
});
