import assert from 'node:assert/strict';
import test from 'node:test';
import { buildStatusGantt } from '../dist/status-gantt-model.mjs';
import { developmentRepo, statusGanttConfig, statusGanttSnapshots, today } from './status-gantt-fixture.mjs';

const baseDate = '2030-01-15';
const firstConfig = {...statusGanttConfig,rows:[statusGanttConfig.rows[0]]};

function decimalInput(remaining) {
  const [snapshot] = statusGanttSnapshots();
  snapshot.items = snapshot.items.slice(0,4).map((item,index)=>({...item,
    state:index===3?'open':'closed',closedAt:index===3?null:'2030-01-10T12:00:00Z'}));
  snapshot.planning.issues = snapshot.planning.issues.slice(0,4).map((issue,index)=>({...issue,
    projects:[{...issue.projects[0],status:index===3?'準備':'Done',estimatePoints:index===3?remaining:.5,statusGanttPriority:'P0'}]
  }));
  snapshot.planning.milestones[0].dueOn='2030-01-17T00:00:00Z';
  return snapshot;
}

test('予測日は十進数の境界を超えず平日を加える',()=>{
  for(const [remaining,predicted] of [[.3,'2030-01-17'],[.6,'2030-01-21']]){
    const [row]=buildStatusGantt(firstConfig,[decimalInput(remaining)],baseDate).rows;
    assert.deepEqual(row.forecast,{count:3,rate:.15,predicted});
    assert.equal(row.due,'2030-01-17');
  }
});

test('開発と優先度別の12.5%を13%に丸める',()=>{
  const [snapshot]=statusGanttSnapshots();
  for(const [index,task] of snapshot.planning.issues.slice(0,40).entries()){
    const project=task.projects[0];
    project.statusGanttPriority='P0';
    project.estimatePoints=index<10?.1:index===39?1.2:.2;
  }
  const [row]=buildStatusGantt(firstConfig,[snapshot],today).rows;
  assert.deepEqual([row.points.done,row.total,row.percent,row.priorities[0].percent],[1,8,13,13]);
});

test('Estimate不足時は開発完了率と優先度別の率を未確定にする',()=>{
  const snapshot=decimalInput(null);
  for(const issue of snapshot.planning.issues.slice(0,3))issue.projects[0].estimatePoints=1;
  const [row]=buildStatusGantt(firstConfig,[snapshot],baseDate).rows;
  assert.deepEqual([row.missing,row.percent,row.priorities[0].missing,row.priorities[0].percent],[1,null,1,null]);
  assert.equal(row.forecast.predicted,null);
});

test('完了日は更新日と区別し、直近の完了が3件未満なら予測しない',()=>{
  const snapshot=decimalInput(.3);
  snapshot.items[0].closedAt='2030-01-01T14:59:59Z';
  snapshot.items[0].updatedAt='2030-01-15T03:00:00Z';
  snapshot.items[1].closedAt='2030-01-01T15:00:00Z';
  const [row]=buildStatusGantt(firstConfig,[snapshot],baseDate).rows;
  assert.deepEqual(row.forecast,{count:2,rate:.1,predicted:null});
});

test('確認待ちの設定を優先し、完了と止まっているは先に判定する',()=>{
  const snapshot=decimalInput(.3);
  const [completed,named,ready,blocked]=snapshot.planning.issues;
  const review='レビュー中';
  completed.projects[0].status=review;
  for(const record of snapshot.items.slice(1)){record.state='open';record.closedAt=null;}
  named.projects[0].status=review;
  ready.projects[0].status='進行中';
  blocked.projects[0].status=review;
  for(const issue of [ready,blocked])issue.pullRequests=[{number:1,url:developmentRepo+'/pull/1',draft:false}];
  blocked.blockedBy=[{number:999,url:developmentRepo+'/issues/999',title:'承認',state:'open',spec:false}];
  const count=config=>buildStatusGantt(config,[snapshot],baseDate).rows[0].counts;
  assert.deepEqual(count(firstConfig),{done:1,active:1,review:1,blocked:1,todo:0,unknown:0});
  assert.deepEqual(count({...firstConfig,reviewStatuses:[]}),{done:1,active:0,review:1,blocked:1,todo:1,unknown:0});
  const {reviewStatuses,...implicit}=firstConfig;
  assert.deepEqual(count(implicit),count({...firstConfig,reviewStatuses:[]}));
});

test('指定元Projectの作業量と優先度だけを使用する',()=>{
  const snapshot=decimalInput(.3);
  for(const [index,task] of snapshot.planning.issues.entries()){
    task.projects.unshift({...task.projects[0],url:'https://github.com/users/example/projects/99',id:'other',estimatePoints:500,status:'進行中'});
    if(index===3)task.projects[1].statusGanttPriorityField='変更前の項目名';
  }
  const [row]=buildStatusGantt(firstConfig,[snapshot],baseDate).rows;
  assert.equal(row.total,1.8);
  assert.equal(row.priorityMissing,1);
  assert.equal(row.priorities[0].counts.done,3);
  assert.equal(row.priorities.at(-1).counts.todo,1);
});

test('設定されたテストの期間、0日、期限超過、未割当を読み取る',()=>{
  const result=buildStatusGantt(statusGanttConfig,statusGanttSnapshots(),today);
  const point=result.rows[0].tests[0];
  assert.deepEqual([point.number,point.start,point.end,point.progress,point.point],[11,'2026-12-28','2026-12-28',100,true]);
  assert.deepEqual(result.unassigned.map(task=>[task.number,task.progress,task.overdue]),[[17,60,true],[18,0,true]]);
  const active=result.rows[2].tests[0];
  assert.deepEqual([active.active,active.progress,active.overdue],[true,30,false]);
});

test('旧形式のテストでは指定ProjectのIterationだけを使い、進捗率は未取得を保つ',()=>{
  const snapshots=statusGanttSnapshots();
  const [,testing]=snapshots;
  const schedule=testing.planning.schedule;
  delete testing.planning.schedule;
  const pending=()=>buildStatusGantt(statusGanttConfig,snapshots,today).unassigned[0];
  const values=task=>[task.start,task.end,task.progress,task.overdue];
  assert.deepEqual(values(pending()),['2026-11-10','2026-11-21',null,true]);
  testing.planning.schedule=schedule;
  const issue=schedule.issues.find(record=>record.key.endsWith('/17'));
  issue.projects[0].iteration={value:null,problem:'failed'};
  assert.deepEqual(values(pending()),[null,null,60,false]);
  delete testing.planning.schedule;
  testing.planning.issues.find(record=>record.number===17).projects[0].url='https://github.com/users/example/projects/99';
  assert.deepEqual(values(pending()),[null,null,null,false]);
});

test('設定したStatusは英字の大小だけを無視し、部分一致で集計しない', () => {
  const snapshot = decimalInput(.3);
  const names = ['IN PROGRESS', 'QA待ち', 'Before QA待ち', 'dOne'];
  snapshot.items.forEach(item => { item.state = 'open'; item.closedAt = null; });
  snapshot.planning.issues.forEach((issue, i) => { issue.projects[0].status = names[i]; issue.blockedBy = []; });
  const config = { ...firstConfig, activeStatuses: ['In progress'], reviewStatuses: ['qa待ち'] };
  const [row] = buildStatusGantt(config, [snapshot], baseDate).rows;
  assert.deepEqual(row.counts, { done: 1, active: 1, review: 1, blocked: 0, todo: 1, unknown: 0 });
});
