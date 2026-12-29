import { availability, assignmentWarnings, recordActivity, recordIntake, setCoOwners } from './manual-availability.mjs';
import { addOutcome, outcomeOwners, placeTask } from './manual-outcome.mjs';
import { addGoal, addTask, findProject, saveMilestone, setTaskCriteria, updateProject } from './workspace.mjs';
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
  'task.add': ['title','goalId','status','criteria','owner','coOwners','estimatePoints','iterationId','parentId','estimateRole'],
  'task.update': ['id','title','criteria','owner','coOwners','estimatePoints','iterationId','parentId','estimateRole'],
  'progress.set': ['id','status','criterion','checked','evidence']
};

function check(condition) {
  if (!condition) throw new Error('操作名、項目、値の形式を確認してください。');
}
function title(value) {
  check(typeof value === 'string' && value.trim() && value.length <= 200);
  return value.trim();
}

function edit(data, projectId, op) {
  const fields = Object.hasOwn(schema,op?.op) && schema[op.op];
  check(fields && typeof op.op === 'string' && Object.keys(op).every(k=>k==='op'||fields.includes(k)));
  if (fields.includes('id')) check(typeof op.id === 'string' && op.id.length);
  if (op.op.endsWith('.update')) check(fields.some(field => field !== 'id' && Object.hasOwn(op, field)));
  if (op.op==='intake.set') return recordIntake(data,op);
  if (op.op==='activity.set') return recordActivity(data,op);
  if (op.op.startsWith('milestone.')) return saveMilestone(data,projectId,op);
  if (op.op==='outcome.add') return addOutcome(data,projectId,op).id;
  if (op.op==='goal.add') return addGoal(data,projectId,{title:title(op.title)}).id;
  if (op.op==='goal.update') {
    findGoal(data,op.id).title=title(op.title);
    return op.id;
  }
  if (op.op.startsWith('period.')) {
    const previous=op.id && data.iterations.find(i=>i.id===op.id);
    return savePeriod(data,projectId,{
      title:previous?.title,startDate:previous?.startDate,endDate:iterationTiming(previous).endDate,...op
    });
  }
  const task=op.op==='task.add'
    ? addTask(data,projectId,{title:title(op.title),goalId:op.goalId,status:op.status})
    : findTask(data,op.id);
  if (task.decisionId && (op.op === 'progress.set' || 'criteria' in op || 'title' in op)) {
    throw new Error('判断作業の内容と進捗は画面で確認してください。');
  }
  if (op.op==='progress.set') {
    check('status' in op || 'criterion' in op || 'evidence' in op);
    if ('criterion' in op || 'checked' in op) {
      check(Number.isSafeInteger(op.criterion) && op.criterion>=0 && typeof op.checked==='boolean');
      setCriterion(data,task.id,op.criterion,op.checked);
    }
    if ('evidence' in op) {
      check(typeof op.evidence==='string' && task.status!=='done');
      task.evidence=op.evidence.trim();
    }
    if ('status' in op) {
      if (['review','done'].includes(op.status) && (!task.criteria.length || !task.criteria.every(c=>c.checked))) {
        throw new Error('すべての完了条件を確認してください。');
      }
      if (task.status==='unknown' || task.status==='done') check(op.status==='todo');
      transition(data,task.id,op.status);
    }
  } else {
    if ('title' in op) task.title=title(op.title);
    if ('criteria' in op) {
      check(Array.isArray(op.criteria) && op.criteria.every(v=>typeof v==='string' && v.trim()));
      setTaskCriteria(data,task.id,op.criteria);
    }
    if ('parentId' in op || 'estimateRole' in op) {
      placeTask(data,task,op);
      if (op.op === 'task.add' && task.goalId !== op.goalId) throw new Error('成果と目標が一致しません。');
    }
    if ('owner' in op) setOwner(data,task.id,op.owner);
    if ('coOwners' in op) setCoOwners(task,op.coOwners);
    if ('estimatePoints' in op) setEstimate(data,task.id,op.estimatePoints);
    if ('iterationId' in op) setIteration(data,task.id,op.iterationId);
  }
  return task.id;
}

// Called within the store transaction, so an invalid operation discards the whole batch.
export function applyManualPlan(workspace, projectId, operations) {
  check(Array.isArray(operations) && operations.length>0 && operations.length<=100);
  const ids=[];
  // 同じ一括更新でも、記録後に割当を変えた時点で稼働を失効させる。
  for (const op of operations) {
    updateProject(workspace,projectId,data=>ids.push(edit(data,projectId,op)));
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
