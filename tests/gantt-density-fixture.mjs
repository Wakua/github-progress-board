import { qaWorkspace } from './local-github-fixture.mjs';
import { ganttSnapshot, repositoryUrl } from './gantt-fixture.mjs';
import { validateWorkspace } from '../dist/workspace.mjs';

// 新川市の架空案件。試作の表示日程は使わず、製品で計算する。
// 地区ごとに作業名と前提を共用し、担当を替える。
const rows = [
  [0,"駐輪場の登録","開発",1,4,4,[]],
  [0,"空き台数の同期","開発",5,5,3,[0]],
  [0,"利用枠の確保","開発",8,5,2,[0]],
  [0,"予約版の受渡","受渡",12,0,0,[1,2]],
  [0,"予約と在庫の連携","統合テスト",15,4,0,[3]],
  [0,"予約取消と通知","統合テスト",15,3,0,[3]],
  [1,"車体番号の取込","開発",1,5,5,[]],
  [1,"電子錠の接続","開発",10,4,0,[6]],
  [1,"利用証の照合","開発",8,5,2,[6]],
  [1,"貸出版の受渡","受渡",15,0,0,[7,8]],
  [1,"利用証と解錠","統合テスト",16,4,0,[9]],
  [1,"施錠と返却記録","統合テスト",16,2,0,[9]],
  [2,"料金区分の確定","資料",2,4,4,[]],
  [2,"利用時間の集計","開発",11,3,0,[12]],
  [2,"明細の送信","開発",12,2,0,[12]],
  [2,"精算版の受渡","受渡",16,0,0,[13,14]],
  [2,"利用料と決済","統合テスト",17,2,0,[15]],
  [2,"明細とメール","統合テスト",17,2,0,[15]],
  [3,"案内地図の作成","資料",8,5,2,[]],
  [3,"駅前看板の校正","資料",10,3,0,[]],
  [3,"利用案内の配布","資料",18,2,0,[18,19]],
  [3,"予約から精算まで","システムテスト",22,2,0,[4,5,10,11,16,17]],
];
const owners = [
  ["荒井","黒田","安藤","安藤","中野","三木","長谷","安藤","荒井","荒井","原田","三木","川口","黒田","荒井","黒田","中野","本田","川口","川口","長谷","原田"],
  ["小沢","野村","宮田","宮田","田島","金子","伊藤","伊藤","小沢","小沢","石田","金子","綿貫","野村","小沢","野村","田島","松岡","綿貫","綿貫","伊藤","石田"],
  ["青木","原","泉","泉","石山","尾崎","黒木","黒木","青木","青木","望月","尾崎","岸","原","青木","原","石山","酒井","岸","岸","黒木","望月"],
];

function projectData(large) {
  const districts = large ? ['中央地区', '東地区', '西地区'] : [''];
  const groups = districts.flatMap(d => ["車体予約","貸出と返却","利用料","公開準備"].map(name => d ? d+' ｜ '+name : name));
  const tasks = districts.flatMap((_, i) => rows.map(([group, n, k, s, pt, done, deps], j) => ({
    g: group + 4*i, n, k, o: owners[i][j], s, pt, done, pre: deps.map(d => d + rows.length*i),
  })));
  const g = large ? groups.push('全地区の公開') - 1 : 3;
  if (large) {
    districts.forEach((district, i) => tasks.push({g, n:district+'の承認', k:'受渡', o:'荒井', s:24, pre:[20+22*i,21+22*i]}));
    tasks.push({g, n:'保険契約の承認', k:'受渡', o:'荒井', s:18, pre:[19,41,63]});
  }
  tasks.push({g, n:'公開判定', k:'受渡', o:'荒井', s:24, pre:large ? [66,67,68,69] : [20,21]});
  tasks.push({g, n:'貸出サービス公開', k:'公開', o:'黒田', s:25, pre:[tasks.length-1]});
  return {groups, tasks:tasks.map((t,id) => ({...t,id})), project:large ? '新川市　全地区の貸出' : '新川市　自転車貸出'};
}

export function densityWorkspace(large) {
  return ganttWorkspace(projectData(large));
}

export function pathsWorkspace() {
  const rows = [
    ['会員情報の連携', '開発', '荒井', 2, []],
    ['電子錠の接続', '開発', '黒田', 2, []],
    ['利用証を用意', '開発', '三木', 1, []],
    ['利用証と解錠', '統合テスト', '荒井', 3, [0,1]],
    ['予約と精算', 'システムテスト', '荒井', 3, [2]],
    ['連携版の受渡', '受渡', '黒田', 0, [3]],
    ['予約取消の確認', '検証', '三木', 3, [2]],
  ];
  return ganttWorkspace({
    project: '新川市　貸出サービスの連携',
    groups: ['利用開始', '動作確認'],
    tasks: rows.map(([n,k,o,pt,pre],id) => ({n,k,o,pt,pre,id,s:10,done:0,g:id<3?0:1})),
  });
}

function ganttWorkspace({tasks,groups,project}) {
  const w=qaWorkspace();w.projects=w.projects.slice(0,1);
  const proj=w.projects[0];proj.repositoryUrl=repositoryUrl;
  const s=ganttSnapshot('phases',null,'2026-11-02T00:00:00Z');
  proj.githubSnapshot={...s,projectId:proj.id};
  const plan=s.planning; const m=plan.milestones[0];m.title=project;m.dueOn='2027-03-25T00:00:00Z';plan.milestones=[m];
  const src=plan.issues.find(x=>x.number===501), sched=plan.schedule.issues.find(x=>x.key.endsWith('/501')),item=s.items.find(x=>x.number===501);
  plan.issues=[];plan.schedule.issues=[];s.items.length=0;
  const ref=number=>({number,url:repositoryUrl+'/issues/'+number});
  const rel=nums=>({keys:nums.map(n=>ref(n).url),totalCount:nums.length,complete:true,problem:null});
  const date=d=>'2027-03-'+String(d).padStart(2,'0');
  for(const [i,t] of [...tasks,...groups.map((n,g)=>({g,n}))].entries()){
   const leaf=i<tasks.length,num=leaf?501+i:100+t.g, title=t.n;
   const pre=t.pre||[], children=leaf?[]:tasks.filter(x=>x.g===t.g).map(x=>501+x.id);
   const a=structuredClone(src),b=structuredClone(sched);
   const owner=t.o??null,estimatePoints=t.pt||1,iteration={startDate:date(t.s||1),endDate:date(31)};
   const p=b.projects[0];p.owner.value=owner;p.status.value='In Progress';p.estimatePoints.value=estimatePoints;p.iteration.value=iteration;p.workProgressPercent.value=t.pt?100*t.done/t.pt:100;
   p.phase.value=({開発:'実装',統合テスト:'統合テスト',システムテスト:'システムテスト',検証:'検証',資料:'資料'})[t.k]||'公開準備';
   Object.assign(b,{key:ref(num).url,title,parent:{value:leaf?ref(100+t.g).url:null,problem:null},children:rel(children),blockedBy:rel(pre.map(n=>n+501))});
   Object.assign(a,{number:num,parent:leaf?ref(100+t.g):null,childCount:children.length,milestoneNumber:leaf?m.number:null,blockedBy:pre.map(n=>({...ref(n+501),title:tasks[n].n,state:'open',spec:false}))});
   Object.assign(a.projects[0],{owner,status:p.status.value,estimatePoints,iteration:{id:'day-'+t.s,title:'期間',startDate:iteration.startDate,duration:32-(t.s||1)}});
   s.items.push({...item,...ref(num),title});plan.issues.push(a);plan.schedule.issues.push(b);
  }
  validateWorkspace(w);return w;
}
