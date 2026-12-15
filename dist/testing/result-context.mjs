import { checkRequirement, describeCombination } from './coverage-model.mjs';

const bodyFields = ['title', 'purpose', 'preconditions', 'steps', 'expected', 'cleanup'];

export function relatedRequirements(snapshot, caseId) {
  return snapshot.requirements.flatMap(requirement => {
    if (!requirement.mappings.some(mapping => mapping.links.some(link => link.caseId === caseId))) return [];
    const design = checkRequirement(requirement, snapshot.cases);
    return design.policies.flatMap(policy => [...(policy.rows ?? []), ...(policy.withheld ?? [])].flatMap(check => {
      const related = check.links.find(link => link.caseId === caseId);
      if (!related) return [];
      const href = '/testing/coverage.html?requirement=' + encodeURIComponent(requirement.id)
        + '&combination=' + encodeURIComponent(check.key) + '#cases';
      return [{
        requirementId: requirement.id,
        requirementTitle: requirement.title,
        combination: describeCombination(requirement, check.values),
        state: check.withheld ? check.state : related.state,
        href,
      }];
    }));
  });
}

export function resultBodyState(result, testCase) {
  const saved = result.caseSnapshot;
  if (!saved) return result.caseHasRecord ? 'unknown' : 'current';
  if (!bodyFields.every(field => typeof saved[field] === 'string')) return 'unknown';
  return bodyFields.every(field => saved[field] === testCase[field]) ? 'current' : 'previous';
}
