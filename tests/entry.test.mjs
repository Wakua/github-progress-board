import assert from 'node:assert/strict';
import test from 'node:test';
import { matchingPlans } from '../dist/entry-tests.mjs';

test('関連Issueが一致する全計画を選び、別リポジトリ・別番号・未入力は除く',()=>{
  const url='https://github.com/example/repo/issues/5';
  const plans=[url, url.toUpperCase()+'/',url+'1',url.replace('repo','other'),'',null].map(issue=>({issue}));
  assert.deepEqual(matchingPlans(plans,url),plans.slice(0,2));
  assert.deepEqual(matchingPlans(plans,''),[]);
});
