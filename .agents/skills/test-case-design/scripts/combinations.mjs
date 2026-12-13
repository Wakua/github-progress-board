import { readFileSync } from 'node:fs';

const MAX_FACTORS = 32;
const MAX_VISITS = 100_000;
const MAX_TUPLES = 500_000;

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function* choose(items, count, start = 0, prefix = []) {
  if (count === 0) {
    yield prefix;
    return;
  }
  for (let index = start; index <= items.length - count; index += 1) {
    yield* choose(items, count - 1, index + 1, [...prefix, items[index]]);
  }
}

function readModel(model) {
  const entries = Object.entries(model.factors ?? {});
  check(entries.length > 0 && entries.length <= MAX_FACTORS, `Define 1 to ${MAX_FACTORS} factors.`);
  for (const [factor, levels] of entries) {
    check(factor.trim() && Array.isArray(levels) && levels.length > 0 &&
      levels.every(level => typeof level === 'string' && level.trim()) &&
      new Set(levels).size === levels.length, `Invalid levels for ${factor}.`);
  }
  const factors = entries.map(([factor]) => factor);
  const levelsByFactor = new Map(entries);
  const isLevel = ([factor, level]) => levelsByFactor.get(factor)?.includes(level);
  const forbidden = (model.forbidden ?? []).map(({ when, reason }) => {
    const conditions = Object.entries(when ?? {});
    check(conditions.length && conditions.every(isLevel) && typeof reason === 'string' && reason.trim(),
      'A constraint needs known factor levels and a reason.');
    return conditions;
  });
  const { groups = factors.length > 1 ? [{ factors, strength: 2 }] : [] } = model;
  check(Array.isArray(groups), 'Expected groups to be an array.');
  const requiredFactors = new Map(factors.map(factor => [JSON.stringify([factor]), [factor]]));
  const indices = new Map(factors.map((factor, index) => [factor, index]));
  for (const group of groups) {
    const names = group?.factors;
    check(Array.isArray(names) && new Set(names).size === names.length &&
      names.every(name => indices.has(name)) && Number.isInteger(group.strength) &&
      group.strength >= 1 && group.strength <= names.length, 'Invalid coverage group.');
    const sorted = [...names].sort((a, b) => indices.get(a) - indices.get(b));
    for (const names of choose(sorted, group.strength)) {
      requiredFactors.set(JSON.stringify(names), names);
      check(requiredFactors.size <= MAX_TUPLES, 'Too many factor groups. Split the model.');
    }
  }
  return { entries, factors, isLevel, forbidden, requiredFactors: [...requiredFactors.values()] };
}

function enumerate(model) {
  const valid = [];
  let visits = 0;
  const row = Object.create(null);

  function visit(depth) {
    visits += 1;
    check(visits <= MAX_VISITS, `Search limit (${MAX_VISITS} visits). Split the model and document cross-group coverage.`);
    if (model.forbidden.some(rule => rule.every(([factor, level]) => row[factor] === level))) return;
    if (depth === model.entries.length) {
      valid.push({ ...row });
      return;
    }
    const [factor, levels] = model.entries[depth];
    for (const level of levels) {
      row[factor] = level;
      visit(depth + 1);
    }
    delete row[factor];
  }
  visit(0);
  check(valid.length > 0, 'No valid rows. Review the constraints.');
  return valid;
}

function requiredTuples(values, factorSets) {
  return factorSets.map(factors => JSON.stringify(factors.map(factor => [factor, values[factor]])));
}

function selectRows(candidates, required) {
  const selected = [];
  const remaining = new Set(required);
  while (remaining.size > 0) {
    let best;
    let most = 0;
    for (const candidate of candidates) {
      const count = candidate.tuples.reduce((sum, tuple) => sum + Number(remaining.has(tuple)), 0);
      if (count > most) {
        best = candidate;
        most = count;
      }
    }
    check(best, 'Unable to cover a valid tuple.');
    selected.push({ id: `R${selected.length + 1}`, values: best.values });
    for (const tuple of best.tuples) remaining.delete(tuple);
  }
  return selected;
}

function coverage(model, required, rows) {
  const seen = new Set();
  const covered = new Set();
  for (const { id, values } of rows) {
    check(typeof id === 'string' && id.trim() && !seen.has(id), 'Every row needs a unique ID.');
    seen.add(id);
    const entries = Object.entries(values ?? {});
    check(entries.length === model.factors.length && entries.every(model.isLevel) &&
      !model.forbidden.some(rule => rule.every(([factor, level]) => Object.hasOwn(values, factor) && values[factor] === level)),
      `Invalid row ${id}.`);
    for (const tuple of requiredTuples(values, model.requiredFactors)) covered.add(tuple);
  }
  const byStrength = {};
  const missing = [];
  for (const key of required) {
    const tuple = JSON.parse(key);
    const totals = byStrength[tuple.length] ??= { required: 0, covered: 0 };
    totals.required += 1;
    if (covered.has(key)) totals.covered += 1;
    else missing.push(Object.fromEntries(tuple));
  }
  return { byStrength, missing };
}

function main(args) {
  const [modelFile, mode, rowsFile] = args;
  check(args.length === 1 || (args.length === 3 && mode === '--verify'),
    'Usage: node combinations.mjs model.json [--verify cases-rows.json]');
  const model = readModel(readJson(modelFile));
  const valid = enumerate(model);
  check(valid.length * model.requiredFactors.length <= MAX_TUPLES,
    'Too many tuple projections. Split the model and document cross-group coverage.');
  const candidates = valid.map(values => ({ values, tuples: requiredTuples(values, model.requiredFactors) }));
  const required = new Set(candidates.flatMap(candidate => candidate.tuples));
  const rows = rowsFile ? readJson(rowsFile).rows : selectRows(candidates, required);
  check(Array.isArray(rows), 'Expected a rows array.');
  const unreachableLevels = model.entries.flatMap(([factor, levels]) => levels
    .filter(level => !required.has(JSON.stringify([[factor, level]])))
    .map(level => ({ factor, level })));
  const report = coverage(model, required, rows);
  process.stdout.write(`${JSON.stringify({ validRowCount: valid.length, rows, ...report, unreachableLevels }, null, 2)}\n`);
  if (report.missing.length > 0) process.exitCode = 1;
}

try {
  main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
