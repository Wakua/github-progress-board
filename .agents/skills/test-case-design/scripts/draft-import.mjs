import { readFileSync } from 'node:fs';

const columns = [
  ['title', 'タイトル'], ['purpose', '目的'], ['preconditions', '事前条件'],
  ['steps', '手順'], ['expected', '期待結果'], ['cleanup', '事後処理'],
  ['category', 'カテゴリ'], ['priority', '優先度'], ['type', 'テスト種別'],
  ['status', '状態'], ['reference', '関連する仕様'], ['notes', '備考']
];
const fieldLimits = { title: 500, category: 120, reference: 2000 };

function check(condition, message) {
  if (!condition) throw new Error(message);
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasText = value => typeof value === 'string' && value.trim().length > 0;
const cell = value => '"' + value.replaceAll('"', '""') + '"';

function stepsFor(item) {
  check(Array.isArray(item.steps) && item.steps.length > 0, item.id + ' に手順を指定してください。');
  for (const step of item.steps) {
    check(isObject(step) && hasText(step.action) && hasText(step.expected),
      item.id + ' のすべての手順に操作と期待結果を指定してください。入力だけの操作の期待結果には「—」を使えます。');
  }
  return item.steps;
}

function preparationFor(item, common, cases, parents = [], sharedUsed = new Set()) {
  check(!parents.includes(item.id), '借用元が循環しています。' + [...parents, item.id].join(' → '));
  const { commonPreparation = [], preconditions = '', borrowedSteps = [] } = item;
  check(Array.isArray(commonPreparation) && typeof preconditions === 'string' && Array.isArray(borrowedSteps),
    item.id + ' の事前条件を確認してください。');
  const shared = commonPreparation.flatMap(key => {
    check(hasText(key) && Object.hasOwn(common, key) && hasText(common[key]), item.id + ' の共通準備が見つかりません。' + key);
    if (sharedUsed.has(key)) return [];
    sharedUsed.add(key);
    return [common[key]];
  });

  const borrowed = borrowedSteps.map(borrow => {
    check(isObject(borrow) && hasText(borrow.from) && Array.isArray(borrow.steps) && borrow.steps.length > 0 &&
      typeof borrow.changes === 'string' && hasText(borrow.ready), item.id + ' の借用元、手順番号、入力差分、準備完了条件を確認してください。');
    const source = cases.get(borrow.from);
    check(source, item.id + ' の借用元が見つかりません。' + borrow.from);
    const sourceSteps = stepsFor(source);
    const actions = borrow.steps.map(number => {
      check(Number.isInteger(number) && number > 0 && number <= sourceSteps.length,
        item.id + ' の借用する手順番号が範囲外です。' + borrow.from + ' / ' + number);
      const step = sourceSteps[number - 1];
      return number + '. ' + step.action + '\n   確認すること　' + step.expected;
    });
    return [
      '借用元　' + source.id + ' 手順 ' + borrow.steps.join('、'),
      preparationFor(source, common, cases, [...parents, item.id], sharedUsed),
      borrow.changes.trim() && '今回変更する入力　' + borrow.changes.trim(),
      ...actions,
      '準備完了を確認　' + borrow.ready.trim()
    ].filter(Boolean).join('\n');
  });

  return [...shared, preconditions.trim(), ...borrowed].filter(Boolean).join('\n\n');
}

function draftTable(input) {
  check(isObject(input), '入力はJSONオブジェクトにしてください。');
  const { cases, referenceCases = [], commonPreparation = {} } = input;
  check(Array.isArray(cases) && cases.length >= 1 && cases.length <= 500 &&
    Array.isArray(referenceCases) && isObject(commonPreparation), '登録するケースを1〜500件指定してください。');
  const byId = new Map();
  for (const item of [...cases, ...referenceCases]) {
    check(isObject(item) && hasText(item.id) && !byId.has(item.id.trim()), '空または重複した生成IDがあります。');
    byId.set(item.id.trim(), { ...item, id: item.id.trim() });
  }

  const rows = cases.map(original => {
    const item = byId.get(original.id.trim());
    const { id, level, title, purpose = '', cleanup = '', category = '', priority = '', reference = '', notes = '' } = item;
    check(['統合', 'システム'].includes(level) && hasText(title), id + ' のタイトルとテスト区分を確認してください。');
    check(['', 'High', 'Medium', 'Low'].includes(priority), id + ' の優先度を確認してください。');
    check(typeof notes === 'string', id + ' の備考は文字列にしてください。');
    const entries = stepsFor(item);
    const numbered = key => entries.map((entry, index) => (index + 1) + '. ' + entry[key].trim()).join('\n');
    const row = {
      title, purpose, cleanup, category, priority, reference, type: 'Manual', status: 'Draft',
      steps: numbered('action'), expected: numbered('expected'),
      preconditions: preparationFor(item, commonPreparation, byId),
      notes: ['生成ID　' + id, '区分　' + level, notes.trim()].filter(Boolean).join('\n')
    };
    return columns.map(([key, label]) => {
      const value = row[key];
      check(typeof value === 'string' && value.length <= (fieldLimits[key] ?? 20000) && !value.includes('\0'),
        id + ' の「' + label + '」が長すぎるか無効です。');
      return cell(value);
    }).join('\t');
  });

  const table = [columns.map(([, label]) => label).join('\t'), ...rows].join('\n') + '\n';
  check(Buffer.byteLength(table, 'utf8') <= 1024 * 1024, '貼り付けられる表は1 MiBまでです。登録するケースを分けてください。');
  return table;
}

try {
  check(process.argv.length === 3, '使い方: node draft-import.mjs <cases.json>');
  const input = JSON.parse(readFileSync(process.argv[2], 'utf8').replace(/^\uFEFF/, ''));
  process.stdout.write(draftTable(input));
} catch (error) {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
}
