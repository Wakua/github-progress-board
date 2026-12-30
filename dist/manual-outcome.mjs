import { sumEstimates } from './capacity.mjs';

const ownerOf = task => task.owner?.trim() || null;
export const budgetKey = task => JSON.stringify([task.parentId,ownerOf(task)]);
const round = n => Number(n.toPrecision(12));

export function addOutcome(data, projectId, { goalId, title }, makeId = () => crypto.randomUUID()) {
  const goal = data.goals.find(g => g.id === goalId && g.projectId === projectId);
  if (!goal) throw new Error('このプロジェクトの目標を選んでください。');
  if (typeof title !== 'string' || !title.trim() || title.length > 200) throw new Error('成果名を確認してください。');
  const outcome = { id:makeId(), projectId, goalId, parentId:goalId, title:title.trim(),
    outcome:true, issueNumber:null, issueState:'unknown' };
  data.parentIssues.push(outcome);
  return outcome;
}

// 所属は前提や優先順とは独立。過去の実績・履歴を移し替えない。
export function placeTask(data, task, { parentId = task.parentId, estimateRole = parentId === task.parentId ? task.estimateRole ?? null : null }) {
  const parent = data.goals.find(g => g.id === parentId) ??
    data.parentIssues.find(p => p.id === parentId && (p.outcome || p.id === task.parentId));
  if (!parent || parent.projectId !== task.projectId) throw new Error('このプロジェクトの目標か成果を選んでください。');
  if (estimateRole !== null && (!parent.outcome || !['budget','detail'].includes(estimateRole))) {
    throw new Error('見積枠または明細にするには成果を選んでください。');
  }
  if (task.parentId === parentId && (task.estimateRole ?? null) === estimateRole) return;
  task.parentId = parentId;
  task.goalId = parent.goalId ?? parentId;
  if (estimateRole) task.estimateRole = estimateRole;
  else delete task.estimateRole;
  const role = estimateRole === 'budget' ? '見積枠' : estimateRole === 'detail' ? '枠内の明細' : '独立';
  data.history.unshift({goalId:task.goalId, text:task.title + '：' + parent.title + '（' + role + '）', at:new Date().toISOString()});
}

export function validateOutcomes(data) {
  const outcomes = new Set();
  for (const parent of data.parentIssues) {
    if (parent.outcome === undefined) continue;
    if (parent.outcome !== true || parent.parentId !== parent.goalId) throw new Error('成果は目標の直下に登録してください。');
    outcomes.add(parent.id);
  }
  if (data.parentIssues.some(p => outcomes.has(p.parentId))) throw new Error('成果の下には作業だけを登録できます。');
  const budgets = new Map();
  const details = new Map();
  for (const task of data.tasks) {
    if (task.estimateRole === undefined) continue;
    if (!outcomes.has(task.parentId) || !['budget','detail'].includes(task.estimateRole)) throw new Error('成果と見積の扱いを確認してください。');
    if (!ownerOf(task)) throw new Error('見積枠と明細には担当者を設定してください。',
      {cause:{taskIds:[task.id],fields:['owner','estimateRole']}});
    const key = budgetKey(task);
    if (task.estimateRole === 'detail') details.set(key,task.id);
    else {
      if (budgets.has(key)) throw new Error('同じ成果に同じ担当者の見積枠は1件だけ登録できます。',
        {cause:{taskIds:[budgets.get(key),task.id]}});
      budgets.set(key,task.id);
    }
  }
  for (const [key,id] of details) if (!budgets.has(key)) throw new Error(
    '同じ成果・担当者の見積枠が必要です。先に明細を枠から外すか、見積枠を設定してください。',
    {cause:{taskIds:[id],missingBudget:key}});
}

// 見積枠の作業が負担するのは、明細に割り当てていない分だけ。
// 期間で絞る前に全明細を参照する。明細が別の期間でも二重に数えない。
function includedDetails(data,budget) {
  return data.tasks.filter(t => t.parentId === budget.parentId &&
    t.estimateRole === 'detail' && ownerOf(t) === ownerOf(budget));
}

export function missingEstimatesFor(data, tasks) {
  const missing = new Set();
  for (const task of tasks) {
    if (task.estimatePoints == null) missing.add(task.id);
    if (task.estimateRole === 'budget') {
      for (const detail of includedDetails(data,task)) if (detail.estimatePoints == null) missing.add(detail.id);
    }
  }
  return missing.size;
}

export function budgetBreakdown(data, budget) {
  const details = includedDetails(data,budget);
  const detailPoints = sumEstimates(details.map(t => t.estimatePoints)).points;
  const budgetPoints = budget.estimatePoints;
  const difference = budgetPoints === null || detailPoints === null ? null : round(budgetPoints - detailPoints);
  return {budgetId:budget.id, budgetPoints, detailPoints,
    unallocatedPoints:difference === null ? null : Math.max(0,difference),
    excessPoints:difference === null ? null : Math.max(0,-difference)};
}

// 未入力の明細がすべて残量の対象なら、その見積を増やしても枠と明細の合計は減らない。
// 別期間や完了済みの明細に未入力があると、枠の残りを保証できない。
export function budgetLowerBound(data, budget, remainingIds) {
  if (budget.estimatePoints == null) return 0;
  const details = includedDetails(data, budget);
  if (details.some(t => t.estimatePoints == null && !remainingIds.has(t.id))) return 0;
  const known = sumEstimates(details.map(t => t.estimatePoints)).knownPoints;
  return Math.max(0, round(budget.estimatePoints - known));
}

export const countedPoints = (data, task) => task.estimateRole === 'budget'
  ? budgetBreakdown(data, task).unallocatedPoints : task.estimatePoints;

export function outcomeOwners(data, parentId) {
  const groups = new Map();
  for (const task of data.tasks) {
    if (task.parentId !== parentId) continue;
    const owner = ownerOf(task);
    if (!groups.has(owner)) groups.set(owner, []);
    groups.get(owner).push(task);
  }
  return [...groups].map(([owner, tasks]) => {
    const budget = tasks.find(t => t.estimateRole === 'budget');
    return {owner, ...budget && budgetBreakdown(data,budget),
      totalPoints:sumEstimates(tasks.map(t => countedPoints(data,t))).points};
  });
}
