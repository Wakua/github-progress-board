import { checkRequirement, describeCombination, methodNames, numberedEvidence, resultsFor } from './coverage-model.mjs';
import { statusNames } from './plan-model.mjs';
import { resultBodyState } from './result-context.mjs';
import { createCaseRepository } from './repository.mjs';

const repository = createCaseRepository();
const $ = selector => document.querySelector(selector);
const dialog = $('#edit');
const requirementList = $('#requirements');
const detail = $('#detail');
const addRequirement = $('#add-requirement');
const status = $('#status');
let selected = new URLSearchParams(location.search).get('requirement');
let snapshot;
let busy = false;
let trigger;
let savedDialog = false;
const pageSize = 25;

function node(tag, attrs = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value !== undefined) element.setAttribute(name, value);
  }
  element.append(...children);
  return element;
}
const p = (text, style) => node('p', { class: style }, text);
const link = (text, href) => node('a', { href }, text);
const actions = (...children) => node('div', { class: 'actions' }, ...children);
const row = (...children) => node('div', { class: 'row' }, ...children);
const section = (id, ...children) => node('section', { id, tabindex: '-1' }, ...children);
function button(text, callback, attrs = {}) {
  const element = node('button', { type: 'button', ...attrs }, text);
  element.addEventListener('click', callback);
  return element;
}
function disclosure(key, title, ...children) {
  return node('details', { 'data-key': key }, node('summary', {}, title), ...children);
}
function list(items) {
  return node('ul', {}, ...items.map(item => node('li', {}, item)));
}
function field(label, control) {
  return node('label', {}, label, control);
}
function input(name, value = '', attrs = {}) {
  const element = node('input', { name, ...attrs });
  element.value = value;
  return element;
}
function textarea(name, value = '', max = 1000) {
  const element = node('textarea', { name, maxlength: max });
  element.value = value;
  return element;
}
function select(name, value, options) {
  const element = node('select', { name }, ...options.map(([key, label]) => node('option', { value: key }, label)));
  element.value = value;
  return element;
}
const formValue = (data, name) => String(data.get(name) ?? '').trim();
const newId = () => crypto.randomUUID().slice(0, 13);
const selectedRequirement = () => snapshot.requirements.find(item => item.id === selected);
const reqHref = id => '/testing/coverage.html?requirement=' + encodeURIComponent(id);
const caseHref = (caseId, id) => '/testing/?case=' + encodeURIComponent(caseId) + '&requirement=' + encodeURIComponent(id);
const linkedCheck = () => new URLSearchParams(location.search).get('combination');

function changeSelection(id, focus) {
  selected = id;
  if (id) history.replaceState(null, '', reqHref(id));
  render();
  if (focus) $('#requirement-title')?.focus();
}

async function load() {
  addRequirement.disabled = true;
  $('#load-error').hidden = true;
  status.textContent = '読み込み中…';
  try {
    snapshot = await repository.loadCoverage();
    if (!selected) selected = snapshot.requirements[0]?.id;
    render();
    status.textContent = '';
    addRequirement.disabled = false;
    const target = linkedCheck() && document.getElementById(rowId(linkedCheck()));
    if (target) target.focus();
    else if (location.hash === '#cases') $('#cases')?.focus();
  } catch (error) {
    status.textContent = '';
    $('#load-error [role="alert"]').textContent = error.message;
    $('#load-error').hidden = false;
  }
}

async function saveDesign(change, nextId, message, focusId) {
  snapshot = await repository.saveCoverage({ revision: snapshot.revision, change });
  const changed = selected !== nextId;
  selected = nextId;
  if (changed) history.replaceState(null, '', reqHref(nextId));
  savedDialog = dialog.open;
  dialog.close();
  render();
  const target = focusId && document.getElementById(focusId);
  (target || (trigger?.isConnected && trigger) || $('#requirement-title') || addRequirement).focus();
  if (target) target.scrollIntoView({ block: 'nearest' });
  status.textContent = message;
}

function edit(title, content, save) {
  trigger = document.activeElement;
  const error = p('');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const submit = node('button', { type: 'submit', class: 'primary' }, '保存');
  const cancel = button('キャンセル', () => dialog.close());
  const form = node('form', {}, content, error, actions(cancel, submit));
  const formFields = node('fieldset', { class: 'edit-fields' });
  formFields.append(...content.childNodes);
  content.replaceWith(formFields);
  dialog.replaceChildren(node('h2', { id: 'edit-title' }, title), form);
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(form);
    error.hidden = true;
    busy = true;
    submit.disabled = cancel.disabled = formFields.disabled = true;
    submit.textContent = '保存中…';
    try {
      await save(data);
    } catch (cause) {
      error.textContent = cause.message;
      error.hidden = false;
    } finally {
      busy = false;
      submit.disabled = cancel.disabled = formFields.disabled = false;
      submit.textContent = '保存';
    }
  };
  dialog.showModal();
  (form.querySelector('input,textarea,select') || cancel).focus();
}
dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
dialog.addEventListener('close', () => {
  if (!savedDialog && trigger?.isConnected) trigger.focus({ preventScroll: true });
  savedDialog = false;
});
function stack(...children) {
  return node('div', { class: 'stack' }, ...children);
}
function saveAnalysis(requirement, message, focusId) {
  const { mappings, ...analysis } = requirement;
  return saveDesign({ kind: 'analysis', analysis }, requirement.id, message, focusId);
}
function saveRequirement(requirement, change, message, focusId) {
  const { mappings, ...analysis } = requirement;
  const next = structuredClone(analysis);
  change(next);
  return saveAnalysis(next, message, focusId);
}
function replaceIn(items, item) {
  return items.some(value => value.id === item.id)
    ? items.map(value => value.id === item.id ? item : value) : [...items, item];
}
function editRequirement(requirement) {
  const existing = !!requirement;
  const current = requirement ?? { id: '', title: '', source: '', outcome: '', reviewedBy: '',
    openQuestions: '', factors: [], constraints: [], policies: [], mappings: [] };
  edit(existing ? '要求を編集' : '要求を登録', stack(
    field('要求ID（半角英数・ハイフン・下線）', input('id', current.id, existing ? { readonly: '' }
      : { required: '', pattern: '[A-Za-z0-9_\\-]{1,48}', maxlength: 48 })),
    field('利用者が達成したいこと', input('title', current.title, { required: '', maxlength: 180 })),
    field('仕様の参照先・版', textarea('source', current.source)),
    field('利用者が観察できる成功条件', textarea('outcome', current.outcome)),
  ), data => {
    const next = { ...current, id: formValue(data, 'id'), title: formValue(data, 'title'),
      source: formValue(data, 'source'), outcome: formValue(data, 'outcome') };
    if (!existing && snapshot.requirements.some(item => item.id === next.id)) throw new Error('同じ要求IDが登録されています。');
    return saveAnalysis(next, '要求を保存しました。', 'requirement-title');
  });
}


function editReview(requirement) {
  edit('要因の点検を記録', stack(
    field('要因・水準・制約を確認した人', input('reviewedBy', requirement.reviewedBy, { maxlength: 120 })),
    field('判断保留の理由と確認先', textarea('openQuestions', requirement.openQuestions)),
    valueFields(requirement.factors, requirement.questionScope ?? {}, { title: '判断保留の影響範囲' }),
  ), data => saveRequirement(requirement, next => {
    next.reviewedBy = formValue(data, 'reviewedBy');
    next.openQuestions = formValue(data, 'openQuestions');
    next.questionScope = next.openQuestions ? readValues(data, requirement.factors) : {};
  }, '要因の点検を保存しました。', 'analysis'));
}
function editFactor(requirement, factor) {
  const current = factor ?? { id: newId(), name: '', levels: [] };
  const hasReferences = factor && (requirement.constraints.some(rule => Object.hasOwn(rule.values, factor.id))
    || requirement.policies.some(policy => policy.factors.includes(factor.id) || Object.hasOwn(policy.values, factor.id)));
  edit(factor ? '要因名を変更' : '要因を追加', stack(
    field('結果が変わる条件', input('name', current.name, { required: '', maxlength: 120 })),
    ...(factor && !hasReferences ? [button('この要因を削除', async () => {
      if (!confirm('この要因と水準を削除しますか？')) return;
      await saveFromAction(requirement, next => {
        next.factors = next.factors.filter(item => item.id !== factor.id);
        if (next.questionScope) delete next.questionScope[factor.id];
      }, '要因を削除しました。', 'analysis');
    })] : []),
    ...(hasReferences ? [p('削除する場合は、先に制約・検証方針でこの要因の使用を外してください。', 'quiet')] : []),
  ), data => saveRequirement(requirement, next => {
    const name = formValue(data, 'name');
    next.factors = replaceIn(next.factors, { ...current, name });

  }, '要因を保存しました。', 'factor-' + current.id));
}
function editLevel(requirement, factor, level) {
  const current = level ?? { id: newId(), name: '', pending: false };
  const hasReferences = level && (requirement.constraints.some(rule => rule.values[factor.id] === level.id)
    || requirement.policies.some(policy => policy.values[factor.id] === level.id
      || policy.samples.some(sample => sample[factor.id] === level.id)));
  const pending = input('pending', '1', { type: 'checkbox', ...(current.pending && { checked: '' }) });
  edit(level ? '水準を編集' : '水準を追加', stack(
    field('この条件で試す値', input('name', current.name, { required: '', maxlength: 120 })),
    node('label', { class: 'check' }, pending, ' 仕様の確認が必要'),
    ...(level && !hasReferences ? [button('この水準を削除', async () => {
      if (!confirm('この水準を削除しますか？')) return;
      await saveFromAction(requirement, next => {
        const target = next.factors.find(item => item.id === factor.id);
        target.levels = target.levels.filter(item => item.id !== level.id);
        if (next.questionScope?.[factor.id] === level.id) delete next.questionScope[factor.id];
      }, '水準を削除しました。', 'factor-' + factor.id);
    })] : []),
    ...(hasReferences ? [p('削除する場合は、先に制約・検証方針でこの水準の使用を外してください。', 'quiet')] : []),
  ), data => saveRequirement(requirement, next => {
    const target = next.factors.find(item => item.id === factor.id);
    const name = formValue(data, 'name');
    target.levels = replaceIn(target.levels, { ...current, name, pending: data.has('pending') });

  }, '水準を保存しました。', 'factor-' + factor.id));
}
function valueFields(factors, values, { optional = true, title = '組み合わせる水準' } = {}) {
  const fields = node('fieldset', {}, node('legend', {}, title));
  for (const factor of factors) {
    const options = factor.levels.map(level => [level.id, level.name]);
    fields.append(field(factor.name, select('level-' + factor.id, values[factor.id] ?? '',
      [['', optional ? '条件に含めない' : '選択してください'], ...options])));
  }
  return fields;
}
function readValues(data, factors) {
  return Object.fromEntries(factors.map(factor => [factor.id, formValue(data, 'level-' + factor.id)])
    .filter(([, value]) => value));
}
function editConstraint(requirement, rule) {
  const current = rule ?? { id: newId(), values: {}, reason: '' };
  edit(rule ? '制約を編集' : '制約を追加', stack(
    valueFields(requirement.factors, current.values),
    field('この組が仕様上成立しない理由', textarea('reason', current.reason, 500)),
    ...(rule ? [button('この制約を削除', async () => {
      if (!confirm('この制約を削除しますか？')) return;
      await saveFromAction(requirement, next => {
        next.constraints = next.constraints.filter(item => item.id !== rule.id);
      }, '制約を削除しました。', 'analysis');
    })] : []),
  ), data => {
    const values = readValues(data, requirement.factors);
    const reason = formValue(data, 'reason');
    if (!Object.keys(values).length || !reason) throw new Error('成立しない水準の組と理由を指定してください。');
    return saveRequirement(requirement, next => {
      next.constraints = replaceIn(next.constraints, { ...current, values, reason });
    }, '制約を保存しました。', 'analysis');
  });
}
async function saveFromAction(requirement, change, message, focusId) {
  if (busy) return;
  busy = true;
  try { await saveRequirement(requirement, change, message, focusId); }
  catch (cause) {
    const error = dialog.querySelector('[role="alert"]');
    if (dialog.open && error) { error.textContent = cause.message; error.hidden = false; }
    else status.textContent = cause.message;
  } finally { busy = false; }
}
function editPolicy(requirement, policy) {
  const current = policy ?? { id: newId(), name: '', method: 'scenario', reason: '', observation: '',
    risk: '', factors: [], values: {}, samples: [] };
  const method = select('method', current.method, Object.entries(methodNames));
  const scenario = valueFields(requirement.factors, current.values);
  const factorOptions = node('fieldset', {}, node('legend', {}, 'この方針で確認する要因'));
  for (const factor of requirement.factors) {
    const control = input('factors', factor.id, { type: 'checkbox', ...(current.factors.includes(factor.id) && { checked: '' }) });
    factorOptions.append(node('label', { class: 'check' }, control, ' ' + factor.name));
    factorOptions.append(node('br'));
  }
  const risk = field('選ばない組に残るリスクと見直す条件', textarea('risk', current.risk, 500));
  function toggle() {
    scenario.hidden = method.value !== 'scenario';
    factorOptions.hidden = method.value === 'scenario';
    risk.hidden = method.value !== 'sampling';
  }
  method.addEventListener('change', toggle);
  toggle();
  edit(policy ? '検証方針を編集' : '検証方針を追加', stack(
    field('何を確かめるか', input('name', current.name, { required: '', maxlength: 120 })),
    field('検証の深さ', method), scenario, factorOptions,
    field('この深さを選ぶ理由', textarea('reason', current.reason, 500)),
    field('この組で観察する期待結果', textarea('observation', current.observation)),
    risk,
    ...(policy ? [button('この方針を削除', async () => {
      if (!confirm('この方針を削除しますか？')) return;
      await saveFromAction(requirement, next => {
        next.policies = next.policies.filter(item => item.id !== policy.id);
      }, '方針を削除しました。', 'cases');
    })] : []),
  ), data => {
    const method = formValue(data, 'method');
    const factors = method === 'scenario' ? [] : data.getAll('factors');
    const values = method === 'scenario' ? readValues(data, requirement.factors) : {};
    const sameFactors = JSON.stringify(factors) === JSON.stringify(current.factors);
    const reason = formValue(data, 'reason');
    const observation = formValue(data, 'observation');
    const risk = formValue(data, 'risk');
    return saveRequirement(requirement, next => {
      next.policies = replaceIn(next.policies, { ...current, name: formValue(data, 'name'),
        method, reason, observation, risk, factors, values,
        samples: method === 'sampling' && sameFactors ? current.samples : [] });

    }, '検証方針を保存しました。', 'policy-' + current.id);
  });
}
function editSample(requirement, policy) {
  const factors = requirement.factors.filter(factor => policy.factors.includes(factor.id));
  edit('抜き取る組を追加', stack(valueFields(factors, {}, { optional: false })), data => {
    const values = readValues(data, factors);
    if (!factors.length || Object.keys(values).length !== factors.length) throw new Error('すべての水準を選んでください。');
    if (policy.samples.some(sample => Object.entries(values).every(([key, value]) => sample[key] === value))) {
      throw new Error('同じ組が登録されています。');
    }
    return saveRequirement(requirement, next => {
      const item = next.policies.find(item => item.id === policy.id);
      item.samples.push(values);
    }, '抜き取る組を保存しました。', 'policy-' + policy.id);
  });
}

const conditionText = describeCombination;
function rowId(key) { return 'check-' + key; }
function updateMapping(requirement, check, links, decision = 'unassigned', confirm) {
  const mapping = { key: check.key, links, decision: links.length ? 'mapped' : decision };
  return saveDesign({ kind: 'mapping', requirementId: requirement.id, mapping, confirm },
    requirement.id, 'ケースとの対応を保存しました。', rowId(check.key));
}
function editMapping(requirement, item, check, existing) {
  const valid = snapshot.cases.filter(testCase => testCase.status !== 'Deprecated'
    && (testCase.id === existing?.caseId || !check.links.some(link => link.caseId === testCase.id)));
  const options = valid.map(testCase => [testCase.id, testCase.id + ' ' + testCase.title]);
  if (existing && !options.some(([id]) => id === existing.caseId)) options.unshift([existing.caseId, existing.caseId + '（現在は選べません）']);
  const choose = select('caseId', existing?.caseId ?? '', [['', 'ケースを選択'], ...options]);
  choose.required = true;
  const body = stack();
  const step = textarea('step', existing?.step ?? '', 2000);
  const expected = textarea('expected', existing?.expected ?? '', 2000);
  function updatePreview() {
    const testCase = snapshot.cases.find(item => item.id === choose.value);
    body.replaceChildren();
    if (!testCase) return;
    const pairs = numberedEvidence(testCase);
    const pair = select('pair', '', [['', '番号を選ぶ'], ...pairs.map(item => [item.number, '手順と期待結果 ' + item.number])]);
    pair.addEventListener('change', () => {
      const selected = pairs.find(item => String(item.number) === pair.value);
      if (!selected) return;
      step.value = selected.step;
      expected.value = selected.expected;
    });
    body.append(field('同じ番号の手順と期待結果を使う', pair),
      disclosure('case-body', '保存済みのケース本文',
        p('手順'), node('pre', {}, testCase.steps || '（空欄）'),
        p('期待結果'), node('pre', {}, testCase.expected || '（空欄）')));
  }
  choose.addEventListener('change', () => {
    updatePreview();
  });
  updatePreview();
  edit(existing ? '対応を編集' : '既存ケースを対応づける', stack(
    p(conditionText(requirement, check.values), 'quiet'),
    p('必要な期待結果　' + item.policy.observation),
    field('保存済みケース', choose), body,
    field('この条件を確かめる手順の記述', step),
    field('この条件を確かめる期待結果の記述', expected),
  ), data => {
    const caseId = formValue(data, 'caseId');
    if (!caseId) throw new Error('ケースを選んでください。');
    const links = check.links.filter(link => link.caseId !== existing?.caseId).map(({ caseId, step, expected }) => ({ caseId, step, expected }));
    links.push({ caseId, step: formValue(data, 'step'), expected: formValue(data, 'expected') });
    const current = snapshot.cases.find(item => item.id === caseId);
    return updateMapping(requirement, check, links, undefined,
      current ? { caseId, revision: current.revision } : undefined);
  });
}
function renderResult(result, combination) {
  const condition = result.condition;
  const environment = condition ? [condition.os, condition.version, condition.model].filter(Boolean).join(' / ') : '実施条件の記録なし';
  const status = statusNames[result.status] ?? result.status;
  const plan = result.planId + ' ' + result.plan;
  const params = new URLSearchParams({
    plan: result.planId, case: result.caseId, env: result.envId, requirement: selected, combination,
  });
  const target = node('a', {
    href: '/testing/plans.html?' + params,
    'aria-label': [status, environment, result.caseId, plan].join(' · '),
  }, node('strong', {}, status), ' · ', environment);
  return node('span', {}, target, ' · ', plan, ' · ', result.version ? '版 ' + result.version : '版未設定');
}
function renderResults(testCase, combination) {
  const groups = { current: [], previous: [], unknown: [] };
  for (const result of resultsFor(snapshot.plans, testCase.id)) {
    groups[resultBodyState(result, testCase)].push(renderResult(result, combination));
  }
  return [
    p('実施結果', 'quiet'),
    groups.current.length ? list(groups.current)
      : p(groups.previous.length || groups.unknown.length ? '現行本文の結果なし' : '結果未登録', 'quiet'),
    ...(groups.previous.length ? [p('旧本文の結果・実施予定', 'quiet'), list(groups.previous)] : []),
    ...(groups.unknown.length ? [p('記録時の本文不明', 'quiet'), list(groups.unknown)] : []),
  ];
}
function renderLink(requirement, item, check, current) {
  const testCase = current.testCase;
  const importId = snapshot.hiddenImports[current.caseId];
  const caseName = current.caseId + (testCase ? ' ' + testCase.title : '');
  const content = stack(
    node('header', {}, testCase ? link(caseName, caseHref(testCase.id, requirement.id)) : node('strong', {}, caseName),
      ...(current.state === '対応あり' || current.state === check.state ? [] : [node('span', { class: 'issue' }, importId ? '取込の取り消しで非表示' : current.state)])),
    ...(importId ? [link('このケースの取込履歴を開く', '/testing/import.html?import=' + importId
      + '&requirement=' + encodeURIComponent(requirement.id))] : []),
    ...(testCase ? renderResults(testCase, check.key) : []),
    disclosure('evidence-' + check.key + current.caseId, '対応づけた手順・期待結果',
      p('手順　' + (current.step || '未入力')), p('期待結果　' + (current.expected || '未入力'))),
    ...(!check.withheld ? [actions(
      button(current.state === '要再確認' ? '対応を再確認' : '対応を編集', () => editMapping(requirement, item, check, current)),
      button('この組から外す', async () => {
        if (!confirm(caseName + ' をこの組から外しますか？')) return;
        try {
          await updateMapping(requirement, check, check.links.filter(link => link.caseId !== current.caseId)
            .map(({ caseId, step, expected }) => ({ caseId, step, expected })));
        } catch (error) { status.textContent = error.message; }
      }),
    )] : []),
  );
  return row(content);
}
function renderCheck(requirement, item, check) {
  return node('div', { class: 'row', id: rowId(check.key), tabindex: '-1' },
    node('header', {}, node('h4', {}, conditionText(requirement, check.values)),
      node('span', { class: check.covered ? 'quiet' : 'issue' }, check.state)),

    ...check.links.map(current => renderLink(requirement, item, check, current)),
    ...(!check.withheld ? [actions(
      button('既存ケースを対応づける', () => editMapping(requirement, item, check),
        snapshot.cases.some(testCase => testCase.status !== 'Deprecated' && !check.links.some(link => link.caseId === testCase.id))
          ? {} : { disabled: '' }),
      link('新しいケースを書く', '/testing/?new=1&requirement=' + encodeURIComponent(requirement.id)),
      ...(!check.links.length && check.state !== 'ケース未作成'
        ? [button('作成が必要と記録', async () => {
          try { await updateMapping(requirement, check, [], 'missing'); }
          catch (error) { status.textContent = error.message; }
        })] : []),
    )] : []),
  );
}
function paged(values, renderItem, className = 'rows') {
  const shown = node('div', { class: className });
  let index = 0;
  const more = button('次の組を表示', () => append(true));
  function append(focus) {
    const batch = values.slice(index, index + pageSize).map(renderItem);
    shown.insertBefore(node('div', {}, ...batch), more);
    index += batch.length;
    if (focus) {
      const target = batch[0];
      if (target) { target.tabIndex = -1; target.focus(); }
    }
    more.hidden = index >= values.length;
  }
  shown.append(more);
  append(false);
  return shown;
}
function prioritizeLinkedCheck(checks) {
  const key = linkedCheck();
  const target = key && checks.find(check => check.key === key);
  return target ? [target, ...checks.filter(check => check !== target)] : checks;
}
function renderPolicy(requirement, item) {
  const { policy } = item;
  const textFor = values => conditionText(requirement, values);
  const part = node('div', { class: 'row', id: 'policy-' + policy.id, tabindex: '-1' }, stack(
    node('header', {}, node('h4', {}, policy.name), node('span', { class: 'quiet' }, methodNames[policy.method])),
    disclosure('policy-info-' + policy.id, '方針の理由・期待結果',
      p(policy.reason || '理由未入力'), p('期待結果　' + (policy.observation || '未入力')),
      ...(policy.risk ? [p('残るリスク　' + policy.risk)] : []),
    ),
    actions(button('方針を編集', () => editPolicy(requirement, policy))),
  ));
  if (policy.method === 'sampling') {
    part.append(actions(button('抜き取る組を追加', () => editSample(requirement, policy))));
    if (policy.samples.length) part.append(disclosure('sample-' + policy.id, '選んだ組を調整',
      list(policy.samples.map((sample, index) => actions(p(textFor(sample)),
        button('選択から外す', () => saveFromAction(requirement, next => {
          next.policies.find(item => item.id === policy.id).samples.splice(index, 1);
        }, '抜き取りを保存しました。', part.id)))))));
  }
  if (item.message) {
    part.append(p('点検保留 · ' + item.message, 'issue'));
    return part;
  }
  const { rows, invalid, excluded, withheld } = item;
  part.append(p('対応 ' + rows.filter(check => check.covered).length + ' / ' + rows.length + ' 組'));
  if (invalid.length) part.append(disclosure('invalid-' + policy.id, '制約で無効 ' + invalid.length + ' 組',
    paged(invalid, values => p(textFor(values)), 'stack'), link('制約の理由を確認', '#analysis')));
  if (excluded.length) part.append(disclosure('excluded-' + policy.id, '抜き取り対象外 ' + excluded.length + ' 組',
    p(policy.risk), paged(excluded, values => p(textFor(values)), 'stack')));
  const gapsFirst = [...rows].sort((left, right) => Number(left.covered) - Number(right.covered));
  part.append(paged(prioritizeLinkedCheck(gapsFirst), check => renderCheck(requirement, item, check)));
  if (withheld.length) part.append(disclosure('withheld-' + policy.id, '設計保留 ' + withheld.length + ' 組',
    paged(prioritizeLinkedCheck(withheld), check => renderCheck(requirement, item, check))));
  return part;
}
function renderAnalysis(requirement, design) {
  const header = node('header', {}, node('h3', {}, '要因・水準・制約'),
    button('点検を記録', () => editReview(requirement)));
  const factors = requirement.factors.map(factor => node('div', { class: 'row', id: 'factor-' + factor.id, tabindex: '-1' },
    node('header', {}, node('h4', {}, factor.name), button('要因名を変更', () => editFactor(requirement, factor))),
    factor.levels.length ? list(factor.levels.map(level => actions(
      p(level.name + (level.pending ? '（仕様確認待ち）' : '')),
      button('水準を編集', () => editLevel(requirement, factor, level))))) : p('水準不足', 'issue'),
    button('水準を追加', () => editLevel(requirement, factor)),
  ));
  const constraints = requirement.constraints.map(rule => row(
    p(conditionText(requirement, rule.values)), p(rule.reason, 'quiet'),
    button('制約を編集', () => editConstraint(requirement, rule)),
  ));
  return section('analysis', header,
    p(requirement.reviewedBy ? '要因の確認者　' + requirement.reviewedBy : '要因未検討', requirement.reviewedBy ? 'quiet' : 'issue'),
    ...(requirement.openQuestions ? [p('判断保留　' + requirement.openQuestions, 'issue')] : []),
    ...(design.pending.length ? [list(design.pending)] : []),
    disclosure('factors', '要因と水準 ' + requirement.factors.length + ' 件',
      ...factors, button('要因を追加', () => editFactor(requirement))),
    disclosure('constraints', '成立しない組 ' + requirement.constraints.length + ' 件',
      ...constraints, button('制約を追加', () => editConstraint(requirement),
        requirement.factors.some(factor => factor.levels.length) ? {} : { disabled: '' })),
  );
}

function render() {
  const open = new Set([...detail.querySelectorAll('details[open]')].map(item => item.dataset.key));
  requirementList.replaceChildren(node('h2', {}, '要求'));
  if (!snapshot.requirements.length) {
    requirementList.append(p('要求が登録されていません。', 'quiet'));
    detail.replaceChildren();
    return;
  }
  for (const item of snapshot.requirements) {
    const route = link(item.id + ' ' + item.title, reqHref(item.id));
    if (item.id === selected) route.setAttribute('aria-current', 'page');
    route.onclick = event => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      changeSelection(item.id, true);
    };
    requirementList.append(route);
  }
  const requirement = selectedRequirement();
  if (!requirement) {
    detail.replaceChildren(p('要求が見つかりません。左の一覧から選んでください。'));
    return;
  }
  const design = checkRequirement(requirement, snapshot.cases);
  const header = node('header', {}, node('h2', { id: 'requirement-title', tabindex: '-1' }, requirement.id + ' ' + requirement.title),
    button('要求を編集', () => editRequirement(requirement)));
  const scope = design.pending.length || design.withheld || design.policies.some(item => item.message) ? '点検できない条件あり' : '';
  const tally = design.total ? '対応 ' + design.covered + ' / ' + design.total + ' 組' : '点検できる組なし';
  const sortedPolicies = [...design.policies].sort((first, second) => {
    const requiresAttention = item => !!item.message || item.rows.some(check => !check.covered);
    return Number(requiresAttention(second)) - Number(requiresAttention(first));
  });
  const needsAttention = design.total - design.covered;
  detail.replaceChildren(
    section('requirement', header, p(requirement.outcome || '成功条件未入力'),
      disclosure('source', '仕様の参照先・版', p(requirement.source || '未入力')),
      actions(link('要因・水準・制約', '#analysis'), link('必要な組とケース', '#cases'))),
    renderAnalysis(requirement, design),
    section('cases', node('header', {}, node('h3', {}, '必要な組とケース'), p(tally)),
      ...(scope ? [p(scope, 'issue')] : []),
      ...(needsAttention ? [p('不足・未設定・要再確認 ' + needsAttention + ' 組', 'issue')] : []),
      ...(design.withheld ? [p('設計保留 ' + design.withheld + ' 組（点検件数の外）', 'issue')] : []),
      button('検証方針を追加', () => editPolicy(requirement)),
      ...(design.policies.length ? sortedPolicies.map(item => renderPolicy(requirement, item))
        : requirement.policies.map(policy => row(p(policy.name + ' · 点検保留'), button('方針を編集', () => editPolicy(requirement, policy))))),
      ...(design.staleMappings.length ? [disclosure('stale', '現在の必要な組にない対応 ' + design.staleMappings.length + ' 件',
        p('方針や制約の見直し前に対応づけたケースです。点検対象には含めません。'),
        paged(design.staleMappings, mapping => disclosure('old-' + mapping.key,
          (mapping.context || mapping.key) + ' · 要再確認',
          ...mapping.links.map(item => row(link(item.caseId, caseHref(item.caseId, requirement.id)),
            p('手順'), node('pre', {}, item.step || '未入力'),
            p('期待結果'), node('pre', {}, item.expected || '未入力'))))))] : []),
    ),
  );
  const checkId = linkedCheck() && rowId(linkedCheck());
  const linkedDetails = checkId && document.getElementById(checkId)?.closest('details');
  for (const element of detail.querySelectorAll('details')) element.open = open.has(element.dataset.key)
    || element === linkedDetails || (requirement.factors.length === 0 && element.dataset.key === 'factors');
}

addRequirement.onclick = () => editRequirement();
$('#retry').onclick = load;
void load();
