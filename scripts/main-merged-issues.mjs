import { skipHtml } from '../dist/release-lifecycle.mjs';

// Keep HTML outside Markdown code spans, including spans that continue on the next line.
function outsideInlineCode(line, delimiterLength) {
  const tokens = /\x60+|<!--/g;
  let text = delimiterLength ? '\x60' : '', from = 0, token;
  while ((token = tokens.exec(line)) !== null) {
    const marker = token[0];
    if (marker === '<!--') {
      if (!delimiterLength) {
        // Backticks inside a real HTML comment do not start a code span.
        const end = line.indexOf('-->', tokens.lastIndex);
        tokens.lastIndex = end === -1 ? line.length : end + 3;
      }
    } else if (marker.length === delimiterLength) {
      delimiterLength = 0;
      from = tokens.lastIndex;
    } else if (!delimiterLength && (line.slice(0, token.index).match(/\\+$/)?.[0].length ?? 0) % 2 === 0) {
      text += line.slice(from, token.index) + '\x60';
      delimiterLength = marker.length;
    }
  }
  if (!delimiterLength) text += line.slice(from);
  return { text, delimiterLength };
}

// Read explicit issue-closing references, which the PR template reserves for the completed work.
function* closingIssueReferences(body) {
  if (typeof body !== 'string') return;
  const html = [];
  let fence = '', inlineCode = 0, referenceParagraph = true;
  for (const line of body.split(/\r\n?|\n/)) {
    if (fence) {
      const closing = /^ {0,3}(`+|~+)[ \t]*$/.exec(line)?.[1];
      if (closing?.startsWith(fence)) fence = '';
      continue;
    }
    if (html.length) { skipHtml(line, html); continue; }
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (opening) { fence = opening; inlineCode = 0; referenceParagraph = false; continue; }
    if (!line.trim()) { inlineCode = 0; referenceParagraph = true; continue; }
    const visible = outsideInlineCode(line, inlineCode);
    inlineCode = visible.delimiterLength;
    if (skipHtml(visible.text, html)) {
      referenceParagraph = /^ {0,3}<!--/.test(visible.text) && html.every(marker => marker === '!--');
      continue;
    }
    if (!referenceParagraph) continue;
    const reference = /^(Refs|Closes)[ \t]+#([1-9]\d*)[ \t]*$/i.exec(visible.text);
    if (!reference) { referenceParagraph = false; continue; }
    if (reference[1].toLowerCase() === 'closes') yield reference[2];
  }
}

export function mainMergedIssueKeys(repositoryUrl, pullRequests) {
  const merged = new Set(), unmerged = new Set();
  const prefix = repositoryUrl.toLowerCase() + '/issues/';
  for (const pr of pullRequests) {
    if (pr.base.ref !== 'main') continue;
    const keys = pr.merged_at ? merged : unmerged;
    for (const number of closingIssueReferences(pr.body)) keys.add(prefix + number);
  }
  for (const key of unmerged) merged.delete(key);
  return merged;
}
