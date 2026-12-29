import assert from 'node:assert/strict';
import test from 'node:test';
import {scenario} from '../dist/bugs/release-scenario-model.mjs';

const at = time=>'2027-02-10T'+time;
const task = (key,stage,assignee,time,fields)=>({key,stage,assignee,at:at(time),...fields});
const rows = [
  task('pub','publish',null,'16:00'),
  task('f','fix','開発者','10:00',{reportId:'report'}),
  task('p','provide','開発者','12:00',{reportId:'report'}),
  task('a','retest','甲','17:30',{reportIds:['report']}),
  task('b','retest','甲','13:00',{reportIds:['report']})
];
const person = (name,role,available)=>({name,role,available,other:1});
const data = {publishAt:at('16:00'),tasks:[{key:'f',points:2},{key:'a',points:1},{key:'b',points:0.5}],
  people:[person('開発者','開発',5),person('甲','テスト',2),person('乙','兼任',3),person('丙','テスト',null)]};
const reports = new Map([['report',{rank:'B',status:'working'}]]);
const run = (...edits)=>scenario(rows,data,reports,new Map(edits.map(([key,assignee,time])=>
  [key,{assignee,at:time?at(time):null}])));
const member = (result,name)=>result.load.members.find(m=>m.name===name);

test('同じ修正を共有する2組の片方を替えても総量と時刻が変わらない',()=>{
  const before = run(), after = run(['a','乙','17:30']);
  assert.equal(before.load.remaining.total,3.5);
  assert.equal(after.load.remaining.total,3.5);
  assert.equal(member(before,'甲').excess,0.5);
  assert.equal(member(after,'甲').margin,0.5);
  assert.equal(member(after,'乙').margin,1);
  assert.equal(before.deadline.decision,after.deadline.decision);
  assert.match(after.deadline.decision,/\+1時間30分/);
});

test('提供を後ろに動かすと関連する2組の見込みを確認する。提供のptは加算しない',()=>{
  const result = run(['p','乙','15:30'],['a','乙','15:00']);
  assert.deepEqual([...result.deadline.reversed],['a','b']);
  assert.match(result.constraints.get('a').join(' '),/提供待ち.*15:30/);
  assert.equal(member(result,'乙').remaining.total,1);
});

test('開発とテストの役割違い、引受可能pt不明、担当未定と見込み未入力を区別する',()=>{
  assert.equal(run(['a','開発者','15:00']).unfit,1);
  assert.equal(run(['p','甲','12:00']).unfit,1);
  const unknown = run(['a','丙','15:00']);
  assert.equal(unknown.unfit,0);
  assert.equal(member(unknown,'丙').margin,null);
  assert.deepEqual(run(['a',null,null]).constraints.get('a').slice(0,2),['担当未定','見込み未入力']);
  assert.match(run(['a','乙',null]).deadline.decision,/日程保留/);
});

test('複数の仮変更があっても取得した予定・負荷・報告を変えない。取消で現在の表示に戻せる',()=>{
  const baseline = structuredClone({rows,data,reports});
  const current = run();
  const trial = run(['a','乙','14:00'],['b','甲','16:00'],['pub',null,'18:00']);
  assert.match(trial.deadline.decision,/余裕なし/);
  assert.deepEqual({rows,data,reports},baseline);
  assert.deepEqual(run(),current);
});
