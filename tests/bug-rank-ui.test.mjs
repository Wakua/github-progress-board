import test from 'node:test';
import assert from 'node:assert/strict';
import {createBugDom,Element} from './support/bug-ui.mjs';
import {mountReportRanks} from '../dist/bugs/report-rank.mjs';

const report={id:'book',title:'書名が重なる',revision:3,rank:null};
function screen(t,send,rank=null) {
  const {document}=createBugDom();
  document.body=new Element('body',document);
  const create=document.createElement;
  document.createElement=tag=>{
    const el=create(tag);
    if(tag==='select')el.add=option=>el.append(option);
    return el;
  };
  globalThis.document=document;
  globalThis.Option=class extends Element {
    constructor(text,value){super('option');this.textContent=text;this.value=value;}
  };
  t.after(()=>{delete globalThis.document;delete globalThis.Option;});
  const calls=[],saved=[];
  const api=async(route,input)=>{
    if(!input)return {revision:3,rank,history:[]};
    calls.push({route,input});
    return send(input);
  };
  const controls=mountReportRanks({api,json:x=>x,actor:{role:'admin'},onSave:r=>saved.push(r)});
  const group=controls.row(report,create('button'));
  const button=group.querySelector('.report-rank');
  async function open() {
    await button.click();
    const dialog=document.body.children.at(-1);
    const form=dialog.children.find(el=>el.tag==='form');
    const [choice,name,save,cancel]=form.elements;
    const select=(rank,text)=>{choice.value=rank;name.value=text;form.oninput();};
    const submit=()=>form.onsubmit({preventDefault(){}});
    return {dialog,save,cancel,select,submit};
  }
  return {calls,saved,button,open};
}

test('未設定は空欄で名前を読み取れ、変更を取り消すと送信しない',async t=>{
  const {button,open,calls}=screen(t);
  assert.equal(button.textContent,'');
  assert.match(button.attributes['aria-label'],/書名が重なる.*未設定/);
  const {dialog,select,save,cancel}=await open();
  select('C','  ');
  assert.equal(save.disabled,true);
  select('C','小林');
  assert.equal(save.disabled,false);
  cancel.click();
  assert.equal(dialog.open,false);
  assert.deepEqual(calls,[]);
});

// 確認の保存などで更新番号だけが先にそろっても、古い表示から別のランクを上書きしない。
test('履歴とランクが違うときは更新番号が同じでも変更できない',async t=>{
  const {open,calls}=screen(t,undefined,'A');
  const {dialog,save,select,submit}=await open();
  select('B','確認係');
  assert.match(dialog.querySelector('.rank-message').textContent,/更新/);
  assert.equal(save.disabled,true);
  await submit();
  assert.equal(calls.length,0);
});

test('競合時は選択を保持し、古い画面で再送できない',async t=>{
  const {open,calls,saved}=screen(t,()=>{throw Object.assign(new Error(),{status:409});});
  const {dialog,save,select,submit}=await open();
  select('B','山田');
  await submit();
  assert.equal(dialog.open,true);
  assert.match(dialog.querySelector('.rank-message').textContent,/更新/);
  assert.equal(dialog.querySelector('input').value,'山田');
  assert.equal(save.disabled,true);
  await submit();
  assert.equal(calls.length,1);
  assert.deepEqual(saved,[]);
});

test('送信中の連打を防ぎ、通信失敗時の再試行で同じ受付キーを送る',async t=>{
  let interrupt;
  const failure=new Promise((_,reject)=>{interrupt=reject;});
  const result={...report,revision:4,rank:'A'};
  const {open,calls,saved}=screen(t,()=>calls.length===1?failure:{report:result});
  const {dialog,select,submit,cancel}=await open();
  select('A','高橋');
  const pending=submit();
  assert.equal(cancel.disabled,true);
  await submit();
  assert.equal(calls.length,1);
  interrupt(new Error('切断'));
  await pending;
  await submit();
  assert.deepEqual(calls[1],calls[0]);
  assert.equal(calls[0].route,'reports/book/rank');
  assert.equal(calls[0].input.revision,3);
  assert.ok(calls[0].input.requestId);
  assert.deepEqual(saved,[result]);
  assert.equal(dialog.open,false);
});
