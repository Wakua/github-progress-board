import {randomUUID} from 'node:crypto';
import {loadFixture} from './release-load-fixture.mjs';

export async function scenarioFixture(t) {
  const f = await loadFixture(t);
  const {call,ids,store,bugs} = f;
  const actor = bugs.sharedActor();
  for (const [i,id] of ids.entries()) {
    const revision = bugs.getReport(actor,id).revision;
    bugs.changeRank(actor,id,{requestId:randomUUID(),name:'進行担当',revision,rank:i?'B':'A'});
  }
  for (const row of (await call('schedule')).items) {
    if (row.stage==='retest' || row.stage==='provide' && row.reportId===ids[1]) {
      const at = row.stage==='provide'?'14:30':({'TC-1':'17:30','TC-2':'12:00','TC-3':'15:00'})[row.caseId];
      await call('schedule',{key:row.key,revision:row.revision,at:'2027-02-10T'+at,
        assignee:row.stage==='provide'?'青木':'森'});
    }
  }
  const {tasks,revision} = await call('load');
  await call('load',{revision,tasks:tasks.map(({key,points})=>({key,points:points??0.5})),
    people:[
      {name:'青木',role:'開発',available:6,other:1},
      {name:'森',role:'テスト',available:2,other:1},
      {name:'秋山',role:'テスト',available:3,other:1},
      {name:'上野',role:'兼任',available:null,other:0}
    ]});
  const snapshot = async()=>({schedule:await call('schedule'),load:await call('load'),
    plans:store.loadPlans(),reports:ids.map(id=>bugs.getReport(actor,id))});
  return {...f,snapshot};
}
