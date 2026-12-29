import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createProgressServer} from '../../server.mjs';
import {TestStore} from '../../server/test-store.mjs';
import {BugStore} from '../../server/bug-store.mjs';
import {planScope} from '../../server/test-release-scope.mjs';
import {proposal,save,seedCase} from './test-plan-fixture.mjs';

export async function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(),'release-schedule-'));
  const testDataDir = path.join(dir,'tests'), dataDir = path.join(dir,'bugs');
  const store = new TestStore(testDataDir);
  const reports = new BugStore(dataDir,{initialize:true});
  let server;
  t.after(async()=>{
    if (server?.listening) { server.close(); await server.bugClosed; }
    if (reports.db.isOpen) reports.close();
    store.close();
    rmSync(dir,{recursive:true,force:true});
  });
  const actor = reports.sharedActor();
  const ids = ['保存後に元の時刻に戻る','変更履歴が空になる'].map(body=>
    reports.createReport(actor,{requestId:randomUUID(),reportedVersion:'1.4.0',body,uploadIds:[]}).id);
  reports.close();
  const cases = ['予約の保存','変更履歴','取消'].map(title=>seedCase(store,title));
  const draft = save(store,{...proposal(store,cases),assignees:{'TC-1':'計画の担当'}});
  let p = save(store,{...draft,state:'In Progress'});
  const units = p.results.map(({caseId,envId})=>({caseId,envId}));
  function failure(unit,index) {
    const fields = {planId:p.id,revision:p.revision,requestId:randomUUID(),...unit,
      performer:'実施した担当',build:'rc1',actual:'保存値が異なる'};
    if (p.results.find(r=>r.caseId===unit.caseId).status === 'Not Run') {
      p = store.recordFailure(fields);
    } else {
      p = store.setRetest({...fields,required:true});
      p = store.recordRetest({...fields,status:'Failed',requestId:randomUUID(),revision:p.revision});
    }
    store.db.prepare('INSERT INTO plan_bug_links VALUES(?,?,?,?)')
      .run(p.history[0].id,ids[index],'example/fiction',100+index);
  }
  failure(units[0],0);
  failure(units[0],1);
  failure(units[1],0);
  function select(candidateBuild='rc1',required=units) {
    return planScope(store.db,1,{...planScope(store.db,1),candidateBuild,units:required});
  }
  const scope = select();
  server = createProgressServer({dataDir,testDataDir,repositories:[],statusGantt:null,
    githubRepository:null,testBugRepository:null});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin = 'http://127.0.0.1:'+server.address().port;
  return {origin,store,bugs:server.bugStore,units,ids,scope,select};
}
