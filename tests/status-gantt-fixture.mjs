import { validateSnapshot } from '../dist/github-snapshot.mjs';
import { SCHEDULE_FIELDS } from '../dist/github-schedule-data.mjs';
import { ganttSnapshot } from './gantt-fixture.mjs';
import { qaWorkspace } from './local-github-fixture.mjs';
import { attachSnapshot } from '../dist/github-snapshot.mjs';

export const today='2026-12-15';
export const developmentRepo='https://github.com/example/status-development';
export const testingRepo='https://github.com/example/status-testing';
const devProject={id:'development',title:'架空開発',url:'https://github.com/users/example/projects/71'};
const testProject={id:'testing',title:'架空検証',url:'https://github.com/users/example/projects/72'};
const date=(day)=>day+'T00:00:00Z';
const issue=(repo,number)=>repo+'/issues/'+number;
const milestone=number=>developmentRepo+'/milestone/'+number;
const priorityField='優先度区分';
const releases=[
  [1,'予約一覧','2026-11-08','2026-12-25',40,10,6,5,4,[11,12]],
  [2,'変更と取り消し','2026-11-18','2026-12-25',31,1,1,0,0,[13]],
  [3,'案内メール','2026-11-28','2027-01-15',20,14,4,1,2,[14]],
  [4,'予約管理 V1.0','2026-11-01','2027-03-29',60,3,0,5,1,[15,16]]
];
export const statusGanttConfig={
  rows:releases.map(([number,,,,,,,,,tests])=>({milestoneUrl:milestone(number),projectUrl:devProject.url,testIssueUrls:tests.map(id=>issue(testingRepo,id))})),
  testProjectUrl:testProject.url,priorityField,priorities:['P0','P1','P2'],activeStatuses:['進行中'],reviewStatuses:['レビュー中'],
  unassignedTestIssueUrls:[issue(testingRepo,17),issue(testingRepo,18)]
};

const ref=value=>({value,problem:null});
const links=keys=>({keys,complete:true,problem:null,totalCount:keys.length});
const template=ganttSnapshot();
function snapshot(repo, fetchedAt=date(today)) {
  return {schemaVersion:1,source:'github',repositoryUrl:repo,fetchedAt,
    sources:JSON.parse(JSON.stringify(template.sources).replaceAll('example/gantt-sample',repo.slice(19))),
    items:[],planning:{issues:[],milestones:[],sources:JSON.parse(JSON.stringify(template.planning.sources).replaceAll('example/gantt-sample',repo.slice(19)))}};
}
const fields=project=>Object.fromEntries(Object.entries(SCHEDULE_FIELDS).map(([field,name])=>[field,{id:project.id+'-'+field,name}]));

function add(snapshot, {number,title,project,milestoneNumber=null,status='準備',estimatePoints=1,progress=0,closedAt=null,notPlanned=false,priority=null,blockedBy=[],range}) {
  const url=issue(snapshot.repositoryUrl,number), updatedAt=snapshot.fetchedAt, state=closedAt?'closed':'open';
  snapshot.items.push({kind:'issue',number,url,title,state,updatedAt,closedAt:closedAt?date(closedAt):null,estimatePoints:null,deadline:null,
    ...(closedAt?{notPlanned}:{}),acceptancePending:false,acceptanceReleaseUrl:null});
  const iteration=range?{id:'iteration-'+range[0]+'-'+range[1],title:'予定',startDate:range[0],
    duration:(Date.parse(range[1])-Date.parse(range[0]))/86400000+1}:null;
  const selected={...project,owner:'検証者',status,estimatePoints,iteration,priority:null,
    statusGanttPriority:priority,statusGanttPriorityField:priorityField};
  snapshot.planning.issues.push({number,parent:null,childCount:0,milestoneNumber,projects:[selected],blockedBy,pullRequests:[],spec:false});
  if(snapshot.planning.schedule){
    snapshot.planning.schedule.issues.push({key:url,title,updatedAt,state:ref(state),parent:ref(null),children:links([]),
      blockedBy:links(blockedBy.map(blocker=>blocker.url)),projects:[{...project,fieldSources:fields(project),status:ref(status),owner:ref(selected.owner),
        estimatePoints:ref(estimatePoints),iteration:ref(range?{startDate:range[0],endDate:range[1]}:null),workProgressPercent:ref(progress)}],
      projectsComplete:true,projectsProblem:null});
  }
}

export function statusGanttSnapshots({latePoint=false,longAxis=null,staleTesting=false} = {}) {
  const development=snapshot(developmentRepo);
  const testing=snapshot(testingRepo,staleTesting?'2026-12-13T03:00:00Z':date(today));
  for(const [number,title,start,due,total,done,recent,active,review] of releases){
    development.planning.milestones.push({number,url:milestone(number),title,description:null,state:'open',
      createdAt:date(start),dueOn:date(due),updatedAt:date(today),closedAt:null});
    const blocker={number:number*100+total,url:issue(developmentRepo,number*100+total),title:title+' 準備',state:'open',spec:false};
    for(let index=0;index<total;index++){
      const closed=index<done, priority=['P0','P1','P2','低'][index%4];
      const status=number===4 && index===37?null:closed?'Done':index<done+review?'レビュー中':index<done+review+active?'進行中':'準備';
      add(development,{number:number*100+index+1,title:title+' 作業 '+String(index+1),project:devProject,milestoneNumber:number,status,
        estimatePoints:number===4 && index===total-2 ? null : [2,1,1.5,3][index%4],
        closedAt:closed?(index<recent?'2026-12-11':'2026-11-25'):null,priority,
        blockedBy:index===done+review+active && index+1<total ? [blocker]:[]});
    }
  }
  if(longAxis==='history')development.planning.milestones[0].createdAt=date('2025-01-01');
  if(longAxis==='forecast')development.planning.issues.find(task=>task.number===140).projects[0].estimatePoints=900;
  testing.planning.schedule={schemaVersion:1,sourceUrl:'https://api.github.com/graphql',issues:[]};
  const tests=[
    [11,'ビルドを受け取る','準備',100,'2026-12-28','2026-12-28'],
    [12,'テスト: 予約一覧','準備',0,'2026-12-28','2027-02-05'],
    [13,'テスト: 変更と取り消し','準備',0,'2026-12-28','2027-02-05'],
    [14,'テスト: 案内メール','進行中',30,'2026-12-07','2027-01-22'],
    [15,'修正と再確認','準備',0,'2027-03-11','2027-03-19'],
    [16,'最終検証','準備',0,'2027-03-20','2027-04-02'],
    [17,'テスト計画を作る','進行中',60,'2026-11-10','2026-11-21'],
    [18,'テストデータを用意する','準備',0,'2026-12-10','2026-12-12'],
    [19,'表示対象に指定していない作業','準備',0,'2026-12-16','2026-12-18']
  ];
  if(latePoint)tests.push([203,'期限を過ぎた受け渡し','準備',100,'2026-11-24','2026-11-30']);
  for(const [number,title,status,progress,first,last] of tests){
    add(testing,{number,title,status,progress,project:testProject,range:[first,last]});
  }
  return [development,testing].map(value=>validateSnapshot(value));
}

export function statusGanttWorkspace(snapshots=statusGanttSnapshots()) {
  const workspace=qaWorkspace();
  for(const [index,data] of snapshots.entries()){
    workspace.projects[index].repositoryUrl=data.repositoryUrl;
    attachSnapshot(workspace.projects[index],data);
  }
  workspace.selectedProjectId=workspace.projects[0].id;
  return workspace;
}
