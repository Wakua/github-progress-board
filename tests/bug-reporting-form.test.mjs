import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {Element,createBugDom,loadBugApp} from './support/bug-ui.mjs';
import {createFilterPanelStub} from './filter-panel-stub.mjs';
import {randomUUID} from 'node:crypto';

// Run the actual form event handlers with an isolated DOM and failure-injecting API.
function formFixture({pending=[],failFile,loseReply,failRead=false,failReportOnce=false,maxFiles=20,refresh}={}) {
  const {node,document}=createBugDom();
  const form=node('#report-form'),files=new Element('input'),body=new Element('textarea'),version=new Element('input');
  files.files=[];body.value='架空の再現報告';version.value='QA';
  form.elements=Object.assign([files,body,version,node('#submit-report')],{files,body,reportedVersion:version,kind:{value:'bug'}});
  form.reset=()=>{files.files=[];body.value=version.value='';};
  const saved=pending.map(file=>({...file})),requests=[],uploads=[];
  let failedUpload=false,failedReport=false;
  const fetch=async(url,options={})=>{
    const route=url.replace('/api/bugs/','');let value,status=200;
    if((route==='uploads'||route==='reports/r1/attachments')&&options.method==='POST') {
      const file=options.body;uploads.push(file.name);
      if(file.name===failFile&&!failedUpload) {failedUpload=true;status=503;value={error:'架空の送信失敗'};}
      else {const attachment={id:randomUUID(),name:file.name,size:file.size,type:file.type};saved.push(attachment);if(file.name===loseReply)throw new Error('応答なし');value={attachment};}
    } else if(failRead&&uploads.length)throw new Error('取得失敗');
    else if(route==='reports/r1')value={report:report()};
    else if(route==='uploads')value={attachments:saved.map(file=>({...file}))};
    else if(route==='reports'&&options.method==='POST') {
      const request=JSON.parse(options.body);requests.push(request);
      if(failReportOnce&&!failedReport) {failedReport=true;status=503;value={error:'架空の受付応答失敗'};}
      else value={report:{id:'accepted'}};
    } else throw new Error('Unexpected request: '+route);
    return{ok:status<400,status,json:async()=>value};
  };
  const report=()=>({id:'r1',attachments:[...saved],attachmentCount:saved.length,attachmentBytes:saved.reduce((sum,item)=>sum+item.size,0)});
  const panel=createFilterPanelStub();
  const context=vm.createContext({document,fetch,URL,location:{href:'http://127.0.0.1:4327/bugs/'},crypto:{randomUUID},setTimeout,clearTimeout,mountFilterPanel:panel.mountFilterPanel,mountTagRoles:()=>({load:async()=>{},tags:()=>[]})});
  loadBugApp(context);
  vm.runInContext('actor={id:"local-shared",role:"admin",shared:true,policy:{maxFiles:'+maxFiles+',maxBytes:1000}};refresh=async()=>{};openReport=async()=>{};notice=()=>{};',context);
  if(refresh){vm.runInContext('selected="r1"',context);context.refresh=refresh;}
  return {
    node,requests,uploads,saved,
    remove(index){node('#selected-files').querySelectorAll('.quiet')[index].click();},
    addition(){
      let visible=report();
      const form=context.attachmentForm(visible,latest=>{visible=latest;});
      return {target:form.querySelector('.file-target'),form,visible:()=>visible,submit:()=>form.onsubmit({preventDefault(){}})};
    },
    open:()=>node('#new-report').onclick(),
    select(selected){files.files=selected;files.onchange({target:files});},
    submit:()=>form.onsubmit({preventDefault(){},currentTarget:form}),
    savedCheckboxes:()=>node('#pending-files').querySelectorAll('input'),
    text(selector){const all=e=>e.textContent+e.children.map(all).join('');return all(node(selector));}
  };
}
const file=name=>({name,size:3,type:'application/octet-stream'});

for(const includeSaved of [false,true]) test('途中失敗後の保存済み添付を表示し、選択'+(includeSaved?'した分を含める':'を外した分を除く'),async()=>{
  const fx=formFixture({failFile:'second.dat'});await fx.open();
  fx.select([file('first.dat'),file('second.dat')]);await fx.submit();
  assert.match(fx.text('#pending-files'),/first\.dat/);assert.equal(fx.savedCheckboxes().length,1);
  assert.equal(fx.savedCheckboxes()[0].checked,true);
  fx.remove(0);fx.select([file('replacement.dat')]);assert.match(fx.text('#pending-files'),/first\.dat/);assert.match(fx.text('#selected-files'),/replacement\.dat/);
  fx.savedCheckboxes()[0].checked=includeSaved;const firstId=fx.saved[0].id;
  await fx.submit();assert.equal(fx.requests.length,1);
  assert.equal(fx.requests[0].uploadIds.includes(firstId),includeSaved);
  assert.equal(fx.requests[0].uploadIds.length,includeSaved?2:1);
  assert.deepEqual(fx.uploads,['first.dat','second.dat','replacement.dat']);
});

test('同じファイル選択で再試行しても保存済み添付を再送せず、上限へ二重に数えない',async()=>{
  const fx=formFixture({failFile:'second.dat',maxFiles:2});await fx.open();
  fx.select([file('first.dat'),file('second.dat')]);await fx.submit();await fx.submit();
  assert.equal(fx.requests.length,1);assert.equal(fx.requests[0].uploadIds.length,2);
  assert.deepEqual(fx.uploads,['first.dat','second.dat','second.dat']);
});

test('受付応答の失敗後も、同じ受付キーと添付の順序で再送する',async()=>{
  const fx=formFixture({pending:[{id:'previous',name:'previous.dat',size:3}],failReportOnce:true});await fx.open();
  fx.savedCheckboxes()[0].checked=true;fx.select([file('new.dat')]);await fx.submit();
  assert.equal(fx.savedCheckboxes().length,2);assert.match(fx.text('#pending-files'),/new\.dat/);
  await fx.submit();assert.deepEqual(fx.requests[1],fx.requests[0]);assert.deepEqual(fx.uploads,['new.dat']);
});

test('フォームを開き直しても保存済み添付の選択を維持し、未選択の添付を付けない',async()=>{
  const fx=formFixture({pending:[{id:'previous',name:'previous.dat',size:3}],failFile:'second.dat'});await fx.open();
  fx.select([file('first.dat'),file('second.dat')]);await fx.submit();
  const first=fx.saved.find(item=>item.name==='first.dat');
  fx.savedCheckboxes().find(input=>input.value===first.id).checked=false;
  fx.node('#report-dialog').close();await fx.open();
  assert.equal(fx.savedCheckboxes().length,2);assert.ok(fx.savedCheckboxes().every(input=>!input.checked));
  fx.remove(0);await fx.submit();assert.deepEqual(fx.requests[0].uploadIds,[]);
});

function drop(target,files) {
  const event={preventDefault(){},dataTransfer:{types:['Files'],files}};
  target.ondragover(event);
  assert.equal(target.classList.contains('is-dragging'),true);
  target.ondrop(event);
  assert.equal(target.classList.contains('is-dragging'),false);
}
test('ドロップとクリックで追加した同名のファイルを区別し、個別に外してから送信する',async()=>{
  const fx=formFixture();await fx.open();
  const target=fx.node('#file-target');
  drop(target,[file('音.wav'),file('手順.txt')]);
  fx.select([{...file('音.wav'),size:4}]);
  assert.equal(fx.node('#selected-files').children[2].scrolled.block,'nearest');
  assert.match(fx.text('#selected-files'),/音.wav3 B.*手順.txt3 B.*音.wav4 B/);
  fx.remove(0);assert.deepEqual(fx.uploads,[]);
  await fx.submit();
  assert.deepEqual(fx.saved.map(a=>[a.name,a.size]),[['手順.txt',3],['音.wav',4]]);
  assert.equal(fx.text('#selected-files'),'');
});

test('新規報告で応答を失ったファイルは自動で選ばず、確認後に保存済みIDを使う',async()=>{
  const fx=formFixture({loseReply:'B'});await fx.open();
  drop(fx.node('#file-target'),['A','B','C'].map(file));await fx.submit();
  assert.deepEqual(fx.savedCheckboxes().map(item=>item.checked),[true,false]);
  assert.match(fx.text('#form-error'),/B.*不明/);
  assert.equal(fx.node('#selected-files').childElementCount,1);
  fx.savedCheckboxes()[1].checked=true;
  await fx.submit();
  assert.deepEqual(fx.uploads,['A','B','C']);
  assert.deepEqual(fx.requests[0].uploadIds,fx.saved.map(item=>item.id));
});

for(const lost of [false,true])test('受付後の'+(lost?'応答欠落':'途中失敗')+'で詳細を再取得し、保存済みを除く残りだけを再送する',async()=>{
  const fx=formFixture({pending:[{...file('既存'),id:'old'}],maxFiles:4,...(lost?{loseReply:'B'}:{failFile:'B'})});
  const add=fx.addition();
  drop(add.target,['A','不要','B','C'].map(file));
  add.form.querySelectorAll('.quiet')[1].click();
  assert.deepEqual(fx.uploads,[]);await add.submit();
  assert.equal(add.visible().attachmentCount,lost?3:2);
  assert.equal(add.form.querySelectorAll('.file-choice').length,lost?1:2);
  await add.submit();
  assert.deepEqual(fx.uploads,lost?['A','B','C']:['A','B','B','C']);
  assert.deepEqual(fx.saved.map(item=>item.name),['既存','A','B','C']);
});

test('保存結果の取得も失敗したときは未確認のファイルを次の送信から外し、再選択を案内する',async()=>{
  const fx=formFixture({loseReply:'B',failRead:true});
  const add=fx.addition();
  drop(add.target,['A','B','C'].map(file));await add.submit();
  assert.match(add.form.querySelector('.file-status').textContent,/B.*更新.*選び直し/);
  await add.submit();assert.deepEqual(fx.uploads,['A','B','C']);
});

test('受付後の追加に成功してから再取得を終えるまで、次のファイルの選択と送信を受け付けない',async()=>{
  const started=Promise.withResolvers(),finish=Promise.withResolvers();
  const fx=formFixture({refresh:async()=>{started.resolve();await finish.promise;}});
  const add=fx.addition();
  drop(add.target,[file('A')]);
  const saving=add.submit();
  await started.promise;
  assert.equal(add.form.elements.every(control=>control.disabled),true);
  add.target.ondrop({preventDefault(){},dataTransfer:{files:[file('B'),file('C')]}});
  await add.submit();
  assert.equal(add.form.querySelectorAll('.file-choice').length,0);
  assert.deepEqual(fx.uploads,['A']);
  finish.resolve();await saving;
  assert.equal(add.form.elements.every(control=>!control.disabled),true);
});

test('追加成功後の再取得に失敗しても保存済みIDを覚え、次に失敗したファイルと未送信分を残す',async()=>{
  const fx=formFixture({refresh:async()=>{throw new Error('一覧の取得失敗');},failFile:'B',maxFiles:3});
  const add=fx.addition();
  drop(add.target,[file('A')]);await add.submit();
  drop(add.target,[file('B'),file('C')]);await add.submit();
  assert.equal(add.form.querySelector('.file-status').textContent,'架空の送信失敗');
  assert.deepEqual(add.form.querySelectorAll('.file-choice').map(row=>row.children[0].textContent),['B','C']);
  await add.submit();
  assert.deepEqual(fx.uploads,['A','B','B','C']);
  assert.deepEqual(fx.saved.map(item=>item.name),['A','B','C']);
});
