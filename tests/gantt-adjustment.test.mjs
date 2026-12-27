import assert from 'node:assert/strict';
import test from 'node:test';
import { metrics, preview, proposal, readConditions, makePlan } from '../dist/gantt-adjustment.mjs';
import { adjustmentState } from '../dist/gantt-adjust-view.mjs';
import { memberProblem, sourceOf, reviewReason } from '../dist/gantt-adjust-validation.mjs';
import { simulateGantt } from '../dist/gantt-simulation.mjs';

function scenario(){
  const baseDate='2027-03-10';
  const due={date:'2027-03-11',certainty:'confirmed'};
  const work={key:'a',kind:'work',owner:'甲',remainingPoints:1.25,predecessorKeys:[],due};
  const tasks=[work,{...work,key:'b'},{...work,key:'r',owner:null,kind:'release',remainingPoints:0,predecessorKeys:['a','b']}];
  const people=['甲','乙','丙'].map(id=>({id,roles:['開発'],from:baseDate,through:'2027-03-31',capacity:12,assigned:0,blocked:[]}));
  const conditions=tasks.map(({key},order)=>({key,order,start:baseDate,role:'開発',send:.25,receive:.25,included:false,reducible:false}));
  return {seed:{baseDate,planned:due,releaseKey:'r',tasks},history:[],settings:{enabled:true,people,tasks:conditions}};
}
function move(state,owner) {
  return {...proposal(state.original.tasks[0]),owner};
}

test('担当変更を続けても元の引継ぎだけを計上し、元の割当に戻せる',()=>{
  const input=scenario();
  const original=structuredClone(input);
  const state=adjustmentState(input);
  const first=preview(state,move(state,'乙'));
  assert.equal(Boolean(first.error),false);
  const compare=simulateGantt({...state.original,change:{key:'a',owner:'乙',
    handoffs:['甲','乙'].map(owner=>({id:'a',owner,points:.25,included:false}))}});
  assert.deepEqual(first.next.schedule,compare.after);
  assert.deepEqual(input,original);
  input.history.push([...first.changes.values()]);
  const second=preview(adjustmentState(input),move(state,'丙'));
  assert.deepEqual(second.next.schedule.handoffs.map(t=>t.owner).sort(),['甲','丙'].sort());
  const undo=preview(adjustmentState(input),move(state,'甲'));
  assert.equal(undo.changes.size,0);
  assert.deepEqual(undo.next.schedule,state.current.schedule);
});

test('引継ぎ不明・役割外・容量不明は変更できず、算入済みなら二重控除しない',()=>{
  for(const [field,value] of [['send',null],['roles',['テスト']],['capacity',null]]) {
    const input=scenario();
    (field==='send'?input.settings.tasks[0]:input.settings.people[1])[field]=value;
    const state=adjustmentState(input);
    const attempt=preview(state,move(state,'乙'));
    assert.ok(attempt.error,field);
    assert.equal(attempt.next,undefined);
  }
  const input=scenario();
  input.settings.tasks[0].included=true;
  const state=adjustmentState(input);
  assert.equal(preview(state,move(state,'乙')).next.schedule.handoffs.length,0);
});

test('残量と仮置きの期日を変えても元の残量は不変で、仮置きは確定超過に含めない',()=>{
  const input=scenario();
  const state=adjustmentState(input);
  const change={...move(state,'甲'),remainingPoints:.25,due:{date:'2027-03-09',certainty:'tentative'}};
  const {next}=preview(state,change);
  assert.equal(metrics(next).unknown,1);
  assert.equal(next.rows.get('a').remainingPoints,.25);
  assert.equal(state.original.tasks[0].remainingPoints,1.25);
  assert.equal(next.rows.get('b').finish.date,'2027-03-11');
  assert.equal(next.schedule.calculated,'2027-03-12');
  assert.equal(state.current.rows.get('b').finish.date,'2027-03-12');
  assert.equal(state.current.schedule.calculated,'2027-03-13');
});

test('公開作業未指定では期日超過の合計を出さない',()=>{
  const input=scenario();
  input.seed.releaseKey=null;
  const state=adjustmentState(input);
  assert.equal(metrics(state.current).late,null);
  assert.equal(metrics(state.current).date,null);
});
test('完了済みの作業は変更しない',()=>{
  const input=scenario();
  input.seed.tasks[0].done=true;
  const state=adjustmentState(input);
  assert.match(preview(state,move(state,'乙')).error,/完了済み/);
});
test('範囲外の作業や任意の追加項目は試算用の入力から外す',()=>{
  const {seed,settings}=scenario();
  const dirty=structuredClone(settings);
  dirty.tasks.push({key:'outside'});
  dirty.people[0].comment='test';
  assert.deepEqual(readConditions(dirty,seed),settings);
  assert.equal(dirty.tasks.length,4);
});

test('区間と引受可能ptの矛盾は区別し、休日をまたぐ平日分だけを数える',()=>{
  const person={from:'2027-03-10',through:'2027-03-16',capacity:3,assigned:0};
  const span={kind:'leave',start:{date:'2027-03-12',fraction:0},finish:{date:'2027-03-15',fraction:1}};
  const check=(range,settings={})=>memberProblem({...person,...settings,blocked:[range]});
  assert.equal(check(span),'');
  assert.match(check({...span,finish:{date:'2027-03-14',fraction:1}}),/区間1.*平日/);
  assert.match(check(span,{through:'2027-03-12'}),/区間1.*稼働期間/);
  assert.match(check(span,{capacity:3.01}),/引受可能pt/);
  assert.match(check({...span,kind:'assigned'}),/既存割当pt/);
  assert.match(memberProblem({...person,blocked:[span,span]}),/区間2.*区間1/);
  assert.equal(check({...span,kind:'assigned',start:{...span.start,fraction:.75}},{assigned:1.25}),'');
});

test('再取得で開始日・順序・役割や基準日が変わったときだけ条件を再確認する',()=>{
  const {seed,settings}=scenario();
  const first=seed.tasks[0];
  for(const [order,t] of seed.tasks.entries()) {
    Object.assign(t,{order,role:'開発',startDate:seed.baseDate});
    settings.tasks[order].source=sourceOf(t);
  }
  assert.match(reviewReason(seed,settings),/旧形式/);
  settings.asOf=seed.baseDate;
  const copy=readConditions(JSON.parse(JSON.stringify(settings)),seed);
  assert.equal(reviewReason(seed,copy),'');
  for(const change of [{order:9},{role:'テスト'},{owner:'乙'},{startDate:'2027-03-22'}]){
    const updated={...seed,tasks:[{...first,...change}]};
    assert.match(reviewReason(updated,copy),/作業が変わり/);
    assert.equal(makePlan(updated,copy),null);
  }
  assert.match(reviewReason({...seed,baseDate:'2027-03-17'},copy),/基準日/);
  assert.throws(()=>readConditions({...settings,people:null},seed));
  assert.throws(()=>readConditions({...settings,tasks:[settings.tasks[0],...settings.tasks]},seed));
});

test('引継ぎで受け手が空くまでの2日も試算の空き待ち合計に含める',()=>{
  const input=scenario();
  const [a,b,r]=input.seed.tasks;
  a.remainingPoints=1;
  b.remainingPoints=3;
  input.seed.tasks.unshift({...a,key:'c',owner:'乙',remainingPoints:2});
  r.predecessorKeys.push('c');
  input.settings.tasks.unshift({...input.settings.tasks[0],key:'c'});
  input.settings.tasks.forEach((t,i)=>{t.order=i;t.send=0;});
  const state=adjustmentState(input);
  const {next}=preview(state,{...proposal(state.original.tasks[1]),owner:'乙'});
  assert.equal(metrics(state.current).wait,1);
  assert.equal(metrics(next).wait,2);
  assert.equal(next.schedule.handoffWait,2);
});
