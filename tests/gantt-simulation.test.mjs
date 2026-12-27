import test from 'node:test';
import assert from 'node:assert/strict';
import { simulateGantt } from '../dist/gantt-simulation.mjs';
import { simulationDates, readForecast } from '../dist/gantt-date-model.mjs';

const day = i=>'2027-03-'+String(i).padStart(2,'0');
const key = i=>'https://github.com/example/schedule/issues/'+i;
const note = (i,certainty='confirmed')=>({date:day(i),certainty});
const worker = (id,extra={})=>({id,roles:['兼任'],from:day(10),through:day(31),
  capacity:16,assigned:0,blocked:[],...extra});
const work = (id,owner,points,pre=[],extra={})=>({
  key:key(id),order:id,owner,role:'開発',kind:'work',remainingPoints:points,
  startDate:day(10),due:note(11),predecessorKeys:pre.map(key),...extra,
});
const point = (id,pre)=>work(id,null,0,pre,{kind:'point'});
const plan = (tasks,pre,change=null)=>({
  projectUrl:'https://github.com/users/example/projects/1',
  milestoneUrl:'https://github.com/example/schedule/milestone/1',
  baseDate:day(10),releaseKey:key(99),planned:note(12),
  tasks:[...tasks,{...point(99,pre),kind:'release'}],
  people:[worker('甲'),worker('乙')],change,
});
const row = (result,id)=>result.tasks.find(t=>t.key===key(id));
const load = (result,id)=>result.loads.find(w=>w.id===id);
const move = (id,owner,handoffs=[])=>({key:key(id),owner,handoffs});
const before = p=>simulateGantt(p).before;

test('並行する2経路が同時に判定を制約し、片方だけ短くしても公開は早まらない',()=>{
  const p=plan([work(1,'甲',2),work(2,'乙',2),point(3,[1,2])],[3]);
  const a=before(p);
  assert.equal(a.calculated,day(12));
  assert.deepEqual(row(a,3).via.map(x=>x.key),[key(1),key(2)]);
  assert.ok(a.tasks.every(t=>t.critical && t.slack===0));
  p.tasks[1].remainingPoints=1;
  const b=before(p);
  assert.equal(b.calculated,a.calculated);
  assert.equal(row(b,2).slack,1);
  assert.deepEqual(row(b,3).via,[{key:key(1),reason:'predecessor'}]);
  p.tasks[0].remainingPoints=3;
  assert.equal(before(p).calculated,day(13));
});

test('担当変更で元の作業が早まり、引受先の別作業と公開が遅れる。正式値と入力順を保つ',()=>{
  const p=plan([work(1,'甲',1),work(2,'甲',1),work(3,'乙',2)],[1,2,3],move(2,'乙'));
  const original=structuredClone(p);
  const result=simulateGantt(p);
  assert.deepEqual(p,original);
  const {before:a,after:b,shiftDays,affectedKeys}=result;
  assert.deepEqual([a.calculated,b.calculated,shiftDays],[day(12),day(13),1]);
  assert.deepEqual([row(a,2).finish.date,row(b,2).finish.date],[day(11),day(10)]);
  assert.deepEqual([row(a,3).finish.date,row(b,3).finish.date],[day(11),day(12)]);
  assert.deepEqual(affectedKeys,[key(2),key(3),key(99)]);
  assert.deepEqual(row(b,3).via,[{key:key(2),reason:'owner'}]);
  assert.equal(load(b,'乙').remainingPoints,3);
  p.tasks.reverse(); p.people.reverse();
  assert.deepEqual(simulateGantt(p),result);
  p.change=null;
  assert.deepEqual(before(p),a);
  assert.doesNotThrow(()=>JSON.stringify(result));
});

test('前提待ちと担当の空き待ちを分離し、公開を制約する担当の別作業をたどる',()=>{
  const p=plan([work(1,'乙',1),work(2,'甲',2),work(3,'甲',1,[1])],[3]);
  const a=before(p), c=row(a,3);
  assert.deepEqual(c.prerequisiteWait.map(w=>[w.days,w.keys]),[[1,[key(1)]]]);
  assert.deepEqual(c.ownerWait.map(w=>[w.days,w.keys]),[[1,[key(2)]]]);
  assert.deepEqual(c.via,[{key:key(2),reason:'owner'}]);
  assert.equal(row(a,1).slack,1);
  assert.equal(a.calculated,day(13));
});

test('先に予約した作業の前の空きにも割り当て、担当順と前提が重なる辺を二度数えない',()=>{
  const p=plan([work(1,'甲',1,[],{startDate:day(11)}),work(2,'甲',2)],[2]);
  const a=before(p),t=row(a,2);
  assert.deepEqual(t.segments.map(s=>s.start.date),[day(10),day(12)]);
  assert.equal(t.ownerWait[0].days,1);
  assert.ok(t.segments.every(s=>s.critical));
  assert.deepEqual(row(a,1).via,[{key:key(2),reason:'owner'}]);
  assert.deepEqual(t.via,[{key:key(1),reason:'owner'}]);
  const b=before(plan([work(1,'甲',1,[2]),work(2,'甲',1)],[1]));
  assert.deepEqual(row(b,1).via,[{key:key(2),reason:'predecessor'}]);
  assert.equal(row(b,1).ownerWait.length,0);
});

test('金曜の端数を使い切ると土曜に公開でき、0.5pt増やすと月曜まで延びる',()=>{
  const p=plan([work(1,'甲',0.5,[],{startDate:day(12)}),work(2,'甲',0.5,[1])],[2]);
  const a=before(p);
  assert.equal(row(a,2).start.fraction,0.5);
  assert.equal(row(a,2).finish.date,day(12));
  assert.equal(a.calculated,day(13));
  p.tasks[1].remainingPoints=1;
  const b=before(p);
  assert.equal(row(b,2).finish.fraction,0.5);
  assert.equal(row(b,2).finish.date,day(15));
  assert.equal(b.calculated,day(16));
});

test('同日内の0.1と0.2は0.3に一致し、端数の差を丸めて消さない',()=>{
  const p=plan([work(1,'甲',0.1),work(2,'甲',0.2,[1]),work(3,'乙',0.3)],[2,3]);
  const a=before(p);
  assert.equal(row(a,2).finish.coordinate,0.3);
  assert.equal(row(a,3).finish.coordinate,0.3);
  assert.equal(row(a,3).slack,0.7);
  p.tasks[1].remainingPoints=0.90001;
  assert.equal(before(p).calculated,day(12));
});

test('完了済みの実績を再配分せず、未完了0ptは前提と開始条件を待つ',()=>{
  const p=plan([work(1,null,2,[],{done:true}),work(2,'甲',1,[1]),
    work(3,null,0,[2],{startDate:day(12)})],[3]);
  const a=before(p);
  assert.equal(row(a,1).finish,null);
  assert.equal(load(a,'甲').remainingPoints,1);
  assert.equal(row(a,3).finish.date,day(12));
  assert.equal(a.calculated,day(13));
  p.change=move(1,'乙');
  assert.equal(simulateGantt(p).after,null);
});

test('受渡は同日、後続作業は翌平日、正の残量がある公開作業には翌日を足さない',()=>{
  const p=plan([work(1,'甲',1,[],{startDate:day(12)}),point(2,[1])],[2]);
  p.tasks[2]=work(99,'乙',1,[2],{kind:'release'});
  const a=before(p);
  assert.equal(row(a,2).finish.date,day(12));
  assert.equal(a.calculated,day(15));
});

test('計画順、同順位のキー、入力配列の順の違いを区別する',()=>{
  const p=plan([work(2,'甲',1,[],{order:1}),work(1,'甲',1)],[2]);
  assert.equal(before(p).calculated,day(12));
  p.tasks[0].order=0;
  assert.equal(before(p).calculated,day(11));
  assert.equal(row(before(p),1).critical,null);
});

test('同じ人の変更は引継ぎ不要。引受先には追加分だけを一度計上する',()=>{
  const h={id:'shared',owner:'乙',points:0.25,included:false};
  const p=plan([work(1,'甲',1.25)],[1],move(1,'乙',[h,h]));
  p.people[1]=worker('乙',{capacity:3,through:day(15),assigned:1,blocked:[
    {kind:'assigned',start:day(10),finish:day(10)},
    {kind:'leave',start:day(12),finish:day(12)},
  ]});
  const r=simulateGantt(p);
  assert.equal(load(r.before,'乙').available,2);
  assert.equal(load(r.after,'乙').available,0.5);
  assert.equal(r.after.handoffs.length,1);
  assert.equal(row(r.after,1).start.fraction,0.25);
  assert.equal(r.after.calculated,day(16));
  p.change=move(1,'乙',[{...h,included:true}]);
  assert.equal(load(simulateGantt(p).after,'乙').available,0.75);
  p.change=move(1,'甲',[h]);
  assert.deepEqual(simulateGantt(p).after,r.before);
});

test('兼任でも1人の枠を共有。役割不明、役割外、余力不足、引継ぎ不明は理由を分ける',()=>{
  const p=plan([work(1,'甲',1),work(2,'乙',1,[],{role:'テスト'})],[1,2],move(1,'乙'));
  assert.equal(simulateGantt(p).after.calculated,day(12));
  for (const [extra,reason] of [[{roles:[]},'役割不明'],[{roles:['テスト']},'役割外'],
    [{capacity:null},'余力不明'],[{capacity:1},'余力不足'],[{blocked:null},'稼働区間不明']]) {
    p.people[1]=worker('乙',extra);
    const result=simulateGantt(p);
    assert.equal(result.after,null);
    assert.ok(result.reasons.includes(reason));
  }
  p.people[1]=worker('乙');
  p.change.handoffs=null;
  assert.deepEqual(simulateGantt(p).reasons,['引継ぎ不明']);
});

test('担当未定の作業を0日と扱わず、別の人の日程は残す',()=>{
  const p=plan([work(1,null,1),work(2,'乙',2)],[1,2]);
  const a=before(p);
  assert.equal(a.calculated,null);
  assert.equal(a.differenceDays,null);
  assert.deepEqual(row(a,1).reasons,['担当未定']);
  assert.equal(row(a,2).finish.date,day(11));
  assert.equal(row(a,2).critical,null);
});

test('担当の既存割当の日時が不明なら期間合計だけを残し、矛盾する予約を使わない',()=>{
  const p=plan([work(1,'甲',1)],[1]);
  p.people[0].assigned=1;
  assert.equal(load(before(p),'甲').available,14);
  assert.equal(before(p).calculated,null);
  p.people[0].blocked=[{start:day(10),finish:day(10),kind:'assigned'},{start:day(10),finish:day(10),kind:'leave'}];
  assert.equal(before(p).calculated,null);
});

test('前提の欠落、循環、開始条件と計画順の不足、対象キーの重複を保留する',()=>{
  for (const task of [work(1,'甲',1,[7]),work(1,'甲',1,[1]),work(1,'甲',null),
    work(1,'甲',1,[],{startDate:'2027-02-29'}),work(1,'甲',1,[],{order:null})]) {
    assert.equal(before(plan([task],[1])).calculated,null);
  }
  assert.equal(before(plan([work(1,'甲',1),work(1,'乙',1)],[1])).calculated,null);
});

test('日付の受け渡しでは明示した公開作業を使い、期日不足と仮置きの比較を区別する',()=>{
  const p=plan([work(1,'甲',3)],[1]);
  const input=simulationDates({shipKey:key(99),note:()=>null},p.tasks,p);
  const data={...input,people:p.people,tasks:input.tasks.map((t,i)=>({...p.tasks[i],...t}))};
  const a=readForecast(simulateGantt,data);
  assert.equal(a.calculated,day(13));
  assert.equal(a.finishes.get(key(1)),day(12));
  assert.equal(before(data).differenceDays,null);
  data.planned=note(12,'tentative');
  assert.equal(before(data).differenceDays,1);
  assert.equal(before(data).tentative,true);
  data.releaseKey=null;
  assert.equal(before(data).calculated,null);
});

test('期間内で移動できる日を逆算し、休暇を空き待ちとして数えない',()=>{
  const p=plan([work(1,'甲',2),work(2,'乙',4)],[1,2]);
  p.people[0]=worker('甲',{capacity:15,blocked:[{kind:'leave',start:day(12),finish:day(12)}]});
  const a=before(p);
  assert.equal(row(a,1).slack,1);
  assert.equal(row(a,1).critical,false);
  p.tasks[0].remainingPoints=3;
  const b=before(p);
  assert.equal(row(b,1).slack,0);
  assert.deepEqual(row(b,1).ownerWait,[]);
  assert.equal(row(b,1).finish.date,day(15));
});

test('双方の引継ぎを別々に数え、矛盾した同一記録では試算しない',()=>{
  const h={id:'session',owner:'甲',points:0.25,included:false};
  const p=plan([work(1,'甲',1)],[1],move(1,'乙',[h,{...h,owner:'乙'}]));
  const a=simulateGantt(p).after;
  assert.equal(load(a,'甲').remainingPoints,0.25);
  assert.equal(load(a,'乙').remainingPoints,1.25);
  assert.equal(row(a,1).start.fraction,0.25);
  p.change.handoffs.push({...h,points:0.5});
  assert.deepEqual(simulateGantt(p).reasons,['引継ぎの重複が不整合']);
});

test('余力ちょうどなら移せるが、わずかな不足も丸めて候補に入れない',()=>{
  const p=plan([work(1,'甲',0.3),work(2,'乙',0.1)],[1,2],move(1,'乙'));
  p.people[1].capacity=0.4;
  assert.equal(load(simulateGantt(p).after,'乙').available,0);
  p.people[1].capacity=0.399;
  const r=simulateGantt(p);
  assert.equal(r.after,null);
  assert.deepEqual(r.shortfalls,[{id:'乙',points:0.001}]);
});

test('不明な前提は担当変更で消さない。同じ番号でも別のURLの作業は別に扱う',()=>{
  const p=plan([work(1,'甲',1),work(2,'乙',1)],[1],move(1,'乙'));
  p.tasks[1].key='https://github.com/example/other/issues/1';
  assert.equal(simulateGantt(p).after.tasks.length,3);
  p.tasks[0].predecessorKeys=null;
  assert.deepEqual(simulateGantt(p).reasons,['前提未取得']);
});

test('日中の既存割当を一度だけ除き、空き区間で作業を再開する',()=>{
  const p=plan([work(1,'甲',0.75)],[1]);
  p.people[0].assigned=0.25;
  p.people[0].blocked=[{start:{date:day(10),fraction:0.25},
    finish:{date:day(10),fraction:0.5},kind:'assigned'}];
  const a=before(p);
  const t=row(a,1);
  assert.equal(load(a,'甲').available,15);
  assert.equal(t.ownerWait[0].days,0.25);
  assert.equal(t.finish.coordinate,1);
  assert.equal(t.segments.length,2);
  assert.equal(t.critical,true);
});

test('稼働末で余裕がなくても、公開を制約しない2ptはCPにしない',()=>{
  const p=plan([work(1,'甲',2),work(2,'乙',10)],[1,2]);
  p.people[0]=worker('甲',{through:day(11),capacity:2});
  const a=before(p), t=row(a,1);
  assert.equal(a.calculated,day(24));
  assert.deepEqual([t.slack,t.releaseSlack,t.periodLimited,t.critical],[0,8,true,false]);
  assert.ok(t.segments.every(s=>s.critical===false));
  assert.deepEqual(a.tasks.filter(r=>r.critical).map(r=>r.key),[key(2),key(99)]);
  assert.deepEqual(row(a,99).via,[{key:key(2),reason:'predecessor'}]);
  p.tasks[1].remainingPoints=2;
  assert.ok(before(p).tasks.every(r=>r.critical && !r.periodLimited));
});

test('稼働末の制約を同じ担当の直前の作業までさかのぼり、別経路の公開制約は残す',()=>{
  const p=plan([work(1,'甲',1),work(2,'甲',1),work(3,'乙',4)],[2,3]);
  p.people[0]=worker('甲',{through:day(11),capacity:2});
  const a=before(p);
  for(const i of [1,2]){
    const t=row(a,i);
    assert.deepEqual([t.critical,t.periodLimited,t.slack,t.releaseSlack],[false,true,0,2]);
    assert.deepEqual(t.via,[]);
  }
  p.tasks[2].predecessorKeys=[key(1)];
  const b=before(p);
  assert.equal(row(b,1).critical,true);
  assert.equal(row(b,2).critical,false);
  assert.deepEqual(row(b,3).via,[{key:key(1),reason:'predecessor'}]);
});

test('引継ぎの空き待ちを担当と対象作業に一度だけ加え、週末と休暇を除く',()=>{
  const h={id:'H',owner:'乙',points:0.25,included:false};
  const p=plan([work(1,'乙',1.25),work(2,'甲',1)],[1,2],move(2,'乙',[h,h]));
  p.baseDate=day(12);
  p.people[1]=worker('乙',{capacity:10,from:day(12),blocked:[
    {kind:'leave',start:day(15),finish:day(15)},
  ]});
  const a=simulateGantt(p).after;
  assert.equal(a.handoffs.length,1);
  assert.equal(a.handoffs[0].start.date,day(16));
  assert.deepEqual(a.handoffs[0].ownerWait.map(w=>w.days),[1,0.25]);
  assert.deepEqual([a.wait,a.handoffWait,row(a,2).wait,load(a,'乙').wait],[1.25,1.25,1.25,1.25]);
  assert.deepEqual(row(a,2).ownerWait,[]);
});

test('未算出の待ちと、公開の前提に入らない作業の影響を混同しない',()=>{
  const p=plan([work(1,'甲',1),work(2,'乙',5)],[1]);
  const a=before(p);
  assert.equal(a.calculated,day(11));
  assert.deepEqual([a.wait,a.handoffWait,a.published],[0,0,false]);
  assert.equal(row(a,2).critical,null);
  p.tasks[1].predecessorKeys=null;
  const b=before(p);
  assert.equal(b.calculated,day(11));
  assert.equal(b.wait,null);
  assert.equal(row(b,2).wait,null);
});
