import { samples } from '../docs/prototypes/milestone-gantt-samples.mjs';
import { SCHEDULE_FIELDS, PHASE_FIELD } from '../dist/github-schedule-data.mjs';
import { validateSnapshot } from '../dist/github-snapshot.mjs';
import { issuePlanRelations } from '../dist/release-plan-relations.mjs';
export const repositoryUrl = 'https://github.com/example/gantt-sample';
export const unavailablePrerequisiteUrl = 'https://github.com/example/approval-sample/issues/19';
const ref = key => ({number:Number(key.split('/').at(-1)),url:key});
function collapseInput() {
  const input = structuredClone(samples.basic.input);
  const issueKey = n => repositoryUrl + '/issues/' + n;
  const links = numbers => ({ keys: numbers.map(issueKey), totalCount: numbers.length, complete: true, problem: null });
  function add(n, title, parent, children, after = []) {
    const issue = structuredClone(input.issues.find(i => i.key === issueKey(children.length ? 200 : 201)));
    Object.assign(issue, { key: issueKey(n), title, parent: { value: parent ? issueKey(parent) : null, problem: null }, children: links(children), blockedBy: links(after) });
    issue.planning.owner.value = title;
    input.issues.push(issue);
    return issue;
  }
  add(300, '通知', null, [305]);
  add(305, 'メール通知', 300, [301]);
  add(301, '配信処理', 305, []);
  add(401, '稼働確認', null, [], [201]).planning.workProgressPercent.value = null;
  input.milestones[0].tasks = links([201, 202, 210, 301]);
  Object.assign(input.milestones[1], { title: 'リリースB', state: 'open', dueDate: '2026-11-15', tasks: links([401]) });
  return input;
}
function pointInput() {
  const input = collapseInput();
  const issue = number => input.issues.find(item => item.key.endsWith('/' + number));
  issue(201).title = '予約用画像を引き渡す';
  issue(201).planning.workProgressPercent.value = 100;
  issue(202).title = '予約の履歴を作る';
  issue(210).title = '予約管理版を公開する';
  issue(210).planning.workProgressPercent.value = 100;
  issue(301).title = '予約メールを作る';
  return input;
}

function releaseGoalsInput(dependencies) {
  const input = collapseInput();
  const issue = n => input.issues.find(i => i.key.endsWith('/' + n));
  const goal = issue(200), crossRelease = issue(401);
  goal.title = '予約の変更を受け付ける';
  issue(300).title = '予約の結果を通知する';
  issue(201).title = '変更内容を保存する';
  issue(202).title = '変更履歴を表示する';
  issue(301).title = '予約完了メールを送る';
  crossRelease.title = '変更通知を再送する';
  goal.children.keys.push(crossRelease.key);
  goal.children.totalCount++;
  crossRelease.parent.value = goal.key;
  issue(201).planning.workProgressPercent.value = 100;
  issue(202).planning.workProgressPercent.value = 80;
  issue(301).planning.workProgressPercent.value = 0;
  if (dependencies) {
    issue(202).blockedBy = {keys:[issue(201).key], totalCount:1, complete:true, problem:null};
    issue(301).blockedBy = {keys:[issue(201).key,issue(202).key], totalCount:2, complete:true, problem:null};
  }
  return input;
}
function audioPlanInput(closedComposition, crossRelease) {
  const input = structuredClone(samples.basic.input);
  const key = number => repositoryUrl + '/issues/' + number;
  const links = numbers => ({ keys:numbers.map(key), totalCount:numbers.length, complete:true, problem:null });
  const example = input.issues.find(issue => issue.key === key(201));
  const rows = [
    [100,'伴奏編集・保存',null,closedComposition ? [9,10,12] : [10]],
    [10,'伴奏編集・保存を実装する',100,[],closedComposition ? [9] : [],true],
    [110,'伴奏選び',null,[11]], [11,'伴奏演奏を採用する',110],
    [200,'曲の生成・候補採用',null,[21,closedComposition ? 220 : 23]], [21,'採用した演奏で曲を生成する',200,[],[11]],
    [23,'採用音源と版を確定する',closedComposition ? 220 : 200,[],[21]],
    [300,'ゲーム用ループ音源の納品',null,[31,32]], [31,'出力テスト',300,[],crossRelease ? [41] : []],
    [32,'正式納品',300,[],[23]], [350,'操作ガイドの整備',null,[35]], [35,'説明を書く',350,[],crossRelease ? [31] : []],
    [400,'短時間のモバイル作曲',null,[41]], [41,'短時間のモバイル作曲を組み込む',400],
  ];
  if (closedComposition) {
    rows.push([220,'音源の採用',200,[23]], [9,'伴奏編集の要件を決める',100,[],[],true],
      [12,'伴奏編集・保存を確認する',100,[],[10],true]);
  }
  input.issues = rows.map(([number,title,parent,children=[],blockedBy=[],done=false]) => {
    const issue = structuredClone(example);
    Object.assign(issue, { key:key(number), title, parent:{value:parent ? key(parent) : null,problem:null},
      state:{value:done ? 'closed' : 'open',problem:null}, children:links(children), blockedBy:links(blockedBy) });
    issue.planning.owner.value = number === 10 ? '伴奏担当' : number === 23 ? 'サウンド担当' : title;
    issue.planning.estimatePoints.value = 2;
    issue.planning.workProgressPercent.value = 0;
    issue.planning.iteration.value = {startDate:'2026-11-02',endDate:'2026-11-29'};
    return issue;
  });
  input.milestones = [
    ['伴奏', [10,11]], ['作曲', [21,23]], ['音源納品', [31,32,35]], ['モバイル', [41]],
  ].map(([title,tasks], index) => ({key:repositoryUrl+'/milestone/'+(index+1),title,state:'open',dueDate:'2026-11-20',tasks:links(tasks)}));
  if (closedComposition) {
    input.milestones[0].tasks = links([11]);
    input.milestones[1].state = 'closed';
    input.milestones.push({key:repositoryUrl+'/milestone/5',title:'伴奏編集',state:'closed',dueDate:'2026-10-30',tasks:links([9,10,12])});
  }
  return input;
}
function phasePlanInput(includeUnavailable) {
  const input = structuredClone(samples.basic.input);
  const key = number => repositoryUrl + '/issues/' + number;
  const links = numbers => ({ keys: numbers.map(key), totalCount: numbers.length, complete: true, problem: null });
  const read = value => ({ value, problem: null });
  const example = input.issues.find(issue => issue.key === key(201));
  const rows = [
    { number: 500, title: 'P 予約の変更', children: [501, 502, 503] },
    { number: 501, title: 'A 変更画面の設計', parent: 500, phase: '設計', owner: 'Wakua' },
    { number: 502, title: 'B 変更処理の実装', parent: 500, phase: '実装', owner: 'Codex', blockedBy: [501] },
    { number: 503, title: 'C 画面の実装', parent: 500, phase: '実装', owner: 'Claude' },
    { number: 510, title: 'Q 予約変更の提供', children: [504, 505, 506, 507, 508] },
    { number: 504, title: 'D 変更フローの検証', parent: 510, phase: '検証', owner: 'Codex', blockedBy: [500] },
    { number: 505, title: 'E 操作手順の作成', parent: 510, phase: '資料' },
    { number: 506, title: 'F 公開手順の実行', parent: 510, phase: '公開準備', owner: 'Claude', blockedBy: [504] },
    { number: 507, title: 'G 予約のサンプル整理', parent: 510, owner: 'Codex' },
    { number: 508, title: 'H 変更結果の検証', parent: 510, phase: '検証' },
  ];
  if (includeUnavailable) {
    rows.find(row => row.number === 510).children.push(509);
    rows.push({ number:509, title:'I 予約一覧の確認', parent:510 });
  }
  input.issues = rows.map(({ number, title, parent, children = [], blockedBy = [], phase, owner }) => {
    const issue = structuredClone(example);
    Object.assign(issue, { key: key(number), title, parent: read(parent ? key(parent) : null),
      children: links(children), blockedBy: links(blockedBy), state: read('open') });
    Object.assign(issue.planning, { phase: read(phase ?? null), owner: read(owner ?? null),
      estimatePoints: read(2), workProgressPercent: read(0), iteration: read({ startDate:'2026-11-02', endDate:'2026-11-29' }) });
    return issue;
  });
  input.milestones = [{ key: repositoryUrl + '/milestone/1', title:'予約変更の提供', state:'open',
    dueDate:'2026-11-20', tasks:links(rows.filter(row => row.parent).map(row => row.number)) }];
  return input;
}

function searchPlanInput(unavailable) {
  const input = phasePlanInput(false);
  const key = number => repositoryUrl + '/issues/' + number;
  input.issues.find(issue => issue.key === key(504)).blockedBy.keys = [unavailable ? unavailablePrerequisiteUrl : key(502)];
  input.issues.find(issue => issue.key === key(501)).blockedBy = {
    keys: [key(505)], totalCount: 1, complete: true, problem: null,
  };
  return input;
}

const audioRecords = new Map([
  [21,'- 受け渡し｜#11｜採用した演奏'],
  [32,'- 受け渡し｜#23｜採用音源と版'],
  [41,'- 再利用｜#10｜伴奏編集・保存機能'],
]);

export function ganttSnapshot(name = 'basic', progress = null, fetchedAt = '2026-10-31T00:00:00Z') {
  const closedDelivery = name === 'audio-plan-cross-release-closed';
  const crossRelease = name === 'audio-plan-cross-release' || closedDelivery;
  const ruler = name === 'audio-plan-ruler';
  const isAudioPlan = ruler || name === 'audio-plan' || name === 'audio-plan-closed' || crossRelease;
  const sampleName = { diagnostics: 'basic', 'owner-gaps': 'overlap' }[name] ?? name;
  const input = ['search','search-unavailable','search-owner-refresh'].includes(name) ? searchPlanInput(name === 'search-unavailable') : ['phases','phase-review'].includes(name) ? phasePlanInput(name === 'phase-review') : isAudioPlan ? audioPlanInput(name === 'audio-plan-closed', crossRelease) : ['goals','dependencies','inherited'].includes(name) ? releaseGoalsInput(name === 'dependencies') : name === 'collapse' ? collapseInput() : name === 'points' ? pointInput() : structuredClone(samples[sampleName].input);
  if (closedDelivery) input.milestones[2].state = 'closed';
  if (ruler) {
    // Keep the last rows below the fold even in the compact view.
    const release = input.milestones.find(m => m.title === '音源納品');
    release.dueDate = null;
    const source = input.issues.find(issue => issue.key.endsWith('/35'));
    const delivery = input.issues.find(issue => issue.key.endsWith('/300'));
    for (let i=0; i<32; i++) {
      const row = structuredClone(source);
      row.key = repositoryUrl+'/issues/'+(600+i);
      row.title = '再生確認 '+(i+1);
      // Leave space above and below the task that opens the dialog.
      row.parent.value = i < 15 ? delivery.key : null;
      if (row.parent.value) {
        delivery.children.keys.push(row.key);
        delivery.children.totalCount++;
      }
      row.planning.owner.value = '音響担当';
      row.blockedBy.keys = [];
      row.blockedBy.totalCount = 0;
      row.planning.estimatePoints.value = 10;
      input.issues.push(row);
      release.tasks.keys.push(row.key);
      release.tasks.totalCount++;
    }
  }
  const updatedAt = '2026-10-30T00:00:00Z';
  if (progress !== null) for(const i of input.issues) if(i.planning.workProgressPercent.value !== null) i.planning.workProgressPercent.value = progress;
  const toProject = i => {
    const p=i.planning;
    return { id:p.sourceProjectId, title:p.sourceProjectId==='sample-project'?'予約管理 開発':'共通基盤', url:'https://github.com/users/example/projects/'+(p.sourceProjectId==='sample-project'?1:2),
      fieldSources:Object.fromEntries(Object.entries(p.phase ? {...SCHEDULE_FIELDS, phase:PHASE_FIELD} : SCHEDULE_FIELDS).map(([k,name])=>[k,{id:p.sourceProjectId+'-'+k,name}])),
      ...Object.fromEntries(Object.keys(SCHEDULE_FIELDS).map(k=>[k,structuredClone(p[k])])),
      ...(p.phase ? { phase:p.phase } : {}) };
  };
  const rows = input.issues.map(i=>({ key:i.key,title:i.title,updatedAt,state:i.state,parent:i.parent,children:i.children,blockedBy:i.blockedBy,projects:[toProject(i)],projectsComplete:true,projectsProblem:null }));
  const local = input.issues.filter(i=>i.key.startsWith(repositoryUrl+'/issues/'));
  const milestoneNumbers = new Map(input.milestones.flatMap(m => m.tasks.keys.map(key => [key, Number(m.key.split('/').at(-1))])));
  if (name === 'inherited') {
    milestoneNumbers.clear();
    for (const [issue, milestone] of [[200, 1], [300, 1], [401, 2]]) {
      milestoneNumbers.set(repositoryUrl + '/issues/' + issue, milestone);
    }
  }
  const snapshot = {schemaVersion:1,source:'github',repositoryUrl,fetchedAt,
    sources: { issues:{complete:true,urls:['https://api.github.com/repos/example/gantt-sample/issues?state=all&per_page=100&sort=updated&direction=desc&page=1']},pullRequests:{complete:true,urls:['https://api.github.com/repos/example/gantt-sample/pulls?state=all&per_page=100&sort=updated&direction=desc&page=1']}},
    items:local.map(i=>({kind:'issue',...ref(i.key),title:i.title,state:i.state.value,updatedAt,closedAt:i.state.value==='closed'?updatedAt:null,estimatePoints:null,deadline:null})),
    planning: {sources:{hierarchy:{complete:true,url:'https://api.github.com/graphql'},milestones:{complete:true,urls:['https://api.github.com/repos/example/gantt-sample/milestones?state=all&per_page=100&sort=due_on&direction=asc&page=1']}},
      issues:local.map(i=>({number:ref(i.key).number,parent:i.parent.value?ref(i.parent.value):null,childCount:i.children.keys.length,
        milestoneNumber:milestoneNumbers.get(i.key) ?? null,
        projects:[{id:i.planning.sourceProjectId,title:toProject(i).title,url:toProject(i).url,status:i.planning.status.value,owner:i.planning.owner.value,estimatePoints:i.planning.estimatePoints.value,priority:null,
          iteration:{id:'It-'+i.planning.iteration.value.startDate+'-'+i.planning.iteration.value.endDate,title:'It',startDate:i.planning.iteration.value.startDate,duration:Math.round((Date.parse(i.planning.iteration.value.endDate)-Date.parse(i.planning.iteration.value.startDate))/86400000)+1}}],
        blockedBy:i.blockedBy.keys.map(k=>({...ref(k),title:input.issues.find(x=>x.key===k)?.title||k,state:input.issues.find(x=>x.key===k)?.state.value||'open',spec:false})),pullRequests:[],spec:false})),
      milestones:input.milestones.map(m=>({number:Number(m.key.split('/').at(-1)),url:m.key,title:m.title,description:null,state:m.state,dueOn:m.dueDate?m.dueDate+'T00:00:00Z':null,updatedAt,closedAt:m.state==='closed'?updatedAt:null})),
      schedule:{schemaVersion:1,sourceUrl:'https://api.github.com/graphql',issues:rows} }};
  if (name === 'diagnostics') {
    for (const issue of snapshot.planning.schedule.issues.filter(row => row.children.totalCount === 0)) {
      issue.children = { keys: [], totalCount: 0, complete: false, problem: 'failed' };
    }
  }
  if (name === 'owner-gaps') {
    snapshot.planning.issues.find(issue => issue.number === 202).projects[0].owner = null;
    snapshot.planning.schedule.issues.find(issue => issue.key.endsWith('/202')).projects[0].owner.value = null;
    snapshot.planning.issues.find(issue => issue.number === 210).projects = [];
    snapshot.planning.schedule.issues.find(issue => issue.key.endsWith('/210')).projects = [];
  }
  if (name === 'phase-review') {
    snapshot.planning.issues.find(issue => issue.number === 509).projects = [];
    snapshot.planning.schedule.issues.find(issue => issue.key.endsWith('/509')).projects = [];
  }
  if (isAudioPlan) {
    for (const item of snapshot.items.filter(item=>item.state==='closed')) item.notPlanned = false;
    for (const issue of snapshot.planning.issues) {
      issue.planRelations = issuePlanRelations('## 計画上の関係\n\n'+(audioRecords.get(issue.number) ?? ''), issue.number);
    }
  }
  validateSnapshot(snapshot);
  return snapshot;
}
