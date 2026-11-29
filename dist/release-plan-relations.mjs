import { skipHtml } from './release-lifecycle.mjs';

export const planRelationLabels = { handoff: '受け渡し', reuse: '再利用' };
const heading = /^(#{1,6})(?:[ \t]+(.*)|$)/;
const row = /^- (受け渡し|再利用)[ \t]*｜[ \t]*#([1-9]\d*)[ \t]*｜[ \t]*(.+)$/;
const validName = name => typeof name === 'string' &&
  /^[^\r\n｜]+$/.test(name) && name === name.trim() && name.length > 0;
const identity = ({ kind, sourceNumber, name }) => JSON.stringify([kind, sourceNumber, name]);
const validRelation = (relation, receiver) => relation && Object.keys(relation).length === 3 &&
  Object.hasOwn(planRelationLabels, relation.kind) && Number.isSafeInteger(relation.sourceNumber) &&
  relation.sourceNumber > 0 && relation.sourceNumber !== receiver && validName(relation.name);

export function validPlanRelations(relations, receiver) {
  return Array.isArray(relations) &&
    relations.every(relation => validRelation(relation, receiver)) &&
    new Set(relations.map(identity)).size === relations.length;
}

// Only the explicit, top-level Issue section is a registration.
export function issuePlanRelations(body, receiver) {
  const relations = new Map(), html = [];
  let inside = false, fence = '';
  for (const line of (body ?? '').split(/\r\n?|\n/)) {
    if (fence) {
      const closing = /^ {0,3}(`+|~+)[ \t]*$/.exec(line)?.[1];
      if (closing?.startsWith(fence)) fence = '';
      continue;
    }
    if (html.length) { skipHtml(line, html); continue; }
    const delimiter = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (delimiter) { fence = delimiter; continue; }
    const section = heading.exec(line);
    if (section) {
      if (section[1].length <= 2) inside = section[1] === '##' && section[2]?.trim() === '計画上の関係';
      continue;
    }
    // A name is plain text. Inline markup must not change the kind of a relation.
    const match = inside ? row.exec(line) : null;
    if (!match) { skipHtml(line, html); continue; }
    const [, label, number, name] = match;
    const relation = { kind: label === '受け渡し' ? 'handoff' : 'reuse', sourceNumber: Number(number), name: name.trim() };
    if (validRelation(relation, receiver)) relations.set(identity(relation), relation);
  }
  return [...relations.values()];
}
