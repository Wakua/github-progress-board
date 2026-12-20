import { buildSnapshot } from '../dist/github-snapshot.mjs';
import { ganttSnapshot, repositoryUrl } from './gantt-fixture.mjs';

export const releaseUrl = tag => repositoryUrl + '/releases/tag/' + tag;
export const issueUrl = number => repositoryUrl + '/issues/' + number;

export function releaseAcceptanceSnapshot({ refreshed = false, legacy = false, fetchedAt = new Date().toISOString() } = {}) {
  const initial = ganttSnapshot('inherited', null, fetchedAt);
  const updatedAt = initial.items[0].updatedAt;
  const [first, second] = initial.planning.milestones;
  const milestone = (number, title, tag) => ({
    ...first, number, url:repositoryUrl + '/milestone/' + number, title, state:'closed', closedAt:updatedAt,
    description:'受入: 確認中\n公開版: ' + releaseUrl(tag)
  });
  const milestones = [
    milestone(first.number, '予約変更', 'v0.11.0'),
    milestone(second.number, '予約の確認', 'v0.10.0'),
    { ...milestone(3, '公開版未記録の計画', 'v0.12.0'), description:'受入: 確認中' },
    milestone(4, '予約の再試行', 'v0.12.0'),
    milestone(5, '旧版の予約変更', 'v0.9.0')
  ];
  const marker = (tag, context = '') => '受入: 確認待ち\n公開版: ' + releaseUrl(tag) + context;
  const rows = [
    [200, '予約内容を変更する', null, 1, 2, 'Closed', marker('v0.11.0')],
    [201, '変更内容を保存する', 200, null, 0, 'Closed', marker('v0.11.0')],
    [202, '変更履歴を表示する', 200, null, 0, 'Done', ''],
    [210, '予約を取り消す', null, 1, 0, 'Closed', refreshed ? '公開版: ' + releaseUrl('v0.11.0') : marker('v0.11.0')],
    [211, '変更確認を見直す', null, 1, 0, 'Closed', marker('v0.9.0', '\n\n比較 ' + releaseUrl('v0.11.0'))],
    [212, '詳細を作る', null, 1, 0, 'Open', '受入: 確認待ち\n\n参照 ' + releaseUrl('v0.11.0')],
    [58, 'テスト結果を確認する', null, 2, 0, 'Closed', marker('v0.10.0')],
    [173, '公開内容を読み返す', null, 2, 0, 'Closed', marker('v0.10.0')],
    [240, '対象作業を確認する', null, 2, 0, 'Closed', marker('v0.10.0')],
    [331, '公開版を参照する', null, 2, 0, 'Closed', '公開版: ' + releaseUrl('v0.10.0')],
    [500, '次版を確認する', null, 3, 0, 'Closed', marker('v0.13.0')],
    [600, '予約を再試行する', null, 4, 0, 'Done', marker('v0.12.0')]
  ];
  const planning = { sources:initial.planning.sources, milestones, issues:rows.map(([number, , parent, milestoneNumber, childCount, status]) => ({
    number, parent:parent === null ? null : {number:parent, url:issueUrl(parent)}, childCount, milestoneNumber,
    projects:status === 'Done' ? [{...initial.planning.issues[0].projects[0], status}] : []
  })) };
  const issuePages = [rows.map(([number,title,,,,status,body]) => ({
    number,title,html_url:issueUrl(number),state:status === 'Closed' ? 'closed' : 'open',
    updated_at:updatedAt,closed_at:status === 'Closed' ? updatedAt : null,state_reason:status === 'Closed' ? 'completed' : null,
    ...(legacy ? {} : {body})
  }))];
  return buildSnapshot({repositoryUrl,fetchedAt,issuePages,pullPages:[[]],planning});
}
