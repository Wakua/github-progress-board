import { skipHtml } from '../dist/release-lifecycle.mjs';

// AGENTS.md specifies a standalone Refs or Closes line in the PR body.
function* issueReferences(body) {
  if (typeof body !== 'string') return;
  const html = [];
  let fence = '', referenceParagraph = true;
  for (const line of body.split(/\r\n?|\n/)) {
    if (fence) {
      const closing = /^ {0,3}(`+|~+)[ \t]*$/.exec(line)?.[1];
      if (closing?.startsWith(fence)) fence = '';
      continue;
    }
    if (skipHtml(line, html)) { referenceParagraph = false; continue; }
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (opening) { fence = opening; referenceParagraph = false; continue; }
    if (!line.trim()) { referenceParagraph = true; continue; }
    if (!referenceParagraph) continue;
    const reference = /^(?:Refs|Closes)[ \t]+#([1-9]\d*)[ \t]*$/i.exec(line);
    if (reference) yield reference[1];
    else referenceParagraph = false;
  }
}

export function mainMergedIssueKeys(repositoryUrl, pullRequests) {
  const merged = new Set(), open = new Set();
  const prefix = repositoryUrl.toLowerCase() + '/issues/';
  for (const pr of pullRequests) {
    if (pr.base.ref !== 'main') continue;
    const keys = pr.state === 'open' ? open : pr.merged_at ? merged : null;
    if (keys) for (const number of issueReferences(pr.body)) keys.add(prefix + number);
  }
  for (const key of open) merged.delete(key);
  return merged;
}
