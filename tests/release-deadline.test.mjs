import assert from 'node:assert/strict';
import test from 'node:test';
import {compareDeadline} from '../dist/bugs/release-deadline.mjs';

const publish = {stage:'publish',key:'public',at:'2027-03-01T00:00'};
const task = (stage,key,at)=>({key,stage,assignee:'森',at});
const retest = {...task('retest','one',publish.at),reportIds:[]};
const fix = {...task('fix','fix','2027-02-27T17:00'),reportId:'r'};
const provide = {...task('provide','provide','2027-02-28T12:00'),reportId:'r'};
const linked = {...retest,reportIds:['r']};
const reports = (status,rank)=>new Map([['r',{status,rank}]]);

test('再テストで一番遅い組と公開予定を比べ、遅れるときだけ正の差を示す',()=>{
  for (const [at,text] of [
    ['2027-02-28T23:59','公開予定より前'],[publish.at,'余裕なし'],
    ['2027-03-01T00:01','+1分'],['2027-03-01T21:00','+21時間'],['2027-03-02T01:05','+25時間5分']
  ]) {
    const other = {...retest,key:'two',at:'2027-02-28T12:00'};
    const result = compareDeadline([publish,{...retest,at},other],new Map());
    assert.equal(result.comparisons.get('one').delta,text);
    assert.equal(result.decision,'最終見込み '+at.replace('T',' ')+' · '+text);
  }
});

test('A・Bの対応中は同じ報告の修正と提供を各1件、再テストは組ごとに数える',()=>{
  for (const rank of ['A','B']) {
    const result = compareDeadline([publish,{...fix,assignee:null},{...provide,at:null},
      {...linked,assignee:null},{...linked,key:'two',at:null}],reports('working',rank));
    assert.equal(result.decision,'日程保留 · 予定不足 4件');
    assert.deepEqual(result.missing.get('fix'),['担当']);
    assert.deepEqual(result.missing.get('provide'),['見込み']);
  }
});

test('修正後は提供だけが残り、Bのテスター確認待ちは再テストの担当と見込みが必要',()=>{
  const fixed = compareDeadline([publish,provide,linked],reports('fixed','B'));
  assert.equal(fixed.missing.size,0);
  assert.match(fixed.decision,/余裕なし/);
  const checking = compareDeadline([publish,{...linked,assignee:null,at:null}],reports('checking','B'));
  assert.equal(checking.decision,'日程保留 · 予定不足 1件');
  assert.deepEqual(checking.missing.get('one'),['担当','見込み']);
  assert.deepEqual(checking.comparisons.get('one').ranks,['B']);
});

test('関連するだけの報告は含めない。ランク変更や確認完了だけで必須の組を除かない',()=>{
  const unrelated = {...fix,reportId:'another',key:'unrelated',at:null};
  for (const status of ['checking','complete']) {
    const result = compareDeadline([publish,unrelated,{...linked,at:null}],reports(status,'C'));
    assert.deepEqual([...result.missing.keys()],['one']);
  }
  assert.equal(compareDeadline([publish,unrelated],new Map()).decision,'残りの組なし');
});

test('担当が不足したままでも入力済みの遅れは行に残し、全体は保留する',()=>{
  const result = compareDeadline([publish,{...linked,at:'2027-03-01T02:00',assignee:null}],reports('checking','B'));
  assert.match(result.decision,/日程保留/);
  assert.equal(result.comparisons.get('one').delta,'+2時間');
});

test('公開予定の未入力と関連報告の取得不足と情報の食い違いで日程を確定しない',()=>{
  assert.match(compareDeadline([retest],new Map()).decision,/公開予定未入力/);
  for (const byId of [new Map(),reports('received','A'),reports('invalid','A')]) {
    assert.match(compareDeadline([publish,linked],byId).decision,/日程保留.*再取得/);
  }
});

test('修正より早い提供、提供より早い再テストでは予定の順序を確認する',()=>{
  const result = compareDeadline([publish,{...fix,at:publish.at},provide,
    {...linked,at:'2027-02-28T10:00'}],reports('working','A'));
  assert.match(result.decision,/日程保留.*順序/);
  assert.deepEqual([...result.reversed],['provide','one']);
});
