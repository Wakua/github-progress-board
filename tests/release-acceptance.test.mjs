import test from 'node:test';
import assert from 'node:assert/strict';
import { githubPlan } from '../dist/github-planning.mjs';
import { parseSnapshotImport } from '../dist/github-snapshot.mjs';
import { issueAcceptanceRecord, releaseLifecycle } from '../dist/release-lifecycle.mjs';
import { releaseAcceptance } from '../dist/release-acceptance.mjs';
import { releaseTaskCounts } from '../dist/release-task-counts.mjs';
import { releaseAcceptanceSnapshot, releaseUrl } from './release-acceptance-fixture.mjs';
import { repositoryUrl } from './gantt-fixture.mjs';

function acceptance(snapshot, tag) {
  const plan = githubPlan(snapshot);
  const published = plan.releases.map(releaseLifecycle).find(value => value.published?.tag === tag)?.published;
  const {requirements, unfetched} = releaseAcceptance(plan.issues, published, snapshot.repositoryUrl);
  return {numbers:requirements.map(issue=>issue.number), unfetched};
}

test('受入行に対応する公開版は独立した1行だけ読み、本文の別版や例を使わない', () => {
  const marker = '受入: 確認待ち';
  const url = releaseUrl('v0.10.0');
  const record = '公開版: ' + url;
  assert.deepEqual(issueAcceptanceRecord(marker+'\r\n'+record+'\n説明 '+releaseUrl('v0.9.0'),repositoryUrl),
    {acceptancePending:true,acceptanceReleaseUrl:url});
  for (const body of [
    marker+'\n\n参照 '+url, marker+'\n\n> '+record, marker+'\n\n~~~\n'+record+'\n~~~',
    marker+'\n\n<!--\n'+record+'\n-->', marker+'\n'+record+'\n公開版: '+releaseUrl('v0.9.0'),
    marker+'\n公開版: https://github.com/example/other/releases/tag/v0.10.0',
    marker+'\n公開版: '+url+'#notes', marker+'\n受入: 済\n'+record, record
  ]) assert.equal(issueAcceptanceRecord(body,repositoryUrl).acceptanceReleaseUrl,null,body);
});

test('親の集約要求とClosedの単独要求で2件。同版の子に重複記録があっても親を一度だけ数え、再取得で要求を一覧から外す', () => {
  const snapshot = releaseAcceptanceSnapshot();
  assert.deepEqual(acceptance(snapshot,'v0.11.0'),{numbers:[200,210],unfetched:false});
  assert.deepEqual(acceptance(releaseAcceptanceSnapshot({refreshed:true}),'v0.11.0'),{numbers:[200],unfetched:false});
  assert.deepEqual(acceptance(snapshot,'v0.10.0'),{numbers:[58,173,240],unfetched:false});
  assert.deepEqual(acceptance(snapshot,'v0.12.0'),{numbers:[600],unfetched:false});
  assert.deepEqual(acceptance(snapshot,'v0.13.0'),{numbers:[],unfetched:false});
});

test('目標に受入記録がなく、その配下の要求に集約した場合は、その要求のIssueを一度だけ数える', () => {
  const snapshot=releaseAcceptanceSnapshot();
  const parent=snapshot.items.find(issue=>issue.number===200);
  parent.acceptancePending=false;
  parent.acceptanceReleaseUrl=null;
  const child=snapshot.planning.issues.find(issue=>issue.number===202);
  child.parent={number:201,url:snapshot.items.find(issue=>issue.number===201).url};
  snapshot.planning.issues.find(issue=>issue.number===201).childCount=1;
  const grandchild=snapshot.items.find(issue=>issue.number===202);
  grandchild.acceptancePending=true;
  grandchild.acceptanceReleaseUrl=releaseUrl('v0.11.0');
  assert.deepEqual(acceptance(snapshot,'v0.11.0'),{numbers:[201,210],unfetched:false});
});

test('要求は作業の所属と異なる公開版に数え、作業の完了件数は元の所属で数える', () => {
  const snapshot=releaseAcceptanceSnapshot();
  const existing=snapshot.items.find(issue=>issue.number===211);
  snapshot.items.push({...existing, number:299, url:existing.url.replace(/211$/,'299')});
  snapshot.planning.issues.push({...snapshot.planning.issues.find(issue=>issue.number===211),number:299,milestoneNumber:5});
  assert.deepEqual(acceptance(snapshot,'v0.9.0'),{numbers:[211,299],unfetched:false});
  assert.deepEqual(acceptance(snapshot,'v0.11.0'),{numbers:[200,210],unfetched:false});
  const plan=githubPlan(snapshot);
  assert.deepEqual(releaseTaskCounts(plan.releases.find(release=>release.number===5).tasks).done.map(task=>task.number),[299]);
  assert.ok(releaseTaskCounts(plan.releases.find(release=>release.number===1).tasks).done.some(task=>task.number===211));
});

test('旧snapshotは所属やClosedから対象版を補わず、新旧混在でも取得済みの件数を残す', () => {
  assert.deepEqual(acceptance(releaseAcceptanceSnapshot({legacy:true}),'v0.10.0'),{numbers:[],unfetched:true});
  const snapshot=releaseAcceptanceSnapshot();
  const legacy=snapshot.items.find(issue=>issue.number===173);
  delete legacy.acceptanceReleaseUrl;
  assert.deepEqual(acceptance(snapshot,'v0.10.0'),{numbers:[58,240],unfetched:true});
});

test('取込snapshotに公開版のnullだけがあるときも、本文の受入待ちは未取得になる', () => {
  const snapshot = releaseAcceptanceSnapshot();
  const issue = snapshot.items.find(item=>item.number===600);
  delete issue.acceptancePending;
  issue.acceptanceReleaseUrl = null;
  const [imported] = parseSnapshotImport(JSON.stringify(snapshot));
  assert.deepEqual(acceptance(imported,'v0.12.0'),{numbers:[],unfetched:true});
});
