import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCountSummary, DEFAULT_RATES, validRates } from '../dist/gantt-count-model.mjs';

const issue = number => 'https://github.com/example/sample/issues/' + number;
const read = (value, problem = null) => ({ value, problem });
const baseDate = '2027-01-08'; // 金曜日
const today = '2027-01-08T14:59:59Z';

function fixture(records) {
  const input = { baseDate, selectedProjectId: 'A', issues: [] };
  const tasks = new Map();
  for (const [i, record] of records.entries()) {
    const number = i + 1;
    const { status = 'Ready', priority = 'P0', progress = read(null), closedAt = null } = record;
    const key = issue(number);
    const planning = { sourceProjectId: 'A', status: read(status), workProgressPercent: progress };
    input.issues.push({ key, planning });
    tasks.set(key, {
      item: { number, title: '予約' + number, url: key, state: closedAt ? 'closed' : 'open', closedAt, ...record.item },
      projects: [{ id: 'A', status, priority, ...record.project }], blockedBy: record.blockedBy, pullRequests: record.pullRequests,
    });
  }
  const milestone = { targetTaskKeys: [...tasks.keys()] };
  return { input, milestone, tasks, summary: rates => buildCountSummary(input, milestone, tasks, rates) };
}

test('全作業の開発完了率は対象の作業を一度ずつ数え、取り下げとリリース外の前提を除く', () => {
  const data = fixture([
    { status: 'Done', project: { estimatePoints: 100 } }, {}, { priority: 'P1' },
    { closedAt: today, item: { notPlanned: true } }, { closedAt: today },
  ]);
  data.milestone.taskKeys = [...data.tasks.keys()];
  data.milestone.targetTaskKeys = [issue(1), issue(2), issue(1), issue(3), issue(4)];
  const { total, done, percent, recent, groups } = data.summary();
  assert.deepEqual([total, done, percent, recent], [3, 1, 33, 0]);
  assert.deepEqual(groups.map(g => [g.priority, g.done, g.total, g.percent]), [
    ['P0', 1, 2, 50], ['P1', 0, 1, 0], ['P2', 0, 0, null], ['未設定', 0, 0, null],
  ]);
});

test('選んだ出典ProjectだけからStatusと優先度を読む', () => {
  const data = fixture([{ status: 'Done' }, { priority: '緊急' }, { priority: null }]);
  data.tasks.get(issue(1)).projects.push({ id: 'B', status: 'In Progress', priority: 'P1' });
  data.input.issues[0].planning.sourceProjectId = 'B';
  data.input.issues[0].planning.status = read('In Progress');
  data.input.issues[2].planning.sourceProjectId = null;
  const groups = data.summary().groups;
  assert.deepEqual(groups[1].rows[0], {
    key: issue(1), number: 1, title: '予約1', url: issue(1), priority: 'P1',
    status: 'In Progress', state: 'active', progress: 50, inferred: true,
  });
  assert.deepEqual(groups[3].rows.map(row => [row.number, row.status]), [[2, 'Ready'], [3, null]]);
});

test('優先度内では未完了を先にし、Openの前提があれば確認待ちより止まっているを優先する', () => {
  const open = [{ state: 'open' }];
  const { groups } = fixture([
    { status: 'Done', blockedBy: open }, { status: null }, { status: 'Backlog' },
    { status: 'In Review', blockedBy: open }, { status: 'In Progress', pullRequests: [{ draft: true }] },
    { status: 'In Review' }, { status: 'In Progress', pullRequests: [{ draft: false }] },
    { status: 'Todo', blockedBy: [{ state: 'closed' }] }, { status: '保留' }, { closedAt: today },
  ]).summary();
  assert.deepEqual(groups[0].counts, { review: 2, active: 1, blocked: 1, todo: 2, unknown: 2, done: 2 });
  assert.deepEqual(groups[0].rows.map(row => row.number), [6, 7, 5, 4, 3, 8, 2, 9, 1, 10]);
});

test('作業進捗率が空欄のときだけStatusから補い、0%の入力や取得失敗を区別する', () => {
  const data = fixture([
    { status: 'Backlog' }, { status: 'Ready' }, { status: 'In Progress' }, { status: 'In Review' }, { status: 'Done' },
    { progress: read(0) }, { progress: read(100) }, { progress: read(null, 'not-fetched') },
    { progress: read(null, 'failed') }, { progress: read(101) }, { status: 'toString' },
  ]);
  const before = structuredClone(data.input);
  const rows = data.summary().groups[0].rows;
  assert.deepEqual(rows.sort((a, b) => a.number - b.number).map(r => [r.progress, r.inferred]), [
    [0, true], [25, true], [50, true], [75, true], [100, true], [0, false], [100, false],
    [null, false], [null, false], [null, false], [null, false],
  ]);
  assert.deepEqual(data.input, before);
});

test('進捗率の設定は指定した5状態の整数だけを受け付け、不正な設定では既定値を使う', () => {
  const rates = { Backlog: 10, Ready: 40, 'In Progress': 60, 'In Review': 90, Done: 100 };
  const data = fixture([{}, { progress: read(20) }]);
  assert.equal(validRates(DEFAULT_RATES), true);
  assert.equal(validRates(rates), true);
  assert.deepEqual(data.summary(rates).groups[0].rows.map(row => row.progress), [40, 20]);
  for (const bad of [null, true, [], {}, { ...rates, Todo: 0 }, { ...rates, Ready: '25' },
    { ...rates, Ready: -1 }, { ...rates, Ready: 101 }, { ...rates, Ready: 1.5 }]) {
    assert.equal(validRates(bad), false);
    assert.equal(data.summary(bad).groups[0].rows[0].progress, 25);
  }
});

test('直近14暦日のClosedは日本時間で数え、3件から平日で予測する', () => {
  // 12月26日から1月8日まで。3件完了、残り1件なら次の平日から4日目の木曜になる。
  const data = fixture([
    { closedAt: '2026-12-25T14:59:59Z' }, { closedAt: '2026-12-25T15:00:00Z' },
    { closedAt: today }, { closedAt: '2027-01-08T15:00:00Z' },
    { status: 'Done', item: { updatedAt: today } }, {},
  ]);
  const two = data.summary();
  assert.deepEqual([two.recent, two.rate, two.predicted], [2, .2, null]);
  data.tasks.get(issue(4)).item.closedAt = today;
  const three = data.summary();
  assert.deepEqual([three.recent, three.rate, three.predicted], [3, .3, '2027-01-14']);
});

test('残りがなければ完了実績があっても予測日を出さない', () => {
  const { percent, predicted } = fixture([{ closedAt: today }, { closedAt: today }, { closedAt: today }]).summary();
  assert.deepEqual([percent, predicted], [100, null]);
});

test('日本語のStatusは状態を分類し、5状態の設定から進捗率を推定しない', () => {
  const data = fixture(['レビュー中', '確認待ち', '進行中', '作業中', '準備', '未着手'].map(status => ({ status })));
  const group = data.summary().groups[0];
  assert.deepEqual(group.counts, { review: 2, active: 2, blocked: 0, todo: 2, unknown: 0, done: 0 });
  assert.ok(group.rows.every(row => row.progress === null && !row.inferred));
});

test('選んだProjectで取得した優先度がP0〜P2ならその値を札に使う', () => {
  const data = fixture([
    { priority: 'P1', project: { statusGanttPriorityField: 'Priority', statusGanttPriority: 'P2' } },
    { priority: 'P0', project: { statusGanttPriorityField: 'Priority', statusGanttPriority: '低' } },
  ]);
  assert.deepEqual(data.summary().groups.map(group => group.rows.map(row => row.number)), [[2], [], [1], []]);
});

test('GitHubの対象Issue以外へ移動するリンクは渡さない', () => {
  const data = fixture([{ item: { url: 'https://example.org/issues/1' } }, { item: { url: issue(1) } },
    { item: { number: 5 } }, { item: { url: 'https://github.com/../sample/issues/4' } }]);
  assert.ok(data.summary().groups[0].rows.every(row => row.url === null));
});

test('全体と優先度別の開発完了率は最後の1件が完了するまで100%にしない', () => {
  const data = fixture(Array.from({length:200}, (_, i) => ({status:i === 199 ? 'Ready' : 'Done'})));
  const rates = () => {
    const {percent, groups} = data.summary();
    return [percent, groups[0].percent];
  };
  assert.deepEqual(rates(), [99, 99]);
  data.tasks.get(issue(200)).item.state = 'closed';
  assert.deepEqual(rates(), [100, 100]);
});

test('終了後もStatusがIn Reviewの作業は完了に数え、空欄の進捗はStatusから換算する', () => {
  const {done, groups} = fixture([{status:'In Review', closedAt:today}]).summary();
  const row = groups[0].rows[0];
  assert.deepEqual([done, row.state, row.progress, row.inferred], [1, 'done', 75, true]);
});

test('Statusの英字の大小を問わず換算し、原表記と入力済みの進捗率を保つ', () => {
  const cases = [
    ['In progress', 'active', 50], ['IN REVIEW', 'review', 75], ['rEadY', 'todo', 25],
    ['backlog', 'todo', 0], ['done', 'done', 100], ['ToDo', 'todo', null],
    ['im progress', 'unknown', null], ['In  Review', 'unknown', null], [null, 'unknown', null],
  ];
  for (const [status, state, progress] of cases) {
    const { rows: [row] } = fixture([{ status }]).summary().groups[0];
    assert.deepEqual([row.status, row.state, row.progress, row.inferred], [status, state, progress, progress !== null]);
  }
  const data = fixture([{}, { progress: read(0) }, { progress: read(33) }, { progress: read(null, 'not-fetched') }]
    .map(record => ({ status: 'in review', ...record })));
  const { rows } = data.summary({ ...DEFAULT_RATES, 'In Review': 81 }).groups[0];
  assert.deepEqual(rows.map(row => [row.progress, row.inferred]), [[81, true], [0, false], [33, false], [null, false]]);
});
