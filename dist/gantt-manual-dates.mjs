export function deadlineLabel(item) {
  return item.manualStatus && item.overdue ? '期限切れ' : '';
}

export function deadlineBadge(item) {
  const label = deadlineLabel(item);
  return label ? '<span class="manual-overdue">'+label+'</span>' : '';
}

// 画面の表示範囲や前提の完了状態にかかわらず、割り当てた日付だけを比べる。
export function manualDateConflict(endDate, startDate) {
  return Boolean(endDate && startDate && startDate < endDate);
}

export function dateConflictNotice(prerequisite, successor, escape) {
  const end = prerequisite?.manualEnd;
  const start = successor?.manualStart;
  if (!manualDateConflict(end, start)) return '';
  return '<div class="warn">日程の矛盾　後続の開始（'+escape(start)+'）が前提の終了（'+escape(end)+'）より早い</div>';
}
