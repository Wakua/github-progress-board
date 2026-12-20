import { repositoryRelease } from './release-lifecycle.mjs';

export function releaseAcceptance(issues, published, repositoryUrl) {
  if (!published) return { requirements:[], unfetched:false };

  const byUrl = new Map(issues.map(issue => [issue.item.url.toLowerCase(), issue]));
  const matches = new Set(issues.filter(({item}) => item.acceptancePending === true &&
    repositoryRelease(item.acceptanceReleaseUrl, repositoryUrl)?.tag === published.tag));
  const requirements = [...matches].filter(issue => {
    let ancestor = byUrl.get(issue.parent?.url.toLowerCase());
    while (ancestor) {
      if (matches.has(ancestor)) return false;
      ancestor = byUrl.get(ancestor.parent?.url.toLowerCase());
    }
    return true;
  }).sort((a, b) => a.number - b.number);
  // Without a target from the snapshot, a possible pending requirement cannot be assigned to a version.
  const unfetched = issues.some(({item}) => item.acceptancePending === undefined ||
    (item.acceptancePending && !Object.hasOwn(item, 'acceptanceReleaseUrl')));
  return { requirements, unfetched };
}
