import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createBugDom,loadBugApp} from './support/bug-ui.mjs';
import {createFilterPanelStub} from './filter-panel-stub.mjs';
import * as view from '../dist/bugs/view.mjs';

// 報告の詳細の経過（#80）。出来事を1本の流れにし、本文と再現データの下、再現データの追加の上に置く。
const at='2030-01-01T09:00:00.000Z',actorName='共通の利用者',time=value=>'T('+value+')';
const history=[
  {kind:'status',toStatus:'working',at,actorName,note:'送信キューを調べています。'},
  {kind:'status',toStatus:'fixed',at,actorName,note:''},
  {kind:'status',toStatus:'checking',targetVersion:'S-2',at,actorName,note:'S-2で確認をお願いします。'},
  {kind:'confirmation',version:'S-2',result:'unresolved',matchesTarget:true,targetVersion:'S-2',at,actorName,note:''},
  {kind:'confirmation',version:'S-1',result:'resolved',matchesTarget:false,targetVersion:'S-2',at,actorName,note:'別の版で確認しました。'}
];

test('経過の出来事は、見出しと日時・担当を1行にまとめ、連絡と確認の内容だけを、枠に入れる文として分ける',()=>{
  assert.deepEqual(view.threadEvents(history,time),[
    {kind:'status',lead:'対応中',meta:'T('+at+') · '+actorName,note:'送信キューを調べています。'},
    {kind:'status',lead:'修正済み・公開待ち',meta:'T('+at+') · '+actorName,note:''},
    {kind:'status',lead:'テスター確認待ち',meta:'修正が含まれたバージョン：S-2 · T('+at+') · '+actorName,note:'S-2で確認をお願いします。'},
    {kind:'confirmation',lead:'確認結果：まだ起きる',meta:'修正が含まれたバージョン：S-2 · 実際に確認したバージョン：S-2 · T('+at+') · '+actorName,note:''},
    {kind:'confirmation',lead:'確認結果：直った',meta:'修正が含まれたバージョン：S-2 · 実際に確認したバージョン：S-1 · T('+at+') · '+actorName,note:'別の版で確認しました。'}
  ]);
  assert.deepEqual(view.threadEvents([],time),[]);
});

const detail=(over={})=>({id:'r1',title:'通知メールが届かない',body:'架空の本文',status:'complete',reporterName:actorName,createdAt:at,reportedVersion:'S-1',targetVersion:'S-2',developerNote:'',
  attachments:[],attachmentCount:0,attachmentBytes:0,history,isOwn:true,revision:3,categories:[],kind:'bug',
  github:{state:'registered',repository:'qa/booking-reports',number:101,url:'https://github.com/qa/booking-reports/issues/101',revision:1,tags:{state:'ok',labels:[],fetchedAt:null,error:null,missing:[]}},...over});
function fixture(report,{realRefresh=false}={}) {
  const {node,document}=createBugDom();
  node('#report-form').elements={files:{files:[]}};
  const fetch=async url=>({ok:true,status:200,json:async()=>url.endsWith('/reports/'+report.id)?{report}:{reports:[report]}});
  const panel=createFilterPanelStub();
  const context=vm.createContext({...view,mountFilterPanel:panel.mountFilterPanel,mountTagRoles:()=>({load:async()=>null,tags:()=>[]}),document,fetch,URL,
    location:{href:'http://127.0.0.1:4327/bugs/'},history:{replaceState(){}},crypto:{randomUUID:()=>'id'},matchMedia:()=>({matches:false}),setTimeout:()=>1,clearTimeout(){}});
  loadBugApp(context);
  vm.runInContext('actor={id:"local-shared",role:"admin",shared:true,name:"共通の利用者",policy:{maxFiles:20,maxBytes:1000},github:{enabled:true,repository:"qa/booking-reports"}};',context);
  if(!realRefresh)context.refresh=async()=>{};
  Object.assign(context,{__reports:[report]});vm.runInContext('reports=__reports;',context);
  return {node,context,show:async()=>{await vm.runInContext('openReport',context)(report.id,false);}};
}
const classes=node=>node.className.split(' ');

test('経過は、見出しなしの1本の流れにし、出来事は1行、連絡と確認の内容がある出来事だけ枠を付ける',async()=>{
  const fx=fixture(detail());await fx.show();
  const thread=fx.node('#detail').querySelector('.thread');
  assert.ok(thread&&!thread.hidden);
  assert.equal(thread.children.some(child=>child.tag==='h3'),false,'流れの見出し（これまでの経過）は置かない');
  const events=thread.children[0].children;
  assert.deepEqual(events.map(item=>item.children.length),[2,1,2,1,2],'メモのある出来事だけ、枠を持つ');
  assert.deepEqual(events.map(item=>classes(item).includes('is-confirmation')),[false,false,false,true,true]);
  assert.equal(events[0].children[0].children[0].textContent,'対応中');
  assert.equal(events[0].children[1].textContent,'送信キューを調べています。');
  assert.ok(classes(events[0].children[1]).includes('thread-note'));
});
test('経過は、本文と再現データの下、再現データの追加の上に置く。経過がなければ流れごと隠す',async()=>{
  const fx=fixture(detail());await fx.show();
  const parts=fx.node('#detail').children,at=name=>parts.findIndex(part=>classes(part).includes(name));
  assert.ok(at('report-body')<at('file-list')&&at('file-list')<at('thread'),'本文、再現データ、経過の順');
  assert.ok(at('thread')<parts.findIndex(part=>part.tag==='form'),'再現データの追加は、経過のあと');
  const empty=fixture(detail({history:[]}));await empty.show();
  assert.equal(empty.node('#detail').querySelector('.thread').hidden,true);
});

for(const failed of [false,true]) {
  test('前の報告の履歴が遅れて'+(failed?'失敗':'成功')+'しても、開き直した別報告の履歴を置き換えない',async()=>{
    const fx=fixture(detail()),late=Promise.withResolvers();
    const response=body=>({ok:true,json:async()=>({versions:[{mode:'initial',name:actorName,at,body}]})});
    fx.context.fetch=async url=>url.endsWith('/first/body')?late.promise:response('二つ目の報告');
    const show=vm.runInContext('showBodyHistory',fx.context);
    const first=show('first');
    fx.node('#body-history').close();
    await show('second');
    if(failed)late.reject(new Error('取得できません'));
    else late.resolve(response('一つ目の報告'));
    await first;
    const versions=fx.node('#body-versions');
    assert.deepEqual(versions.querySelectorAll('.body-copy').map(node=>node.textContent),['二つ目の報告']);
    assert.ok(![versions,...versions.descendants()].some(item=>item.textContent.includes('取得できません')));
  });
}

for(const mode of ['edit','append']) {
  test((mode==='edit'?'編集':'追記')+'の保存後に再検索だけが失敗しても、保存結果と絞り込みを外した理由を示す',async()=>{
    const report=detail({title:'Only',body:'Only'}),other=detail({id:'r2',title:'別の報告'});
    const {context,node}=fixture(report),form=node('#body-form');
    const updated={...report,body:mode==='edit'?'訂正':'Only\n追記',revision:4};
    form.elements=Object.assign([],{author:{value:'田中'},text:{}});
    form.reset=()=>{};
    node('#body-original').querySelector=()=>({});
    node('#detail .body-actions').replaceWith=()=>{};
    node('#search').value='Only';
    let saved=false,fail=false;
    context.fetch=async(url,options)=>{
      if(url.endsWith('/reports/search')){
        assert.equal(JSON.parse(options.body).query,'Only');
        if(fail)return {ok:false,status:503,json:async()=>({error:'検索が混み合っています。'})};
        return {ok:true,json:async()=>({ids:['r1']})};
      }
      if(url.endsWith('/reports/r1/body')){
        assert.equal(JSON.parse(options.body).mode,mode);
        saved=true;
        return {ok:true,json:async()=>({report:updated})};
      }
      assert.ok(saved);
      assert.equal(url,'/api/bugs/reports');
      return {ok:true,json:async()=>({reports:[updated,other]})};
    };
    await context.reload({reports:[report,other]});
    assert.equal(node('#report-count').textContent,'1 / 2件');
    vm.runInContext('selected="r1"',context);
    context.openBodyForm(report,mode);
    form.elements.text.value=mode==='edit'?'訂正':'追記';
    if(mode==='append')vm.runInContext('tagRoles.load=async()=>new Error("分類を取得できません。")',context);
    fail=true;
    await form.onsubmit({preventDefault(){}});
    assert.equal(node('#report-count').textContent,'2 / 2件');
    const message=mode==='edit'?'報告文を保存しました。':'追記を保存しました。';
    assert.ok(node('#notice').textContent.includes(message));
    assert.match(node('#notice').textContent,/検索が混み合っています。/);
    assert.equal(node('#notice').classList.contains('error'),true);
    fail=false;
    await context.search();
    assert.ok(node('#notice').textContent.includes(message));
    assert.doesNotMatch(node('#notice').textContent,/検索が混み合っています。/);
    if(mode==='append')assert.match(node('#notice').textContent,/分類を取得できません。/);
    assert.equal(node('#notice').classList.contains('error'),mode==='append');
  });
}

// 本文の保存先と一覧の取得結果は別のオブジェクトとして返す。
function bodyFixture(report) {
  const fx=fixture(report),{node,context}=fx,form=node('#body-form');
  form.elements=Object.assign([],{author:{value:'田中'},text:{focus(){}}});
  form.reset=()=>{};
  node('#body-original').querySelector=()=>({});
  node('#detail .body-actions').replaceWith=()=>{};
  const submitBody=async()=>{
    context.openBodyForm(report,'append');
    form.elements.text.value='補足';
    await form.onsubmit({preventDefault(){}});
  };
  return {...fx,submitBody,submit:()=>form.onsubmit({preventDefault(){}})};
}
const reply=(data,status=200)=>({status,ok:status===200,json:async()=>data});

test('別画面の本文と競合した追記を保存しても、確認欄と添付の選択を保持し、送信しない',async()=>{
  const report=detail({status:'checking',bodyChangeCount:0});
  const {node,context,show,submitBody,submit}=bodyFixture(report);
  await show();
  const fields=node('#detail').descendants().find(item=>item.tag==='form').elements;
  fields.version.value='S-2';fields.note.value='再起動後も発生';fields.result.value='unresolved';
  const input=node('#detail').descendants().find(item=>item.type==='file');
  input.files=[{name:'手順.txt'}];
  const latest={...report,revision:4,bodyChangeCount:1,body:'別画面の本文'};
  const updated={...latest,revision:5,bodyChangeCount:2,body:latest.body+'\n補足'};
  const posts=[];
  context.fetch=async(url,options)=>{
    if(options.method==='POST'){
      const {revision}=JSON.parse(options.body);
      posts.push([url,revision]);
      return revision===3?reply({error:'競合'},409):reply({report:updated});
    }
    return reply(url.endsWith('/reports')?{reports:[updated]}:{report:latest});
  };
  await submitBody();
  await node('#body-compare').click();
  await submit();
  assert.deepEqual(posts,[['/api/bugs/reports/r1/body',3],['/api/bugs/reports/r1/body',4]]);
  assert.ok(node('#detail').contains(fields.note));
  assert.equal(fields.note.value,'再起動後も発生');
  assert.equal(fields.result.value,'unresolved');
  assert.equal(fields.version.value,'S-2');
  assert.ok(node('#detail').contains(input));
  assert.equal(input.files[0].name,'手順.txt');
  assert.equal(node('#detail .report-body').textContent,updated.body);
});

function creating() {
  const report=detail({revision:1,bodyChangeCount:0});
  report.github={...report.github,state:'creating',number:null,url:null};
  return report;
}

test('最後の登録が本文の保存と一覧取得の間に完了しても、詳細に登録先のリンクを表示する',async()=>{
  const report=creating(),{node,context,show,submitBody}=bodyFixture(report);
  await show();
  const updated={...report,body:'変更後',revision:2,bodyChangeCount:1};
  const latest={...updated,github:detail().github};
  context.fetch=async url=>reply(url.endsWith('/body')?{report:updated}:{reports:[latest]});
  await submitBody();
  const link=node('#github-status').descendants().find(item=>item.tag==='a');
  assert.equal(link?.href,latest.github.url);
  assert.equal(node('#category-status').childElementCount,0);
});

test('登録失敗の自動更新後のカテゴリは本文保存時の更新番号で送り、別画面の更新番号は採用しない',async()=>{
  const report=creating(),{node,context,show,submitBody}=bodyFixture(report);
  await show();
  let tick,payload;
  context.setTimeout=fn=>{tick=fn;return 1;};
  vm.runInContext("tagRoles.tags=()=>[{name:'予約',role:'main',id:11}];scheduleStatusRefresh()",context);
  const failed={...report,github:{...report.github,state:'failed'}};
  const updated={...failed,body:'変更後',revision:2,bodyChangeCount:1};
  let summary=failed;
  context.fetch=async(url,options)=>{
    if(url.endsWith('/categories')){
      payload=JSON.parse(options.body);
      return reply({error:'別画面で変更済み'},409);
    }
    return reply(url.endsWith('/body')?{report:updated}:{reports:[summary]});
  };
  await tick();
  const holder=node('#category-status');
  holder.querySelector('input').checked=true;
  summary={...updated,revision:3};
  await submitBody();
  await holder.descendants().find(item=>item.tag==='button').click();
  assert.deepEqual(payload,{categories:[11],revision:2});
  assert.equal(holder.querySelector('.error-text').textContent,'別画面で変更済み');
});

test('一覧の自動取得で照合後5分までは確認を残し、期限を過ぎたら再試行を外す',async()=>{
  const report=creating(),checkedAt=Date.parse(at);
  Object.assign(report.github,{state:'unknown',checkedAt,holdUntil:checkedAt-1,candidates:[]});
  const {node,context,show}=fixture(report);
  let now=checkedAt+299000,tick;
  context.Date=class extends Date {static now(){return now;}};
  await show();
  context.setTimeout=fn=>{tick=fn;return 1;};
  const reports=[report,{...creating(),id:'r2'}];
  context.fetch=async()=>reply({reports});
  context.__reports=reports;
  vm.runInContext('reports=__reports;scheduleStatusRefresh()',context);
  const box=node('#github-status'),retry=()=>box.descendants().find(item=>item.textContent==='確認して登録を再試行');
  const check=box.querySelector('input');
  check.checked=true;check.onchange();
  now=checkedAt+300000;
  await tick();
  assert.equal(box.querySelector('input'),check);
  assert.equal(retry().disabled,false);
  now=checkedAt+304000;
  await tick();
  assert.equal(Boolean(retry()),false);
  assert.equal(box.querySelector('input'),null);
});

test('作成中と結果未確認のカテゴリは別画面での変更を反映し、詳細の更新番号は進めない',async()=>{
  const report=creating();
  report.github.state='pending';report.categories=[11];
  const {node,context,show}=fixture(report);
  vm.runInContext("tagRoles.tags=()=>[{name:'予約',role:'main',id:11},{name:'検索',role:'main',id:12}]",context);
  await show();
  let tick;
  context.setTimeout=fn=>{tick=fn;return 1;};
  vm.runInContext('scheduleStatusRefresh()',context);
  for(const state of ['creating','unknown']){
    const latest={...report,revision:2,categories:[12],github:{...report.github,state}};
    context.fetch=async()=>reply({reports:[latest]});
    await tick();
    assert.equal(node('#category-status').children[0]?.textContent,'選んだカテゴリ：検索');
    assert.equal(vm.runInContext('detailReport.revision',context),1);
  }
});

// 確認結果と後から届いた依頼を、詳細の上部では混ぜない。
for(const [status,version,result,next,reason] of [
  ['checking','1.5.0','resolved','次はテスターが修正後の動作を確認し、結果を送信','1.5.0 で「直った」を記録しました。 当時は確認待ちのまま記録されました。'],
  ['checking','1.5.0','unresolved','次はテスターが修正後の動作を確認し、結果を送信','1.5.0 で「まだ起きる」を記録しました。 当時は確認待ちのまま記録されました。'],
  ['working','1.5.0','unresolved','次は開発側が再調査・修正','1.5.0 で「まだ起きる」を記録しました。'],
  ['complete','1.5.0','resolved','','1.5.0 で「直った」を記録しました。'],
  ['working','QA-2','unresolved','次は開発側が再調査・修正','QA-2 で「まだ起きる」を記録しました。'],
  ['complete','QA-2','resolved','','QA-2 で「直った」を記録しました。']
])test('詳細を開くと'+version+'の'+(result==='resolved'?'解消':'未解消')+'について、'+view.statusNames[status]+'、残る操作、記録の順に読める',async()=>{
  const last={...history.at(-1),version,result,toStatus:status,matchesTarget:version==='QA-2',targetVersion:'QA-2'};
  const fx=fixture(detail({status,targetVersion:'QA-2',history:[...history,last]}));
  await fx.show();
  const box=fx.node('#detail'),state=box.querySelector('.status'),summary=box.querySelector('.confirmation-summary');
  assert.equal(state.textContent,view.statusNames[status]);
  assert.ok(box.children.indexOf(state)<box.children.indexOf(summary));
  assert.ok(box.children.indexOf(summary)<box.children.indexOf(box.querySelector('.thread')));
  assert.deepEqual(summary.children.map(item=>item.textContent),[next,reason].filter(Boolean));
  assert.equal(box.querySelector('.thread-list').children.length,history.length+1);
  const [saved]=view.threadEvents([last],time);
  assert.equal(saved.meta,'修正が含まれたバージョン：QA-2 · 実際に確認したバージョン：'+version+' · '+view.statusNames[status]+' · T('+at+') · '+actorName);
});

test('同じ版の再依頼、版の変更、対応状況の変更で過去の確認結果を現在の理由にしない',async()=>{
  const last={...history.at(-1),toStatus:'checking'};
  for(const extra of [
    {history:[last,{...history[2]}]},
    {history:[last],targetVersion:'S-3'},
    {history:[last],status:'working'},
    {history:[last,{...history[0]}],status:'working'},
    {history:[]}
  ]) {
    const report=detail({status:'checking',...extra}),fx=fixture(report);
    fx.context.notice('確認結果を保存しました。 対象と異なる版です。');
    await fx.show();
    const summary=fx.node('#detail').querySelector('.confirmation-summary');
    assert.doesNotMatch(fx.node('#notice').textContent,/保存しました/);
    if(report.status==='checking')assert.deepEqual(summary.children.map(item=>item.textContent),['次はテスターが修正後の動作を確認し、結果を送信']);
    else assert.equal(summary,null);
  }
});

test('再対応後の修正済み・公開待ちで開発側の公開と確認依頼を示し、対象版と連絡を残す',async()=>{
  const fixed={...history[1],targetVersion:'QA-2',note:'空き状況を確認してください。'};
  const record=detail({status:'fixed',targetVersion:'QA-2',developerNote:fixed.note,history:[...history,fixed]});
  for(const tester of [false,true]) {
    const fx=fixture(record);
    if(tester)vm.runInContext('actor.role="tester";actor.shared=false;',fx.context);
    await fx.show();
    const box=fx.node('#detail'),summary=box.querySelector('.confirmation-summary');
    assert.equal(box.querySelector('.status').textContent,'修正済み・公開待ち');
    assert.deepEqual(summary.children.map(item=>item.textContent),['次は開発側が公開し、テスターに確認を依頼']);
    assert.equal(box.querySelector('.workflow-line').querySelector('.meta').textContent,'修正が含まれたバージョン：QA-2');
    assert.equal(box.querySelector('.developer-note').textContent,fixed.note);
    assert.equal(box.querySelector('.thread-list').children.length,record.history.length);
    const action=box.querySelector('.workflow-actions');
    assert.equal(Boolean(action),!tester);
    if(!tester)assert.equal(action.children[0].textContent,'公開してテスターへ確認を依頼する…');
  }
});

// 確認の送信中に手動更新や別の報告への移動があっても、保存応答を元の報告にだけ反映する。
async function pendingConfirmation(version='S-2',status='complete') {
  const a=detail({status:'checking',history:history.slice(0,3)}),b=detail({...a,id:'r2',title:'別の報告'});
  const matchesTarget=version===a.targetVersion;
  const event={...history[3],id:'c1',version,matchesTarget,result:'resolved',toStatus:status};
  const saved={...a,status,revision:4,history:[...a.history,event]};
  const {context,node}=fixture(a,{realRefresh:true}),post=Promise.withResolvers(),list=Promise.withResolvers();
  let latest=a,holdList=false,detailFails=false;
  context.fetch=async url=>{
    if(url.endsWith('/confirmations'))return post.promise;
    if(url.endsWith('/reports'))return holdList?list.promise:reply({reports:[latest,b]});
    if(detailFails){detailFails=false;return reply({error:'詳細を取得できません。'},503);}
    return reply({report:{...(url.endsWith('/r2')?b:latest)}});
  };
  const show=id=>context.openReport(id);
  const input=()=>{
    const box=node('#detail').querySelector('.workflow-panel');
    box.querySelector('.workflow-actions').children[0].onclick();
    const form=box.children.find(item=>item.tag==='form');
    form.elements.version.value=version;form.elements.result.value='resolved';
    return form;
  };
  await context.refresh();await show(a.id);
  const sent=input().onsubmit({preventDefault(){}});
  return {
    node,show,input,sent,list,a,b,saved,
    close:()=>context.closeReport(),failDetail:()=>{detailFails=true;},
    loadOldDetail:(promise,move=false)=>{
      const fetch=context.fetch;context.fetch=()=>promise;
      const loading=context.openReport(a.id,move);context.fetch=fetch;return loading;
    },
    reloadOldList:()=>context.reload({reports:[a,b]}),
    refresh:async(report=a)=>{latest=report;await context.refresh();},
    save:(hold=false)=>{latest=saved;holdList=hold;post.resolve(reply({report:saved,confirmationId:event.id}));},
    row:()=>node('#reports').children[0].querySelector('.status').textContent,
    state:()=>node('#detail').querySelector('.status').textContent,
    notice:()=>node('#notice').textContent
  };
}

for(const failed of [false,true])test('確認の送信中に同じ報告を更新してから保存に成功し、再取得が'+(failed?'失敗':'成功')+'しても詳細と一覧は確認完了になる',async()=>{
  const fx=await pendingConfirmation();
  await fx.refresh();assert.equal(fx.state(),'テスター確認待ち');
  fx.save(failed);
  if(failed)fx.list.resolve(reply({error:'一覧取得失敗'},503));
  await fx.sent;
  assert.equal(fx.row(),'確認完了');assert.equal(fx.state(),'確認完了');
  assert.match(fx.notice(),/確認結果を保存/);
  assert.equal(fx.notice().includes('一覧取得失敗'),failed);
});

for(const after of [false,true])test('確認保存の'+(after?'再取得中':'応答前')+'に別の報告を開くと元の行だけを更新し、別の入力を残す',async()=>{
  const fx=await pendingConfirmation();
  if(after){fx.save(true);await new Promise(resolve=>setImmediate(resolve));}
  await fx.show('r2');
  const form=fx.input();form.elements.note.value='別の入力';
  if(after)fx.list.resolve(reply({reports:[fx.saved,fx.b]}));
  else fx.save();
  await fx.sent;
  assert.equal(fx.row(),'確認完了');assert.equal(fx.state(),'テスター確認待ち');
  assert.equal(fx.notice(),'');assert.ok(fx.node('#detail').contains(form));assert.equal(form.elements.note.value,'別の入力');
});

test('送信後に同じ報告の入力を開き直すと、遅れた確認の応答で入力と通知を置き換えない',async()=>{
  const fx=await pendingConfirmation();await fx.refresh();
  const form=fx.input();form.elements.note.value='次の確認';
  fx.save();await fx.sent;
  assert.equal(fx.row(),'確認完了');assert.equal(fx.notice(),'');
  assert.ok(fx.node('#detail').contains(form));assert.equal(form.elements.note.value,'次の確認');
});

test('保存応答より新しい確認依頼が表示済みなら一覧も詳細も前の確認完了に戻さない',async()=>{
  const fx=await pendingConfirmation();await fx.refresh({...fx.a,revision:5,targetVersion:'S-3'});
  fx.save();await fx.sent;
  assert.equal(fx.row(),'テスター確認待ち');assert.equal(fx.state(),'テスター確認待ち');
  assert.match(fx.node('#detail').querySelector('.confirmation-target').textContent,/S-3/);
  assert.equal(fx.notice(),'');
});


test('保存前に読み始めた一覧と詳細が遅れても保存後の確認完了を保つ',async()=>{
  const fx=await pendingConfirmation(),old=Promise.withResolvers();
  const loading=fx.loadOldDetail(old.promise);
  fx.save();await fx.sent;
  old.resolve(reply({report:fx.a}));await loading;
  await fx.reloadOldList();
  assert.equal(fx.row(),'確認完了');assert.equal(fx.state(),'確認完了');
});

test('保存前に同じ行を選び直して読み始めた詳細が保存後に届いても、前の未解消を現在の判定にしない',async()=>{
  const fx=await pendingConfirmation(),old=Promise.withResolvers();
  fx.close();
  const loading=fx.loadOldDetail(old.promise,true);
  fx.save();await fx.sent;
  const previous={...history[4],result:'unresolved',toStatus:'checking'};
  old.resolve(reply({report:{...fx.a,history:[...fx.a.history,previous]}}));
  await loading;
  assert.equal(fx.row(),'確認完了');assert.equal(fx.state(),'確認完了');
  const summary=fx.node('#detail').querySelector('.confirmation-summary');
  assert.deepEqual(summary.children.map(line=>line.textContent),['S-2 で「直った」を記録しました。']);
});

test('別のタブで確認完了になり詳細の再取得だけ失敗したら、一覧の状況と取得失敗を示し、古い未完了を出さない',async()=>{
  // 旧版が別の版で確認待ちのまま保存したときの遅延応答も扱う。
  const fx=await pendingConfirmation('S-1','checking');
  const done={...fx.saved.history.at(-1),id:'c2',version:'S-2',matchesTarget:true,toStatus:'complete'};
  const latest={...fx.saved,status:'complete',revision:5,history:[...fx.saved.history,done]};
  fx.failDetail();fx.save(true);
  fx.list.resolve(reply({reports:[latest,fx.b]}));await fx.sent;
  assert.equal(fx.row(),'確認完了');assert.equal(fx.state(),'確認完了');
  const box=fx.node('#detail');
  assert.equal(box.querySelector('.confirmation-summary'),null);
  assert.equal(box.querySelector('.workflow-panel'),null);
  assert.match(fx.notice(),/確認結果を保存.*報告の詳細.*更新/);
  assert.doesNotMatch(fx.notice(),/対象と異なる|未完了/);
  await fx.refresh(latest);
  assert.equal(fx.state(),'確認完了');
  assert.equal(box.querySelector('.confirmation-summary').children[0].textContent,'S-2 で「直った」を記録しました。');
});
