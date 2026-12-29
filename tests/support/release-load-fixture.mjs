import {fixture} from './release-schedule-fixture.mjs';

export async function loadFixture(t) {
  const f=await fixture(t);
  const {origin,ids,scope:{planId,version,candidateBuild,revision}}=f;
  const query=new URLSearchParams({planId,version,candidateBuild,revision});
  async function call(endpoint,change) {
    const res=await fetch(origin+'/api/testing/release-'+endpoint+'?'+query,{
      method:change?'PUT':'GET',headers:{Origin:origin,'Content-Type':'application/json','X-Test-Client':'1'},
      body:change?JSON.stringify(change):undefined});
    if (!res.ok) throw Error('fixture '+res.status);
    return res.json();
  }
  const schedule=await call('schedule');
  for (const row of schedule.items) {
    const {key,revision,stage,caseId}=row;
    const assignee=stage==='publish' || caseId==='TC-3'?null:stage==='retest'?'森':'青木';
    const at=stage==='publish'?'2027-02-10T16:00':caseId==='TC-1'||caseId==='TC-3'?null:
      caseId?'2027-02-10T12:00':stage==='fix'?'2027-02-09T11:00':'2027-02-09T16:00';
    await call('schedule',{key,revision,assignee,at});
  }
  const load=await call('load');
  const tasks=load.tasks.map(({key,stage,reportId,caseId})=>({key,
    points:stage==='fix'?(reportId===ids[0]?2:1):caseId==='TC-1'?1:caseId==='TC-2'?0.5:null}));
  await call('load',{revision:load.revision,tasks,people:[
    {name:'青木',role:'開発',available:4,other:2},
    {name:'森',role:'テスト',available:3,other:0.5}
  ]});
  return {...f,call};
}
