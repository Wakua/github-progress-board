import test from 'node:test';
import assert from 'node:assert/strict';
import { compareDates, dateStorageKey, openDateStore, simulationDates, readForecast, validateDateNote } from '../dist/gantt-date-model.mjs';
import { releaseComparison } from '../dist/gantt-calendar.mjs';
import { dueDescription } from '../dist/gantt-date-view.mjs';

const note = (date='2027-03-10',certainty='確定') => ({date,certainty,reason:'日程会議'});
const issues = ['a','b','c','d','public'].map(key=>({key,planning:{sourceProjectId:'p'}}));
const tasks = issues.map(({key})=>({key,earliestFinish:{date:'2027-03-11'}}));

function fixture() {
  const data = new Map();
  const storage = {getItem:key=>data.get(key) ?? null, setItem:(key,value)=>data.set(key,value)};
  return (items=issues)=>openDateStore(storage,'key',items);
}

test('保存先は手元の計画・リポジトリ・Project・リリースを区別する',()=>{
  const key = dateStorageKey('a','b','c','d');
  assert.equal(key,dateStorageKey('a','B','c','d'));
  for (let index=0;index<4;index++) {
    const parts = ['a','b','c','d'];
    parts[index] = 'other';
    assert.notEqual(key,dateStorageKey(...parts));
    parts[index] = '';
    assert.equal(dateStorageKey(...parts),null);
  }
});

test('日付の未設定と未取得を混ぜず、誤った日付や長過ぎる根拠を拒む',()=>{
  const open = fixture();
  assert.equal(open().note('a'),undefined);
  open().save('a',note(null));
  assert.deepEqual(open().note('a'),note(null,'不明'));
  assert.deepEqual(validateDateNote(note('2028-02-29')),note('2028-02-29'));
  for (const invalid of [note('2027-02-29'),note('2027-13-01'),note(''),note('2027-03-10','完了'),
    {...note(),reason:'a'.repeat(501)}]) assert.throws(()=>open().save('a',invalid));
  assert.equal(open().note('a').date,null);
});

test('別タブの更新を失わず、作業取得不足や取得元変更時も元の指定を保持する',()=>{
  const open = fixture();
  const stale = open();
  open().save('a',note());
  assert.throws(()=>stale.save('b',note()),/再読み込み/);
  open().save(null,note(),'a');
  const other = open([{key:'a',planning:{sourceProjectId:'other'}}]);
  assert.equal(other.note('a'),undefined);
  assert.equal(other.missingShip,true);
  other.save(null,note('2027-03-20'));
  assert.equal(open().shipKey,'a');
  assert.equal(open().release.date,'2027-03-20');
  assert.deepEqual(open().note('a'),note());
  assert.throws(()=>open([]).save('a',note()));
  assert.throws(()=>open([]).save(null,note(),'a'));
  assert.throws(()=>openDateStore({getItem:()=>'{bad'},'key',issues));
});

test('公開作業を除外し、仮置き・完了済み・期日内の下限から超過や完了を断定しない',()=>{
  const open = fixture();
  open().save(null,note(),'public');
  for (const key of ['a','b','public']) open().save(key,note());
  open().save('c',note('2027-03-10','仮置き'));
  open().save('d',note('2027-03-11'));
  const result = compareDates(issues,tasks.map(t=>t.key==='b'?{...t,completion:{value:'done'}}:t),open());
  assert.equal(result.late,1);
  assert.equal(result.pending,2);
  assert.deepEqual(result.rows.map(dueDescription),[
    '期日超過 1日以上','完了・実績日未確認','期日未確定','最短日だけのため判定保留','公開に当たる作業',
  ]);
  assert.equal(dueDescription(compareDates(issues,[],open()).rows[0]),'日程未算出');
});

test('試算には根拠を渡さず、公開作業の指定と算出結果がそろうまで見込みを出さない',()=>{
  const open = fixture();
  const scope = {projectUrl:'p',milestoneUrl:'m',baseDate:'2027-03-10'};
  const input = ()=>simulationDates(open(),issues,scope);
  const compute = ()=>({before:{calculated:'2027-03-15',tasks:[{key:'a',finish:{date:'2027-03-14'}}]}});
  assert.equal(readForecast(compute,input()).calculated,undefined);
  open().save(null,note(),'public');
  open().save('a',note());
  assert.equal(JSON.stringify(input()).includes('日程会議'),false);
  assert.equal(readForecast(()=>null,input()).calculated,undefined);
  const forecast = readForecast(compute,input());
  assert.equal(forecast.calculated,'2027-03-15');
  assert.equal(dueDescription(compareDates(issues,tasks,open(),forecast).rows[0]),'期日超過 4日');
  for (const certainty of ['仮置き','不明']) {
    const markup = releaseComparison({planned:'2027-03-10',calculated:forecast.calculated,certainty},scope.baseDate);
    assert.doesNotMatch(markup,/日超過/);
  }
});
