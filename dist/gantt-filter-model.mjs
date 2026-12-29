export const PHASE_NAMES = Object.freeze(['設計', '実装', '検証', '資料', '公開準備', '未分類']);
export const UNKNOWN_OWNER = Symbol('担当不明');

export function testStage(issue) {
  const phase = issue?.planning?.phase;
  return phase?.problem === null && ['統合テスト', 'システムテスト'].includes(phase.value) ? phase.value : null;
}

export function taskPhase(issue) {
  if (testStage(issue)) return '検証';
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

export function filterGanttGroups(groups, issuesByKey, query, owner, phases, dependencies, include = () => true) {
  const term = query.trim().toLocaleLowerCase('ja');
  const rows = new Set(), matched = new Set();
  function match(entries, parentTitle) {
    for (const entry of entries) {
      if (!entry.task) {
        match(entry.children, issuesByKey.get(entry.key)?.title);
        continue;
      }
      rows.add(entry.key);
      const issue = issuesByKey.get(entry.key);
      const names = [issue?.title ?? entry.key];
      // Search only one step back. The closure below can still span many steps.
      if (term && dependencies?.searchIncoming) {
        names.unshift(parentTitle);
        for (const key of dependencies.searchIncoming.get(entry.key) ?? []) {
          names.push(issuesByKey.get(key)?.title);
        }
      }
      const title = names.filter(Boolean).join(' ').toLocaleLowerCase('ja');
      if (include(entry,issue) && (owner === undefined || taskOwner(issue) === owner || issue?.coOwners?.includes(owner)) &&
          (!phases || phases.has(taskPhase(issue))) && title.includes(term)) {
        matched.add(entry.key);
      }
    }
  }
  match(groups);

  const included = new Set(matched);
  if (dependencies && matched.size) {
    // Set iteration also visits newly found predecessors, and visits cycles only once.
    for (const key of included) {
      for (const predecessor of dependencies.incoming.get(key) ?? []) included.add(predecessor);
      if (!rows.has(key)) {
        for (const child of issuesByKey.get(key)?.children.keys ?? []) included.add(child);
      }
    }
  }
  function restrict(entries) {
    return entries.flatMap(entry => {
      if (!entry.task) {
        const children = restrict(entry.children);
        return children.length ? [{ ...entry, children }] : [];
      }
      if (!included.has(entry.key)) return [];
      return matched.has(entry.key) ? [entry] : [{ ...entry, prerequisite: true }];
    });
  }
  const visible = restrict(groups);
  for (const key of included) {
    if (rows.has(key)) continue;
    const issue = issuesByKey.get(key);
    if (!issue || issue.children.keys.length) continue;
    const task = dependencies.tasks.get(key) ?? { key, completion: issue.completion };
    visible.push({ key, task, prerequisite: true });
  }
  return visible;
}
