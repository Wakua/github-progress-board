import test from 'node:test';
import assert from 'node:assert/strict';
import { adjustmentState } from '../dist/gantt-adjust-view.mjs';
import { preview } from '../dist/gantt-adjustment.mjs';
import { buildProposals, selectProposals } from '../dist/gantt-proposals.mjs';

const day = n=>'2027-03-'+String(n).padStart(2,'0');
const note = (n,certainty='confirmed')=>({date:day(n),certainty});
const work = (key,owner,remainingPoints,due=12,predecessorKeys=[])=>({
  key,owner,remainingPoints,due:note(due),kind:'work',predecessorKeys,
});
function example(tasks,planned=12,owners=['甲','乙','丙']) {
  const release={...work('公開',null,0,planned,tasks.map(t=>t.key)),kind:'release'};
  const seed={baseDate:day(10),planned:note(planned),releaseKey:release.key,tasks:[...tasks,release]};
  const people=owners.map(id=>({id,roles:['開発'],capacity:16,assigned:0,blocked:[],from:day(10),through:day(31)}));
  const entries=seed.tasks.map(({key},order)=>({key,order,role:'開発',start:day(10),send:0,receive:0,included:false,reducible:false}));
  return {seed,settings:{enabled:true,people,tasks:entries},history:[]};
}
const ideas=(scenario,goal,focus)=>selectProposals(buildProposals(adjustmentState(scenario)),goal,focus);

test('公開予定内に戻る案を先に出し、遅れを縮めるだけの案と分ける',()=>{
  const plan=example([work('A','甲',2),work('B','甲',1),work('C','甲',1)]);
  const a=ideas(plan);
  assert.equal(a.status,'ready');
  assert.deepEqual(a.moves.map(x=>[x.key,x.to,x.advance,x.onTime]),[
    ['A','乙',4,true],['A','丙',4,true],['B','乙',3,false],['B','丙',3,false],
    ['C','乙',3,false],['C','丙',3,false],
  ]);
  assert.equal(a.m.date,day(16)); // 土日をまたいだ短縮は暦日で示す。
  assert.equal(a.moves[0].n.date,day(12));
  assert.deepEqual(a.cuts,[]);
});

test('絞り込み前の計画順を使い、反映後と取消後は全案を作り直す',()=>{
  const plan=example([work('B','甲',2),work('A','甲',2)]);
  plan.seed.tasks.reverse();
  const state=adjustmentState(plan), original=structuredClone(state);
  const a=selectProposals(buildProposals(state));
  assert.equal(a.moves[0].key,'B');
  const next=preview(state,a.moves[0].change);
  assert.equal(next.next.schedule.calculated,a.moves[0].n.date);
  plan.history.push([...next.changes.values()]);
  assert.equal(ideas(plan).status,'achieved');
  plan.history.pop();
  assert.deepEqual(ideas(plan),a);
  assert.deepEqual(state,original);
});

test('公開予定が未確定、試算条件なし、改善なしを分ける',()=>{
  const plan=example([work('A','甲',4)]);
  assert.equal(ideas(plan).status,'none');
  plan.seed.planned=note(11,'tentative');
  assert.equal(ideas(plan).status,'unknown');
  plan.settings.enabled=false;
  assert.equal(ideas(plan).status,'unknown');
});

test('役割・余力・引継ぎの不足した候補を表示用の理由とともに除く',()=>{
  const plan=example([work('A','甲',2),work('B','甲',2)]);
  plan.settings.people[1].roles=['テスト'];
  plan.settings.people[2].capacity=null;
  const a=ideas(plan);
  assert.equal(a.status,'unknown');
  assert.equal(a.moves.length,0);
  assert.deepEqual(a.excluded.map(t=>t.reason),['役割外','余力不明','役割外','余力不明']);
  plan.settings.tasks[0].send=null;
  assert.ok(ideas(plan).excluded.some(x=>x.reason==='引継ぎ不明'));
});

test('指定作業の遅れを減らし、遅れる別の作業と増える待ちも返す',()=>{
  const plan=example([work('A','甲',2,10),work('B','甲',1,10),work('C','乙',1,10)]);
  const a=ideas(plan,'due','B');
  assert.equal(a.status,'ready');
  assert.equal(a.moves[0].worse.length,0);
  assert.ok(a.moves.every(x=>x.better.includes('B')));
  const b=a.moves.find(x=>x.key==='B' && x.to==='乙');
  assert.deepEqual([b.m.days,b.n.days,b.m.late,b.n.late],[3,2,2,2]);
  assert.deepEqual([b.worse,b.later,b.waiting],[['C'],['C'],['C']]);
  assert.deepEqual([b.m.gaps.get('B'),b.n.gaps.get('B')],[2,0]);
  assert.equal(ideas(plan,'due','C').status,'achieved');
});

test('改善しても超過件数を増やす案と公開を遅らせる案を選ばない',()=>{
  const plan=example([work('A','甲',3,15),work('B','甲',2,10),work('C','乙',1,10)]);
  const all=buildProposals(adjustmentState(plan));
  const more=all.options.find(x=>x.key==='B' && x.to==='乙');
  assert.ok(more.n.days<more.m.days && more.n.late>more.m.late);
  assert.ok(!selectProposals(all,'due').moves.includes(more));
  const other=example([work('A','甲',2),work('B','甲',1,10),work('C','乙',3,20)]);
  const choices=buildProposals(adjustmentState(other));
  const later=choices.options.find(x=>x.key==='B' && x.to==='乙');
  assert.ok(later.n.days<later.m.days && later.advance<0);
  assert.ok(!selectProposals(choices,'due').moves.includes(later));
});

test('仮置きの期日を達成済みや超過に数えない',()=>{
  const plan=example([work('A','甲',2,10),work('B','甲',1,12)]);
  plan.seed.tasks[0].due.certainty='tentative';
  const a=ideas(plan,'due');
  assert.deepEqual([a.status,a.m.late,a.m.unknown],['unknown',0,1]);
  assert.equal(ideas(plan,'due','A').status,'unknown');
  assert.equal(ideas(plan,'due','B').status,'achieved');
});

test('負荷は指定した担当からの移動に限り、2人の差が縮む案を最大残量の順に並べる',()=>{
  const plan=example([work('A','甲',2),work('B','甲',1),work('C','甲',1)]);
  const a=ideas(plan,'load','甲');
  assert.deepEqual(a.moves.map(x=>x.n.peak),[2,2,3,3,3,3]);
  assert.deepEqual([a.moves[0].balance,a.moves[0].help],[8,4]);
  assert.equal(ideas(plan,'load','乙').status,'none');
  assert.equal(ideas(plan,'load','丁').status,'unknown');
  assert.deepEqual(ideas(example([work('A','甲',2)]),'load').moves,[]);
});

test('平準化で超過や総待ちを増やさず、余力を引継ぎと既存割当で二重に減らさない',()=>{
  const plan=example([work('A','甲',1),work('B','甲',3,20),work('C','乙',1,10)]);
  const all=buildProposals(adjustmentState(plan));
  const worse=all.options.find(x=>x.key==='A' && x.to==='乙');
  assert.ok(worse.balance>0 && worse.worse.includes('C'));
  assert.ok(!selectProposals(all,'load').moves.includes(worse));
  plan.seed.tasks[2].due=note(20);
  Object.assign(plan.settings.people[1],{capacity:3,assigned:1,
    blocked:[{kind:'assigned',start:day(16),finish:day(16)}]});
  Object.assign(plan.settings.tasks[0],{receive:0.25,included:true});
  const a=ideas(plan,'load').moves.find(x=>x.key==='A' && x.to==='乙');
  assert.deepEqual([a.n.pt['乙'],a.help],[2,0]);
  plan.settings.tasks[0].included=false;
  assert.ok(ideas(plan,'load').excluded.some(x=>x.to==='乙' && x.key==='A' && x.reason==='余力不足'));
});

test('2人の差が縮まっても待ちが増える案を除く',()=>{
  const plan=example([work('A','甲',1),work('B','乙',1),work('C','甲',3,20)]);
  plan.settings.tasks[2].start=day(12);
  const all=buildProposals(adjustmentState(plan));
  const x=all.options.find(x=>x.key==='A' && x.to==='乙');
  assert.ok(x.help<0 && x.balance>0 && !x.worse.length && x.advance===0);
  assert.ok(!selectProposals(all,'load').moves.includes(x));
});

test('削減可能な作業だけを1pt減らし、担当変更と負荷の案には混ぜない',()=>{
  const plan=example([work('A','甲',3,10),work('B','甲',2,10),work('C','甲',1,10)]);
  plan.settings.tasks[0].reducible=true;
  plan.settings.tasks[2].reducible=true;
  const state=adjustmentState(plan), original=structuredClone(state);
  const all=buildProposals(state);
  assert.deepEqual(all.options.filter(x=>x.cut).map(x=>x.key),['A']);
  for (const goal of ['launch','due']) {
    const a=selectProposals(all,goal);
    assert.ok(a.moves.length && a.moves.every(x=>!x.cut));
    assert.equal(a.cuts.length,1);
    const [cut]=a.cuts;
    assert.deepEqual([cut.from,cut.to,cut.points,cut.change.remainingPoints],['甲','甲',3,2]);
    assert.equal(preview(state,cut.change).next.schedule.calculated,cut.n.date);
  }
  assert.deepEqual(selectProposals(all,'load').cuts,[]);
  assert.deepEqual(state,original);
});

test('試算で変更中の担当と残量を使い、端数を保ち次の1ptが削れないときは止める',()=>{
  const plan=example([work('A','甲',3,10)]);
  plan.settings.tasks[0].reducible=true;
  const state=adjustmentState(plan);
  const change={key:'A',owner:'乙',remainingPoints:1.1,startDate:day(10),due:note(10)};
  plan.history.push([change]);
  const [cut]=ideas(plan,'due','A').cuts;
  assert.deepEqual([cut.from,cut.to,cut.change.remainingPoints],['乙','乙',0.1]);
  plan.history.push([cut.change]);
  assert.ok(!buildProposals(adjustmentState(plan)).options.some(x=>x.cut));
  assert.equal(state.original.tasks[0].remainingPoints,3);
});

test('公開作業に残ptがあれば比較に含め、公開日の遅れを個別の超過件数に加えない',()=>{
  const plan=example([work('A','甲',1)],11);
  Object.assign(plan.seed.tasks[1],{remainingPoints:2,owner:'甲'});
  plan.settings.tasks[1].reducible=true;
  const result=ideas(plan);
  assert.equal(result.m.late,0);
  assert.deepEqual(result.cuts.map(x=>[x.key,x.n.date,x.onTime]),[['公開',day(11),true]]);
});

test('1pt削っても他の前提が同じ日に残る場合は公開を早める案にしない',()=>{
  const plan=example([work('A','甲',3),work('B','乙',3)]);
  plan.settings.tasks[0].reducible=true;
  const a=ideas(plan);
  assert.equal(a.status,'none');
  assert.deepEqual(a.cuts,[]);
  assert.equal(ideas(plan,'due','A').status,'achieved');
});

test('引継ぎの有無にかかわらず総待ちが1日から2日へ増える案を除く',()=>{
  const plan=example([work('C','乙',2,20),work('A','甲',1,20),work('B','甲',3,20)],20,['甲','乙']);
  for (const receive of [0,0.25]) {
    plan.settings.tasks[1].receive=receive;
    const all=buildProposals(adjustmentState(plan));
    const x=all.options.find(a=>a.key==='A');
    assert.deepEqual([x.m.wait,x.n.wait,x.help,x.n.handoffWait],[1,2,-1,receive ? 2 : 0]);
    assert.deepEqual(x.n.ownerWait,{甲:0,乙:2});
    assert.equal(x.n.waits.get('A'),2);
    assert.deepEqual(x.waiting,['A']);
    assert.ok(!selectProposals(all,'load').moves.includes(x));
  }
});

test('引継ぎで二乗和が増えても、残量差が縮み公開・超過・待ちが悪化しなければ候補に残す',()=>{
  const plan=example([work('A','甲',1,20),work('B','甲',2,20),work('C','乙',1,20)],20,['甲','乙']);
  Object.assign(plan.settings.tasks[0],{send:0.5,receive:0.5});
  plan.settings.tasks[2].start=day(12);
  const x=ideas(plan,'load','甲').moves.find(a=>a.key==='A');
  assert.deepEqual([x.m.pt,x.n.pt],[{甲:3,乙:1},{甲:2.5,乙:2.5}]);
  assert.deepEqual([x.balance,x.help,x.advance,x.worse],[-2.5,0.5,0,[]]);
  plan.settings.tasks[2].start=day(10);
  assert.ok(!ideas(plan,'load','甲').moves.some(a=>a.key==='A'));
});

test('公開済みは3目的とも情報不足にせず、別の未完了作業を動かさない',()=>{
  const plan=example([work('A','甲',1,10)]);
  plan.seed.tasks.at(-1).done=true;
  plan.seed.planned=null;
  const all=buildProposals(adjustmentState(plan));
  assert.equal(all.m.published,true);
  assert.deepEqual(all.options,[]);
  for (const goal of ['launch','due','load']) {
    const a=selectProposals(all,goal);
    assert.deepEqual([a.status,a.reasons,a.moves,a.cuts],['published',[],[],[]]);
  }
  plan.seed.releaseKey=null;
  assert.equal(ideas(plan).status,'unknown');
});

test('元の計画にいない同点候補は試算条件への登録順を保つ',()=>{
  const plan=example([work('B','甲',2,10),work('A','甲',2,10)],12,['甲','乙','丙']);
  const all=buildProposals(adjustmentState(plan));
  for(const goal of ['launch','due','load']) {
    assert.deepEqual(selectProposals(all,goal).moves.map(x=>[x.key,x.to]),
      [['B','乙'],['B','丙'],['A','乙'],['A','丙']]);
  }
});

test('同点案は完了済みを含む元の計画の担当出現順。未登録の担当は候補に加えない',()=>{
  const plan=example([work('D','丁',1),work('C','丙',1),work('A','甲',2,10),work('B','甲',2,10)]);
  plan.seed.tasks[0].done=plan.seed.tasks[1].done=true;
  const all=buildProposals(adjustmentState(plan));
  for (const goal of ['launch','due','load']) {
    assert.deepEqual(selectProposals(all,goal).moves.map(x=>[x.key,x.to]),
      [['A','丙'],['A','乙'],['B','丙'],['B','乙']]);
  }
});
