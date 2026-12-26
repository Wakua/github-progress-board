import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startStatusGanttReview } from './status-gantt-review-server.mjs';

test('ガントの確認用サーバーは模擬の接続設定と保存先を引き継がない',async ()=>{
  const unrelated=mkdtempSync(join(tmpdir(),'status-gantt-qa-mock-environment-'));
  const marker=join(unrelated,'reports.sqlite');
  writeFileSync(marker,'ガント確認用の番兵');
  const simulated={
    BUG_REPORTING_DATA_DIR:unrelated,
    BUG_REPORTING_GITHUB_REPO:'invalid fixture',
    TEST_BUG_REPOSITORY:'invalid fixture',
    TEST_MANAGEMENT_DATA_DIR:join(unrelated,'tests'),
    DECISION_TABLE_DATA_DIR:join(unrelated,'decisions')
  };
  const previous=Object.fromEntries(Object.keys(simulated).map(key=>[key,process.env[key]]));
  Object.assign(process.env,simulated);
  let review;
  try{
    review=await startStatusGanttReview();
    try{
      assert.notEqual(review.directory,unrelated);
      assert.deepEqual(readdirSync(review.directory),[]);
      assert.equal(review.server.bugStore,undefined);
      assert.equal(review.server.bugWorker,undefined);
      const cases=await fetch(review.base+'/api/testing/cases',{headers:{'x-test-client':'1'}});
      assert.equal(cases.status,200);
      await cases.json();
      assert.ok(existsSync(join(review.directory,'tests')));
    }finally{
      await new Promise(resolve=>review.server.close(resolve));
    }
    assert.equal(existsSync(review.directory),false);
    assert.deepEqual(readdirSync(unrelated),['reports.sqlite']);
    assert.equal(readFileSync(marker,'utf8'),'ガント確認用の番兵');
  }finally{
    for(const [key,value] of Object.entries(previous)){
      if(value===undefined)delete process.env[key];
      else process.env[key]=value;
    }
    rmSync(unrelated,{recursive:true,force:true});
  }
});
