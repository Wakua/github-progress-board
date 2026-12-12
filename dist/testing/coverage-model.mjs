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
    && text(link.expected, 2000);
}

function validMapping(mapping) {
  return record(mapping) && filled(mapping.key) && text(mapping.key, 2000)
    && ['mapped', 'missing', 'unassigned'].includes(mapping.decision)
    && (mapping.decision === 'mapped') === (mapping.links?.length > 0)
    && list(mapping.links, 10) && mapping.links.every(validLink)
    && unique(mapping.links, link => link.caseId);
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
  return requirement.constraints.every(rule => record(rule) && id(rule.id) && filled(rule.reason)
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

function inspectLink(link, cases) {
  const testCase = cases.get(link.caseId);
  if (!testCase) return { ...link, state: '対応ケースが見つからない' };
  if (testCase.status === 'Deprecated') return { ...link, testCase, state: '対応ケースは廃止済み' };
  if (!filled(link.step) || !testCase.steps?.includes(link.step)) {
    return { ...link, testCase, state: '手順不足' };
  }
  if (!filled(link.expected) || !testCase.expected?.includes(link.expected)) {
    return { ...link, testCase, state: '期待結果不足' };
  }
  if (testCase.status === 'Draft') return { ...link, testCase, state: 'Draft・実施前の確認が必要' };
  return { ...link, testCase, state: '対応あり' };
}

export function checkRequirement(requirement, cases) {
  const design = { pending: [], policies: [], staleMappings: [], total: 0, covered: 0 };
  if (!filled(requirement.source) || !filled(requirement.outcome)) design.pending.push('要求の根拠と観察できる結果を入力してください。');
  if (!filled(requirement.reviewedBy) || !requirement.factors.length) design.pending.push('要因未検討');
  if (filled(requirement.openQuestions)) design.pending.push('判断保留の条件あり');
  for (const factor of requirement.factors) {
    const pending = factor.levels.filter(level => level.pending).map(level => level.name);
    if (!factor.levels.length) design.pending.push('水準不足 · ' + factor.name);
    else if (pending.length) design.pending.push('水準不足 · ' + factor.name + ' · ' + pending.join('、'));
  }
  if (design.pending.length) return design;
  const size = requirement.factors.reduce((count, factor) => count * factor.levels.length, 1);
  if (size > MAX_ROWS) {
    design.pending.push('組が多く点検できません。要求ごとに検証範囲を分けてください。');
    return design;
  }
  if (!requirement.policies.length) {
    design.pending.push('検証方針未設定');
    return design;
  }
  const all = product(requirement.factors);
  const valid = all.filter(row => !requirement.constraints.some(rule => matches(row, rule.values)));
  if (!valid.length) {
    design.pending.push('制約を満たす組がありません。要因と制約を確認してください。');
    return design;
  }
  const knownKeys = new Set();
  const mappings = new Map(requirement.mappings.map(mapping => [mapping.key, mapping]));
  const byId = new Map(cases.map(testCase => [testCase.id, testCase]));
  for (const policy of requirement.policies) {
    const result = resolvePolicy(policy, valid, all);
    if (result.message) {
      design.policies.push({ policy, message: result.message });
      continue;
    }
    const rows = result.required.map(values => {
      const key = policy.id + '|' + keyOf(values);
      knownKeys.add(key);
      const mapping = mappings.get(key);
      const links = (mapping?.links ?? []).map(link => inspectLink(link, byId));
      const covered = links.some(link => link.state === '対応あり');
      const state = covered ? '対応あり' : !links.length ? (mapping?.decision === 'missing' ? 'ケース未作成' : '対応未設定')
        : links.every(link => !link.testCase || link.testCase.status === 'Deprecated') ? 'ケース不足' : 'ケースを要確認';
      return { key, values, links, covered, state };
    });
    design.total += rows.length;
    design.covered += rows.filter(row => row.covered).length;
    design.policies.push({ policy, rows, invalid: result.invalid, excluded: result.excluded });
  }
  // 方針や制約の見直しで、前の対応が新しい組に引き継がれるとは限らない。
  if (design.policies.every(item => !item.message)) {
    design.staleMappings = requirement.mappings.filter(mapping => !knownKeys.has(mapping.key));
  }
  return design;
}

export function resultsFor(plans, caseId) {
  return plans.flatMap(plan => plan.results.filter(result => result.caseId === caseId).map(result => ({
    ...result,
    planId: plan.id,
    plan: plan.name,
    version: plan.version,
    condition: plan.conditions.find(condition => condition.id === result.envId),
  })));
}
