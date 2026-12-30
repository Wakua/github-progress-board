import {test} from 'node:test';
import assert from 'node:assert/strict';
import {addGoal,addTask,emptyWorkspace,registerProject} from '../dist/workspace.mjs';
import {savePeriod} from '../dist/manual-period.mjs';
import {manualGanttModel} from '../dist/manual-gantt.mjs';
import {workCategory} from '../dist/engine.mjs';

function plan() {
  const {data,id}=registerProject(emptyWorkspace(),{name:'市民音楽会'});
  const goal=addGoal(data,id,{title:'開演準備'});
  function task(title,startDate,endDate) {
    const row=addTask(data,id,{title,goalId:goal.id,status:'todo'});
    if (startDate) row.iterationId=savePeriod(data,id,{title,startDate,endDate});
    return row;
  }
  return {data,id,task};
}

test('手動ガントの期限切れは要対応の作業自身の期限超過と一致する',()=>{
  const {data,id,task}=plan();
  const late=task('舞台を整える','2027-01-05','2027-01-08');
  const today=task('照明を調整する','2027-01-10','2027-01-10');
  today.deps=[late.id];
  task('本番を通す','2027-01-11','2027-01-12');
  task('楽器を運ぶ');
  const blank=task('客席を点検する');
  data.iterations.push({id:'blank',projectId:id,title:'日付なし',startDate:null,durationDays:null});
  blank.iterationId='blank';
  const done=task('演目を決める','2027-01-02','2027-01-04');
  done.status='done';
  const outside=task('会場を予約する','2010-01-02','2010-01-02');
  const before=structuredClone(data);
  const date='2027-01-10';
  const {result}=manualGanttModel(data,date);
  const overdue=result.tasks.filter(item=>item.overdue).map(item=>item.key);
  assert.deepEqual(overdue,['local:'+late.id,'local:'+outside.id]);
  assert.deepEqual(overdue,data.tasks.filter(row=>workCategory(data,row,date)?.reasons
    .some(reason=>reason.startsWith('期限超過'))).map(row=>'local:'+row.id));
  assert.deepEqual(data,before);
  assert.equal(manualGanttModel(data,'2027-01-11').result.tasks.find(item=>item.key==='local:'+today.id).overdue,true);
});

test('前提の終了より後続の開始が早いときだけ、完了状態や棒の有無を問わず日程の矛盾を知らせる',()=>{
  const {data,task}=plan();
  const preparation=task('照明を調整する','2027-01-11','2027-01-15');
  const undated=task('演目を決める');
  const rehearsal=task('本番を通す','2027-01-05','2027-01-08');
  const same=task('照明を点検する','2027-01-15','2027-01-16');
  const later=task('会場を片付ける','2027-01-16','2027-01-19');
  const blank=task('返却する');
  const missing=task('演目を配る','2027-01-03','2027-01-03');
  for (const item of [rehearsal,same,later,blank]) item.deps=[undated.id,preparation.id];
  missing.deps=[undated.id];
  const conflicts=date=>manualGanttModel(data,date).result.tasks.filter(t=>t.dateConflict).map(t=>t.key);
  for (const status of ['todo','done']) {
    preparation.status=status;
    const before=structuredClone(data);
    for (const date of ['2027-01-10','2050-01-01']) assert.deepEqual(conflicts(date),['local:'+rehearsal.id]);
    assert.deepEqual(data,before);
  }
});
