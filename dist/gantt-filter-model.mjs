export const PHASE_NAMES = Object.freeze(['設計', '実装', '検証', '資料', '公開準備', '未分類']);
export const UNKNOWN_OWNER = Symbol('担当不明');

export function taskPhase(issue) {
  const phase = issue?.planning?.phase;
  return phase?.problem === null && PHASE_NAMES.includes(phase.value) ? phase.value : '未分類';
}

export function taskOwner(issue) {
  const owner = issue?.planning?.owner;
  if (!owner || owner.problem) return UNKNOWN_OWNER;
  return typeof owner.value === 'string' && owner.value.trim() ? owner.value : null;
}

export function taskOwnerLabel(owner) {
  return owner === UNKNOWN_OWNER ? '担当不明' : owner ?? '担当未定';
}

export function filterGanttGroups(groups, issuesByKey, query, owner, phases) {
  const term = query.trim().toLocaleLowerCase('ja');
  function matches(entries) {
    return entries.flatMap(entry => {
      if (!entry.task) {
        const children = matches(entry.children);
        return children.length ? [{ ...entry, children }] : [];
      }
      const issue = issuesByKey.get(entry.key);
      const title = (issue?.title ?? entry.key).toLocaleLowerCase('ja');
      return (owner === undefined || taskOwner(issue) === owner) &&
        (!phases || phases.has(taskPhase(issue))) && title.includes(term) ? [entry] : [];
    });
  }
  return matches(groups);
}
