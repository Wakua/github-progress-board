import { checkRequirement, describeCombination, evidenceNumber } from './coverage-model.mjs';

const bodyFields = ['title', 'purpose', 'preconditions', 'steps', 'expected', 'cleanup'];

export function relatedRequirements(snapshot, caseId) {
  return snapshot.requirements.flatMap(requirement => {
    if (!requirement.mappings.some(mapping => mapping.links.some(link => link.caseId === caseId))) return [];
    const design = checkRequirement(requirement, snapshot.cases);
    const byCombination = new Map();
    for (const { policy, rows = [], withheld = [] } of design.policies) {
      for (const check of [...rows, ...withheld]) {
        const related = check.links.find(link => link.caseId === caseId);
        if (!related) continue;
        const combination = describeCombination(requirement, check.values);
        const href = '/testing/coverage.html?requirement=' + encodeURIComponent(requirement.id)
          + '&combination=' + encodeURIComponent(check.key) + '#cases';
        const link = { requirementId: requirement.id, requirementTitle: requirement.title, combination,
          state: check.withheld ? check.state : related.state, href };
        const step = evidenceNumber(related.testCase, related);
        const label = '方針 ' + policy.name + (step === undefined ? '' : ' · 手順 ' + step);
        if (!byCombination.has(combination)) byCombination.set(combination, []);
        byCombination.get(combination).push({ link, label });
      }
    }
    return [...byCombination.values()].flatMap(group => {
      if (group.length === 1) return [group[0].link];
      const labels = new Set(group.map(item => item.label));
      return group.map(({ link, label }, index) => ({
        ...link, policyLabel: labels.size === group.length ? label : label + '（' + (index + 1) + '番目）',
      }));
    });
  });
}

export function resultBodyState(result, testCase) {
  const saved = result.caseSnapshot;
  if (!saved) return result.caseHasRecord ? 'unknown' : 'current';
  if (!bodyFields.every(field => typeof saved[field] === 'string')) return 'unknown';
  return bodyFields.every(field => saved[field] === testCase[field]) ? 'current' : 'previous';
}
