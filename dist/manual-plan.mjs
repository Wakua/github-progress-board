import { activityNames, participants, validateAvailability, availability, assignmentWarnings, recordActivity, recordIntake, setCoOwners } from './manual-availability.mjs';
import { addOutcome, budgetKey, outcomeOwners, placeTask, validateOutcomes } from './manual-outcome.mjs';
import { addGoal, addTask, findProject, saveMilestone, setTaskCriteria, updateProject, validateDependencies } from './workspace.mjs';
import { criteriaProgress, findGoal, findTask, goalProgress, issueProgress, iterationTiming, setCriterion, setEstimate,
  setIteration, setOwner, taskTiming, transition } from './engine.mjs';
import { savePeriod } from './manual-period.mjs';

const schema = {
  'outcome.add': ['goalId','title'],
  'intake.set': ['owner','state'],
  'activity.set': ['owner','state','taskId'],
  'goal.add': ['title'], 'goal.update': ['id','title'],
  'milestone.add': ['title','goalId','date'], 'milestone.update': ['id','title','goalId','date'],
  'period.add': ['title','startDate','endDate'], 'period.update': ['id','title','startDate','endDate'],
  'task.add': ['title','goalId','status','criteria','deps','owner','coOwners','estimatePoints','iterationId','parentId','estimateRole'],
  'task.update': ['id','title','criteria','deps','owner','coOwners','estimatePoints','iterationId','parentId','estimateRole'],
  'progress.set': ['id','status','criterion','checked','evidence']
};

function check(condition, field, reason='値の形式を確認してください。') {
  if (!condition) throw new Error(field+'：'+reason);
}

function at(field, action) {
  try { return action(); }
  catch (error) { throw new Error(field+'：'+error.message); }
}

function title(value) {
  check(typeof value === 'string' && value.trim() && value.length <= 200, 'title');
  return value.trim();
}

function edit(data, projectId, op, changes, position) {
  check(typeof op?.op === 'string' && Object.hasOwn(schema,op.op), 'op', '未対応の操作です。');
  const fields = schema[op.op];
  for (const key of Object.keys(op)) {
    check(key==='op'||fields.includes(key), JSON.stringify(key), '未対応の項目です。');
  }
  if (fields.includes('id')) check(typeof op.id === 'string' && op.id.length, 'id');
  if (op.op.endsWith('.update')) check(fields.some(field => field !== 'id' && Object.hasOwn(op, field)),
    'op', '変更する項目を指定してください。');
  if (op.op==='intake.set' || op.op==='activity.set') {
    check(typeof op.owner==='string' && data.tasks.some(task=>participants(task).includes(op.owner)),
      'owner', 'この計画の担当者を選んでください。');
    if (op.op==='intake.set') return at('state',()=>recordIntake(data,op));
    check(typeof op.state==='string' && Object.hasOwn(activityNames,op.state),'state');
    return at(op.taskId!=null || ['working','waiting'].includes(op.state) ? 'taskId' : 'state',()=>recordActivity(data,op));
  }
  if (op.op.startsWith('milestone.')) {
    if (op.op==='milestone.add' || 'goalId' in op) at('goalId',()=>findGoal(data,op.goalId));
    if (op.op==='milestone.add' || 'date' in op) {
      check(iterationTiming({startDate:op.date,durationDays:1}).endDate && !op.date.startsWith('0000'),
        'date','中間マイルストーンの日付を確認してください。');
    }
    if (op.op==='milestone.add') check('title' in op,'title');
    if ('id' in op) check(data.milestones?.some(m=>m.id===op.id),'id','中間マイルストーンが見つかりません。');
    return at('title',()=>saveMilestone(data,projectId,op));
  }
  if (op.op==='outcome.add') {
    at('goalId',()=>findGoal(data,op.goalId));
    return at('title',()=>addOutcome(data,projectId,op)).id;
  }
  if (op.op==='goal.add') return addGoal(data,projectId,{title:title(op.title)}).id;
  if (op.op==='goal.update') {
    at('id',()=>findGoal(data,op.id)).title=title(op.title);
    return op.id;
  }
  if (op.op.startsWith('period.')) {
    const previous=op.id && data.iterations.find(i=>i.id===op.id);
    if ('id' in op) check(previous,'id','このプロジェクトの期間を選んでください。');
    const period={title:previous?.title,startDate:previous?.startDate,endDate:iterationTiming(previous).endDate,...op};
    check(typeof period.title==='string' && period.title.trim() && period.title.length<=100,
      'title','期間名を100文字以内で入力してください。');
    check(iterationTiming({startDate:period.startDate,durationDays:1}).endDate,'startDate','開始日を確認してください。');
    const dateField='startDate' in op && !('endDate' in op) && period.endDate ? 'startDate' : 'endDate';
    return at(dateField,()=>savePeriod(data,projectId,period));
  }
  let task;
  if (op.op==='task.add') {
    at('goalId',()=>findGoal(data,op.goalId));
    const name=title(op.title);
    task=at('status',()=>addTask(data,projectId,{title:name,goalId:op.goalId,status:op.status}));
  } else task=at('id',()=>findTask(data,op.id));
  if (task.decisionId) {
    const field=op.op==='progress.set'?'op':['criteria','title','deps'].find(key=>key in op);
    check(!field, field,'判断作業の内容と進捗は画面で確認してください。');
  }
  if (op.op==='progress.set') {
    check('status' in op || 'criterion' in op || 'evidence' in op || 'checked' in op, 'op','変更する項目を指定してください。');
    if ('criterion' in op || 'checked' in op) {
      check(Number.isSafeInteger(op.criterion) && op.criterion>=0,'criterion');
      check(typeof op.checked==='boolean','checked');
      at('criterion',()=>setCriterion(data,task.id,op.criterion,op.checked));
    }
    if ('evidence' in op) {
      check(task.status!=='done','evidence','完了済みです。未着手に戻してから記録を変更してください。');
      check(typeof op.evidence==='string' && op.evidence.trim().length<=10000,'evidence');
      task.evidence=op.evidence.trim();
    }
    if ('status' in op) {
      check(task.status!=='done' || op.status==='todo','status','完了済みです。まず未着手に戻してください。');
      if (['review','done'].includes(op.status) && (!task.criteria.length || !task.criteria.every(c=>c.checked))) {
        throw new Error('status：すべての完了条件を確認してください。');
      }
      if (task.status==='unknown') check(op.status==='todo','status');
      at('status',()=>transition(data,task.id,op.status));
    }
  } else {
    const before={...task};
    if ('title' in op && op.op==='task.update') task.title=title(op.title);
    if ('criteria' in op) {
      check(Array.isArray(op.criteria) && op.criteria.every(v=>typeof v==='string' && v.trim()),'criteria');
      at('criteria',()=>setTaskCriteria(data,task.id,op.criteria));
    }
    if ('parentId' in op || 'estimateRole' in op) {
      at('parentId / estimateRole',()=>placeTask(data,task,op));
      check(op.op!=='task.add' || task.goalId===op.goalId,'parentId','成果と目標が一致しません。');
    }
    if ('owner' in op) at('owner',()=>setOwner(data,task.id,op.owner));
    if ('coOwners' in op) at('coOwners',()=>setCoOwners(task,op.coOwners));
    if ('estimatePoints' in op) at('estimatePoints',()=>setEstimate(data,task.id,op.estimatePoints));
    if ('iterationId' in op) at('iterationId',()=>setIteration(data,task.id,op.iterationId));
    if ('deps' in op) at('deps',()=>setDependencies(data,task,op.deps));
    // 共同担当の入力は setCoOwners で即時検証する。後から主担当だけが変わる場合も追えるようにする。
    const changed=['estimateRole','parentId','owner'].filter(key=>key in op && before[key]!==task[key]);
    if (changed.length) changes.push({position,id:task.id,changed,
      previousBudget:before.estimateRole==='budget' ? budgetKey(before) : null});
  }
  return task.id;
}

function setDependencies(data,task,deps) {
  if (!Array.isArray(deps)) throw new Error('前提作業のIDを配列で指定してください。');
  if (data.decisions.some(d=>!d.resolved && task.deps.includes(d.taskId) && !deps.includes(d.taskId))) {
    throw new Error('未解決の判断作業を前提から外せません。');
  }
  task.deps=[...deps];
  validateDependencies(data.tasks);
  data.history.unshift({goalId:task.goalId,text:task.title+'：前提作業を更新',at:new Date().toISOString()});
}

// Called within the store transaction, so an invalid operation discards the whole batch.
export function applyManualPlan(workspace, projectId, operations) {
  check(Array.isArray(operations) && operations.length>0,'operations','操作を1件以上の配列で指定してください。');
  check(operations.length<=100,'operations','101件目以降は登録できません。1回の上限は100操作です。');
  const ids=[], changes=[];
  // 同じ一括更新でも、記録後に割当を変えた時点で稼働を失効させる。
  for (const [index,op] of operations.entries()) {
    const position=(index+1)+'件目';
    at(position,()=>updateProject(workspace,projectId,data=>ids.push(edit(data,projectId,op,changes,position))));
  }
  // 見積枠などの整合性は一括更新後に調べ、関係する操作番号と項目を伝える。
  const data=findProject(workspace,projectId).data;
  try {
    validateAvailability(data);
    validateOutcomes(data);
  } catch (error) {
    const {taskIds=[],fields,missingBudget}=error.cause ?? {};
    // 明細を変更せずに見積枠だけを移動した場合は、元の枠を外した操作を示す。
    for (const {position,id,changed,previousBudget} of changes.reverse()) {
      if (!taskIds.includes(id) && previousBudget!==missingBudget) continue;
      const field=changed.find(key=>!fields || fields.includes(key));
      if (field) throw new Error(position+'：'+field+'：'+error.message);
    }
    throw error;
  }
  return ids;
}

export async function manualRevision(data) {
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(data)));
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}

export async function listManualPlan(workspace,projectId) {
  const {name,data}=findProject(workspace,projectId);
  return {projectId,name,revision:await manualRevision(data),
    availability:availability(data), assignmentWarnings:assignmentWarnings(data),
    goals:data.goals.map(({id,title})=>({id,title,progress:goalProgress(data,id)})),
    outcomes:data.parentIssues.filter(p=>p.outcome).map(({id,title,goalId})=>({
      id,title,goalId,owners:outcomeOwners(data,id),progress:issueProgress(data,id)
    })),
    milestones:(data.milestones ?? []).map(({id,title,goalId,date})=>({id,title,goalId,date})),
    periods:data.iterations.map(({id,title,startDate,durationDays})=>({
      id,title,startDate,endDate:iterationTiming({startDate,durationDays}).endDate
    })),
    tasks:data.tasks.map(t=>({
      id:t.id,title:t.title,goalId:t.goalId,parentId:t.parentId,owner:t.owner,coOwners:t.coOwners ?? [],estimatePoints:t.estimatePoints,
      iterationId:t.iterationId,deadline:taskTiming(data,t).endDate,status:t.status,criteria:t.criteria,
      deps:t.deps,estimateRole:t.estimateRole ?? null,
      decisionId:t.decisionId ?? null,
      progress:criteriaProgress(t),evidence:t.evidence
    }))};
}
