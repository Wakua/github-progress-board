import { statusKey } from './github-status.mjs';
import { repositoryKey } from './github-snapshot.mjs';

export const MAX_STATUS_GANTT_BYTES = 128 * 1024;

function requireSetting(condition, key) {
  if (!condition) throw new Error('開発とテストのガント設定を確認してください（' + key + '）。');
}
function checkObject(value, keys, name) {
  requireSetting(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => keys.includes(key)), name);
}
function checkName(value, key) {
  requireSetting(typeof value === 'string' && value.length > 0 && value.length <= 1000 &&
    value.trim() === value && !/[\x00-\x1f]/.test(value), key);
}
function project(url) {
  requireSetting(typeof url === 'string' && /^https:\/\/github\.com\/(?:users|orgs)\/[\w-]+\/projects\/[1-9]\d*$/.test(url),
    'ProjectのURL');
}

// URLの番号だけでは、別のリポジトリに同じ番号があると区別できない。
// 設定は自動取得の許可を広げない。表示する行と参照するProjectだけを選ぶ。
export function validateStatusGanttConfig(config, repositories) {
  const lists = ['priorities', 'activeStatuses', 'reviewStatuses'];
  checkObject(config, ['rows', 'testProjectUrl', 'priorityField', 'unassignedTestIssueUrls', ...lists], '設定項目');
  // 確認待ちの状態名を省いた場合は既存のReady判定を使う。
  config = { reviewStatuses: [], ...config };
  const allowed = new Set(repositories.map(repositoryKey));
  const milestones = new Set(), tests = new Set();
  function checkUrl(url, kind, seen) {
    const parts = typeof url === 'string' && /^(https:\/\/github\.com\/[\w.-]+\/[\w.-]+)\/(milestone|issues)\/([1-9]\d*)$/.exec(url);
    requireSetting(parts && parts[2] === kind && Number.isSafeInteger(Number(parts[3])) &&
      allowed.has(repositoryKey(parts[1])), kind + 'のURLと取得許可');
    requireSetting(!seen.has(url.toLowerCase()), kind + 'の重複');
    seen.add(url.toLowerCase());
  }
  function testIssues(urls) {
    requireSetting(Array.isArray(urls), 'テスト作業の一覧');
    for (const url of urls) checkUrl(url, 'issues', tests);
  }
  project(config.testProjectUrl);
  checkName(config.priorityField, 'priorityField');
  for (const key of lists) {
    const names = config[key];
    requireSetting(Array.isArray(names) && (key === 'reviewStatuses' || names.length) &&
      new Set(names).size === names.length, key);
    names.forEach(name => checkName(name, key));
  }
  const active = new Set(config.activeStatuses.map(statusKey));
  requireSetting(!config.reviewStatuses.some(name => active.has(statusKey(name))), '作業中と確認待ちの重複');
  requireSetting(Array.isArray(config.rows) && config.rows.length, 'rows');
  for (const row of config.rows) {
    checkObject(row, ['milestoneUrl', 'projectUrl', 'testIssueUrls'], 'rowsの内容');
    checkUrl(row.milestoneUrl, 'milestone', milestones);
    project(row.projectUrl);
    testIssues(row.testIssueUrls);
  }
  const { unassignedTestIssueUrls = [] } = config;
  testIssues(unassignedTestIssueUrls);
  const result = { ...config, unassignedTestIssueUrls };
  requireSetting(new TextEncoder().encode(JSON.stringify(result)).length <= MAX_STATUS_GANTT_BYTES, '容量');
  return result;
}
