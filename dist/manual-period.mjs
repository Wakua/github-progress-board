import { iterationTiming, setIteration } from './engine.mjs';

// The persisted interval includes both endpoints. Keep calendar dates independent of local time.
export function savePeriod(data, projectId, { id, title, startDate, endDate }, taskId = '') {
  if (typeof title !== 'string' || !title.trim() || title.length > 100) throw new Error('期間名を100文字以内で入力してください。');
  for (const date of [startDate, endDate]) {
    if (iterationTiming({ startDate: date, durationDays: 1 }).endDate !== date || !date) {
      throw new Error('開始日と終了日を確認してください。');
    }
  }
  if (startDate > endDate) throw new Error('終了日は開始日以降にしてください。');
  const durationDays = (Date.parse(endDate) - Date.parse(startDate)) / 86400000 + 1;
  const fields = { title: title.trim(), startDate, durationDays };
  const period = id ? data.iterations.find(i => i.id === id && i.projectId === projectId)
    : { projectId, id: crypto.randomUUID() };
  if (!period) throw new Error('このプロジェクトの期間を選んでください。');
  if (id) {
    const before = iterationTiming(period).endDate;
    const goals = new Set(data.tasks.filter(t => t.iterationId === id).map(t => t.goalId));
    if (before !== endDate) for (const goalId of goals) {
      data.history.unshift({ goalId, at: new Date().toISOString(),
        text: fields.title + '：作業期限を変更（' + (before || '未確認') + ' → ' + endDate + '）' });
    }
  } else data.iterations.push(period);
  Object.assign(period, fields);
  if (taskId) setIteration(data, taskId, period.id);
  return period.id;
}
