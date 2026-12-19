export function filterGanttGroups(groups, issuesByKey, query, owner) {
  const term = query.trim().toLocaleLowerCase('ja');
  function matches(entries) {
    return entries.flatMap(entry => {
      if (!entry.task) {
        const children = matches(entry.children);
        return children.length ? [{ ...entry, children }] : [];
      }
      const issue = issuesByKey.get(entry.key);
      const taskOwner = issue?.planning.owner.value ?? null;
      const title = (issue?.title ?? entry.key).toLocaleLowerCase('ja');
      return (owner === undefined || taskOwner === owner) && title.includes(term) ? [entry] : [];
    });
  }
  return matches(groups);
}
