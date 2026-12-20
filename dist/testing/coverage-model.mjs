const methods = ['scenario', 'pairwise', 'threeway', 'sampling'];
export const methodNames = {
  scenario: '必須シナリオ', pairwise: '2因子', threeway: '指定3因子', sampling: '抜き取り',
};
export const MAX_ROWS = 10000;

const idPattern = /^[A-Za-z0-9_-]{1,48}$/;
const casePattern = /^TC-[1-9][0-9]{0,14}$/;

const record = value => value && typeof value === 'object' && !Array.isArray(value);
const list = (value, size = 100) => Array.isArray(value) && value.length <= size;
const text = (value, size = 500) => typeof value === 'string' && value.length <= size;
const filled = value => typeof value === 'string' && value.trim().length > 0;
const id = value => typeof value === 'string' && idPattern.test(value);
const unique = (items, key) => new Set(items.map(key)).size === items.length;
const identified = items => unique(items, item => item.id);
const assignments = value => record(value) && Object.entries(value).every(([factor, level]) => id(factor) && id(level));

function validFactor(factor) {
  return record(factor) && id(factor.id) && filled(factor.name) && text(factor.name, 120)
    && list(factor.levels, 30)
    && factor.levels.every(level => record(level) && id(level.id) && filled(level.name)
      && text(level.name, 120) && typeof level.pending === 'boolean') && identified(factor.levels);
}

function validLink(link) {
  return record(link) && typeof link.caseId === 'string' && casePattern.test(link.caseId) && text(link.step, 2000)
    && text(link.expected, 2000)
    && (link.requiresReview === undefined || typeof link.requiresReview === 'boolean')
    && (link.reviewedRevision === undefined || (Number.isSafeInteger(link.reviewedRevision) && link.reviewedRevision > 0));
}

function validMapping(mapping) {
  return record(mapping) && filled(mapping.key) && text(mapping.key, 2000)
    && ['mapped', 'missing', 'unassigned'].includes(mapping.decision)
    && (mapping.decision === 'mapped') === (mapping.links?.length > 0)
    && list(mapping.links, 10) && mapping.links.every(validLink)
    && unique(mapping.links, link => link.caseId)
    && (mapping.context === undefined || text(mapping.context, 2000));
}

function validPolicy(policy, matchesModel) {
  if (!record(policy) || !id(policy.id) || !filled(policy.name) || !text(policy.name, 120)
      || !methods.includes(policy.method) || !text(policy.reason) || !text(policy.risk)
      || !text(policy.observation, 1000) || !list(policy.factors, 18)
      || !unique(policy.factors, key => key)
      || !assignments(policy.values) || !matchesModel(policy.values)
      || !list(policy.samples, 100)
      || !policy.samples.every(sample => assignments(sample) && matchesModel(sample))) return false;
  return true;
}

function validRequirement(requirement) {
  if (!record(requirement) || !id(requirement.id) || !filled(requirement.title) || !text(requirement.title, 180)
      || !text(requirement.source, 1000) || !text(requirement.outcome, 1000)
      || !text(requirement.reviewedBy, 120) || !text(requirement.openQuestions, 1000)
      || !list(requirement.factors, 18) || !requirement.factors.every(validFactor)
      || !identified(requirement.factors) || !list(requirement.constraints, 40)
      || !list(requirement.policies, 30) || !list(requirement.mappings, 1000)) return false;
  const factors = new Map(requirement.factors.map(factor => [factor.id, factor]));
  const matchesModel = values => Object.entries(values).every(([factor, level]) =>
    factors.get(factor)?.levels.some(item => item.id === level));
  return (requirement.questionScope === undefined || (assignments(requirement.questionScope) && matchesModel(requirement.questionScope)))
    && requirement.constraints.every(rule => record(rule) && id(rule.id) && filled(rule.reason)
    && text(rule.reason) && assignments(rule.values) && Object.keys(rule.values).length > 0 && matchesModel(rule.values))
    && identified(requirement.constraints)
    && requirement.policies.every(policy => validPolicy(policy, matchesModel)
      && policy.factors.every(factor => factors.has(factor)))
    && identified(requirement.policies) && requirement.mappings.every(validMapping)
    && unique(requirement.mappings, mapping => mapping.key);
}

export function validRequirements(requirements) {
  return list(requirements, 60) && requirements.every(validRequirement) && identified(requirements);
}

function product(factors) {
  let rows = [{}];
  for (const factor of factors) {
    const current = rows;
    rows = [];
    for (const row of current) {
      for (const level of factor.levels) rows.push({ ...row, [factor.id]: level.id });
    }
  }
  return rows;
}

function keyOf(values) {
  return Object.keys(values).sort().map(factor => factor + '=' + values[factor]).join(',');
}

function matches(values, subset) {
  return Object.entries(subset).every(([factor, level]) => values[factor] === level);
}

function project(rows, selection) {
  const keys = new Map();
  for (const row of rows) {
    const values = Object.fromEntries(selection.map(factor => [factor, row[factor]]));
    keys.set(keyOf(values), values);
  }
  return keys;
}

function tuples(ids, size) {
  if (!size) return [[]];
  return ids.flatMap((id, index) => tuples(ids.slice(index + 1), size - 1).map(rest => [id, ...rest]));
}

function resolvePolicy(policy, valid, all) {
  const allowed = values => valid.some(row => matches(row, values));
  if (!filled(policy.reason) || !filled(policy.observation)) {
    return { message: '検証の理由と、観察する期待結果を記入してください。' };
  }
  if (policy.method === 'scenario') {
    if (!allowed(policy.values)) return { message: 'このシナリオは制約で成立しません。条件か制約を見直してください。' };
    return { required: [policy.values], invalid: [], excluded: [] };
  }
  const ids = policy.factors;
  const minimum = { pairwise: 2, threeway: 3, sampling: 1 }[policy.method];
  if (ids.length < minimum || (policy.method === 'threeway' && ids.length !== 3)) {
    return { message: 'この方法で確認する要因を選んでください。' };
  }
  const selections = policy.method === 'pairwise' ? tuples(ids, 2) : [ids];
  const required = [], invalid = [], excluded = [];
  const sample = new Set(policy.samples.map(keyOf));
  if (policy.method === 'sampling' && (!sample.size || !filled(policy.risk))) {
    return { message: '選ぶ組と、選ばない組に残るリスクを記入してください。' };
  }
  for (const selection of selections) {
    const validKeys = project(valid, selection);
    const allKeys = project(all, selection);
    if (policy.method === 'sampling' && [...sample].some(key => !validKeys.has(key))) {
      return { message: '選び直す組があります。指定した要因の水準だけを選び、制約を確認してください。' };
    }
    for (const [key, values] of allKeys) {
      if (!validKeys.has(key)) invalid.push(values);
      else if (policy.method === 'sampling' && !sample.has(key)) excluded.push(values);
      else required.push(values);
    }
  }
  return { required, invalid, excluded };
}

function numberedBlocks(value) {
  const blocks = new Map();
  let current;
  for (const line of (value ?? '').replaceAll('\r\n', '\n').trim().split('\n')) {
    const match = line.match(/^\s*([0-9０-９]+)[.．)）、][ \t]*(\S.*)$/u);
    if (match) {
      current = Number(match[1].normalize('NFKC'));
      if (!Number.isSafeInteger(current) || current < 1 || blocks.has(current)) return new Map();
      blocks.set(current, line.trimStart());
    } else if (current !== undefined) blocks.set(current, blocks.get(current) + '\n' + line);
    else if (line.trim()) return new Map();
  }
  return new Map([...blocks].map(([number, body]) => [number, body.trimEnd()]));
}

export function numberedEvidence(testCase) {
  const steps = numberedBlocks(testCase?.steps);
  const expected = numberedBlocks(testCase?.expected);
  return [...steps].filter(([number]) => expected.has(number)).map(([number, step]) => ({
    number, step, expected: expected.get(number),
  }));
}

export function evidenceNumber(testCase, link) {
  return numberedEvidence(testCase).find(pair => pair.step === link.step
    && pair.expected === link.expected)?.number;
}

function inspectLink(link, cases) {
  const testCase = cases.get(link.caseId);
  if (!testCase) return { ...link, state: '対応ケースが見つからない' };
  if (testCase.status === 'Deprecated') return { ...link, testCase, state: '対応ケースは廃止済み' };
  if (!filled(link.step)) return { ...link, testCase, state: '手順不足' };
  if (!filled(link.expected)) return { ...link, testCase, state: '期待結果不足' };
  if (link.requiresReview || (link.reviewedRevision != null && link.reviewedRevision !== testCase.revision)) {
    return { ...link, testCase, state: '要再確認' };
  }
  if (![...numberedBlocks(testCase.steps).values()].includes(link.step)) {
    return { ...link, testCase, state: '手順不足' };
  }
  if (!evidenceNumber(testCase, link)) return { ...link, testCase, state: '同じ番号の期待結果を要確認' };
  if (link.reviewedRevision == null) return { ...link, testCase, state: '要再確認' };
  if (testCase.status !== 'Active') return { ...link, testCase, state: 'Draft・実施前の確認が必要' };
  return { ...link, testCase, state: '対応あり' };
}

function mappingValues(key) {
  return Object.fromEntries(key.slice(key.indexOf('|') + 1).split(',').filter(part => part.includes('='))
    .map(part => part.split('=')));
}

export function describeCombination(requirement, values) {
  return Object.entries(values).map(([key, value]) => {
    const factor = requirement.factors.find(item => item.id === key);
    const level = factor?.levels.find(item => item.id === value);
    return (factor?.name ?? key) + '＝' + (level?.name ?? value);
  }).join(' ／ ') || 'シナリオ全体';
}

function changedConstraintConditions(previous, next) {
  const oldConditions = new Map(previous.constraints.map(rule => [keyOf(rule.values), rule.values]));
  const newConditions = new Map(next.constraints.map(rule => [keyOf(rule.values), rule.values]));
  return [...oldConditions, ...newConditions]
    .filter(([key]) => oldConditions.has(key) !== newConditions.has(key))
    .map(([, values]) => values);
}

function constraintMayAffect(values, constraints) {
  // ペアに含まれない要因は、ケースがどの水準を使うか対応だけでは確かめられない。
  return constraints.some(condition => Object.entries(condition).every(([factor, level]) =>
    !Object.hasOwn(values, factor) || values[factor] === level));
}

export function retainMappingEvidence(previous, next) {
  const evaluated = checkRequirement(next, []);
  const keys = new Set(evaluated.policies.flatMap(item =>
    [...(item.rows ?? []), ...(item.withheld ?? [])].map(check => check.key)));
  const oldPolicies = new Map(previous.policies.map(policy => [policy.id, policy]));
  const newPolicies = new Map(next.policies.map(policy => [policy.id, policy]));
  const changedRequirement = previous.source !== next.source || previous.outcome !== next.outcome;
  const changedConstraints = changedConstraintConditions(previous, next);
  return previous.mappings.map(mapping => {
    const policyId = mapping.key.split('|', 1)[0];
    const before = oldPolicies.get(policyId);
    const after = newPolicies.get(policyId);
    const values = mappingValues(mapping.key);
    const conditionBefore = describeCombination(previous, values);
    if (!changedRequirement && !constraintMayAffect(values, changedConstraints)
        && before?.method === after?.method && before?.observation === after?.observation
        && keys.has(mapping.key) && conditionBefore === describeCombination(next, values)) return mapping;
    return { ...mapping, context: mapping.context ?? conditionBefore.slice(0, 2000),
      links: mapping.links.map(link => ({ ...link, requiresReview: true })) };
  });
}

export function checkRequirement(requirement, cases) {
  const design = { pending: [], policies: [], staleMappings: [], total: 0, covered: 0, withheld: 0 };
  if (!filled(requirement.source) || !filled(requirement.outcome)) design.pending.push('要求の根拠と観察できる結果を入力してください。');
  if (!filled(requirement.reviewedBy) || !requirement.factors.length) design.pending.push('要因未検討');
  const unreviewed = design.pending.length > 0;
  const scope = filled(requirement.openQuestions) ? requirement.questionScope ?? {} : {};
  const hasScope = Object.keys(scope).length > 0;
  if (filled(requirement.openQuestions)) {
    design.pending.push(hasScope ? '判断保留 · ' + describeCombination(requirement, scope) : '判断保留の影響範囲が未設定');
  }
  for (const factor of requirement.factors) {
    const pending = factor.levels.filter(level => level.pending).map(level => level.name);
    if (!factor.levels.length) design.pending.push('水準不足 · ' + factor.name);
    else if (pending.length) design.pending.push('水準不足 · ' + factor.name + ' · ' + pending.join('、'));
  }
  if (unreviewed) {
    design.staleMappings = requirement.mappings;
    return design;
  }
  const fixed = requirement.factors.filter(factor => factor.levels.length);
  const size = fixed.reduce((count, factor) => count * factor.levels.length, 1);
  if (size > MAX_ROWS) {
    design.pending.push('組が多く点検できません。要求ごとに検証範囲を分けてください。');
    design.staleMappings = requirement.mappings;
    return design;
  }
  if (!requirement.policies.length) {
    design.pending.push('検証方針未設定');
    design.staleMappings = requirement.mappings;
    return design;
  }
  const all = product(fixed);
  const valid = all.filter(row => !requirement.constraints.some(rule => matches(row, rule.values)));
  if (!valid.length) {
    design.pending.push('制約を満たす組がありません。要因と制約を確認してください。');
    design.staleMappings = requirement.mappings;
    return design;
  }
  const pendingLevels = new Map(fixed.map(factor => [factor.id, new Set(factor.levels
    .filter(level => level.pending).map(level => level.id))]));
  const hasPending = [...pendingLevels.values()].some(levels => levels.size);
  const decided = valid.filter(row => (!hasScope || !matches(row, scope))
    && !Object.entries(row).some(([id, level]) => pendingLevels.get(id).has(level)));
  const possible = new Map();
  const knownKeys = new Set();
  const mappings = new Map(requirement.mappings.map(mapping => [mapping.key, mapping]));
  const byId = new Map(cases.map(testCase => [testCase.id, testCase]));
  for (const policy of requirement.policies) {
    const lacksLevels = policy.factors.some(id => !pendingLevels.has(id));
    const result = lacksLevels ? { message: '方針に指定した要因の水準が不足しています。' } : resolvePolicy(policy, valid, all);
    if (result.message) {
      design.policies.push({ policy, message: result.message });
      continue;
    }
    const rows = [], withheld = [];
    for (const values of result.required) {
      const key = policy.id + '|' + keyOf(values);
      knownKeys.add(key);
      const mapping = mappings.get(key);
      const links = (mapping?.links ?? []).map(link => inspectLink(link, byId));
      const ids = Object.keys(values).sort().join(',');
      const hasUncertainty = hasScope || hasPending;
      if (hasUncertainty && !possible.has(ids)) possible.set(ids, project(decided, Object.keys(values)));
      if (hasUncertainty && !possible.get(ids).has(keyOf(values))) {
        withheld.push({ key, values, links, covered: false, withheld: true, state: '設計保留' });
        continue;
      }
      const covered = links.some(link => link.state === '対応あり');
      const state = covered ? '対応あり' : !links.length ? (mapping?.decision === 'missing' ? 'ケース未作成' : '対応未設定')
        : links.every(link => !link.testCase || link.testCase.status === 'Deprecated') ? 'ケース不足'
          : links.some(link => link.state === '要再確認') ? '要再確認' : 'ケースを要確認';
      rows.push({ key, values, links, covered, state });
    }
    design.total += rows.length;
    design.covered += rows.filter(row => row.covered).length;
    design.withheld += withheld.length;
    design.policies.push({ policy, rows, withheld, invalid: result.invalid, excluded: result.excluded });
  }
  design.staleMappings = requirement.mappings.filter(mapping => !knownKeys.has(mapping.key));
  return design;
}

export function resultsFor(plans, caseId) {
  return plans.flatMap(plan => {
    const results = plan.results.filter(result => result.caseId === caseId);
    const caseHasRecord = results.some(result => result.status !== 'Not Run');
    return results.map(result => ({
      ...result,
      planId: plan.id,
      plan: plan.name,
      version: plan.version,
      condition: plan.conditions.find(condition => condition.id === result.envId),
      caseSnapshot: plan.caseSnapshots?.[caseId],
      caseHasRecord,
    }));
  });
}
