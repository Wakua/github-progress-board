import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {BugStore,digest} from '../server/bug-store.mjs';
import {GitHubClient,GitHubFailure,parseBugRepository,parseResponse} from '../server/bug-github-client.mjs';
import {GitHubWorker,labelFallbackLimit,retryTime} from '../server/bug-github-worker.mjs';
import {createProgressServer} from '../server.mjs';
const approvedRepository='qa-fixture/booking-reports';

const url=(number,repository=approvedRepository)=>'https://github.com/'+repository+'/issues/'+number;
const label={id:7,name:'UI',color:'336699'};
function fake(repository=approvedRepository,now=()=>0) {
  return {repository,now,lag:0,posts:[],reads:[],issues:[],labels:[label],
    async createIssue(title,body){const issue={number:this.issues.length+101,html_url:url(this.issues.length+101,this.repository),title,body,labels:this.labels,at:this.now()};this.posts.push({title,body});this.issues.push(issue);return issue;},
    async getIssue(number){this.reads.push(number);const issue=this.issues.find(issue=>issue.number===number);if(!issue)throw new GitHubFailure('見つかりません。',{status:404});return{...issue,labels:this.labels};},
    async findIssues(marker){return this.issues.filter(issue=>issue.body.startsWith(marker+'\n')&&this.now()-(issue.at??-Infinity)>=this.lag);},
    lists:0,notListed:new Set(),
    async listIssues(){this.lists++;return new Map(this.issues.filter(issue=>!this.notListed.has(issue.number)).map(issue=>[issue.number,{...issue,labels:this.labels}]));}
  };
}
function fixture(t,{enabled=true}={}) {
  const dir=mkdtempSync(path.join(tmpdir(),'progress-bug-github-'));const store=new BugStore(dir,{initialize:true});
  for(const [id,role]of [['a','tester'],['b','tester'],['admin','admin']])store.createUser(id,id,role);
  const keys=Object.fromEntries(['a','b','admin'].map(id=>[id,store.issueKey(id)]));
  const actors=Object.fromEntries(Object.entries(keys).map(([id,key])=>[id,store.actorForKey(key.secret)]));
  let clock=100000;const client=fake(approvedRepository,()=>clock);
  const worker=enabled?new GitHubWorker(store,client,{clock:()=>clock}):null;
  t.after(async()=>{await (store.githubWorker||worker)?.stop();store.close();const relative=path.relative(tmpdir(),dir);assert.ok(relative&&!relative.startsWith('..'));rmSync(dir,{recursive:true,force:true});});
  const report=(id='a',body='バグ報告')=>store.createReport(actors[id],{body,reportedVersion:'test',requestId:crypto.randomUUID(),uploadIds:[]});
  return{dir,store,keys,actors,client,worker,report,setClock:value=>{clock=value;}};
}
test('gh response parsing includes rate headers and rejects malformed success bodies',()=>{
  const parsed=parseResponse('HTTP/2.0 429 Too Many Requests\r\nRetry-After: 120\r\nX-RateLimit-Remaining: 0\r\n\r\n{"message":"limited"}');
  assert.equal(parsed.status,429);assert.equal(parsed.headers['retry-after'],'120');
  assert.throws(()=>parseResponse('HTTP/2.0 201 Created\nContent-Type: application/json\n\nnot JSON'),error=>error.uncertain&&error.status===201);
});
test('GitHub client permits only the chosen repository and creation/read routes',async()=>{
  const calls=[];const client=new GitHubClient(approvedRepository,{run:async(args,input)=>{
    calls.push({args,input});return{status:201,headers:{},data:{number:42,html_url:url(42),body:'body',labels:[]}};
  }});
  await client.createIssue('title','body');
  assert.deepEqual(JSON.parse(calls[0].input),{title:'title',body:'body'});
  assert.ok(calls[0].args.includes('--input'));assert.ok(calls[0].args.includes('repos/'+approvedRepository+'/issues'));
  assert.equal(calls[0].args.includes('--verbose'),false);
  assert.throws(()=>new GitHubClient(''));
  for(const invalid of ['owner','../repo','owner/repo/issues','owner/repo?token=x','https://user:secret@github.com/owner/repo']) assert.throws(()=>new GitHubClient(invalid));
  assert.equal(new GitHubClient('qa-fixture/another').repository,'qa-fixture/another');
  for(const [method,route]of [['PATCH','issues/42'],['POST','issues/42/comments'],['PUT','issues/42/labels'],['GET','../../../user']])await assert.rejects(client.request(method,route),/許可/);
  assert.equal(calls.length,1);
});
test('GitHub client marks server failures as uncertain and permission failures as definite',async()=>{
  for(const status of [403,503]) {
    const client=new GitHubClient(approvedRepository,{run:async()=>({status,headers:{},data:{message:'failed'}})});
    await assert.rejects(client.createIssue('x','x'),error=>error.status===status&&error.uncertain===(status===503));
  }
});
test('reconciliation reads all pages, excludes PRs, and matches only the generated first-line marker',async()=>{
  const marker='<!-- marker -->';let pages=0;
  const client=new GitHubClient(approvedRepository,{run:async args=>{
    pages++;return{status:200,headers:{},data:pages===1?
      Array.from({length:100},(_,index)=>({number:index+1,html_url:url(index+1),body:index===0?'content\n'+marker+'\n':''})):
      [{number:101,html_url:url(101),body:marker+'\ncorrect'},{number:102,html_url:url(102),body:marker+'\nPR',pull_request:{}}]};
  }});
  assert.equal((await client.findIssues(marker))[0].number,101);assert.equal(pages,2);
});
test('failed or incomplete reads do not establish a zero-candidate reconciliation',async()=>{
  let page=0;const client=new GitHubClient(approvedRepository,{run:async()=>{page++;if(page===2)throw new GitHubFailure('途中で失敗しました。');return{status:200,headers:{},data:Array.from({length:100},(_,index)=>({number:index+1,html_url:url(index+1),body:''}))};}});
  await assert.rejects(client.findIssues('marker'));
});
test('issue lookup reads newest first, stops at issues older than the report, and counts a repeated issue once',async()=>{
  const marker='<!-- marker -->',calls=[],base=Date.parse('2026-10-01T12:00:00Z');
  const issue=(number,minutesAgo,body='')=>({number,html_url:url(number),body,created_at:new Date(base-minutesAgo*60000).toISOString()});
  const old=new GitHubClient(approvedRepository,{run:async args=>{
    calls.push(args.at(-1));const page=Number(/&page=(\d+)$/.exec(args.at(-1))[1]);
    return{status:200,headers:{},data:Array.from({length:100},(_,index)=>issue(10000-(page-1)*100-index,(page-1)*1000+index*10,index===3?marker+'\n':''))};
  }});
  const found=await old.findIssues(marker,{createdAfter:new Date(base-60*60000).toISOString()});
  assert.match(calls[0],/sort=created&direction=desc&/);
  assert.equal(calls.length,1);assert.deepEqual(found.map(item=>item.number),[9997]);
  let pages=0;const shifted=new GitHubClient(approvedRepository,{run:async()=>{
    pages++;return{status:200,headers:{},data:pages===1?Array.from({length:100},(_,index)=>issue(500-index,index,index===99?marker+'\n':'')):[issue(401,100,marker+'\n')]};
  }});
  assert.deepEqual((await shifted.findIssues(marker)).map(item=>item.number),[401]);assert.equal(pages,2);
});
test('right after a lost creation, neither reconciliation nor retry can create a second issue',async t=>{
  const fx=fixture(t);fx.client.lag=8000;const original=fx.client.createIssue.bind(fx.client);
  fx.client.createIssue=async(...args)=>{await original(...args);throw new GitHubFailure('応答欠落',{uncertain:true});};
  const report=fx.report();await fx.worker.processOne();
  assert.equal(fx.store.registration(report.id).state,'unknown');assert.equal(fx.client.posts.length,1);
  fx.setClock(101100);await fx.worker.reconcile(fx.actors.admin,report.id);
  const early=fx.store.registration(report.id);
  assert.deepEqual(early.candidates,[]);assert.equal(early.holdUntil,160000);
  await assert.rejects(fx.worker.retryUnknown(fx.actors.admin,report.id,{confirmNoIssue:true,revision:early.revision}),error=>error.status===409&&/直後/.test(error.message));
  assert.equal(fx.store.registration(report.id).state,'unknown');
  fx.setClock(160000);await fx.worker.reconcile(fx.actors.admin,report.id);
  assert.equal(fx.store.registration(report.id).state,'registered');assert.equal(fx.client.posts.length,1);
});
test('a zero-candidate check releases a retry only when it started a full settle period after the attempt',async t=>{
  const fx=fixture(t);fx.client.lag=Infinity;fx.client.createIssue=async()=>{throw new GitHubFailure('不明',{uncertain:true});};
  const report=fx.report();await fx.worker.processOne();
  for(const [time,released] of [[159999,false],[160000,true]]) {
    fx.setClock(time);await fx.worker.reconcile(fx.actors.admin,report.id);
    const checked=fx.store.registration(report.id),retry=fx.worker.retryUnknown(fx.actors.admin,report.id,{confirmNoIssue:true,revision:checked.revision});
    if(released)await retry;else await assert.rejects(retry,error=>error.status===409);
  }
  assert.equal(fx.store.registration(report.id).state,'pending');
});
test('the settle period counts from the creation request, not from the start of a slow lookup',async t=>{
  const fx=fixture(t);fx.client.lag=8000;
  const find=fx.client.findIssues.bind(fx.client),create=fx.client.createIssue.bind(fx.client);
  let slow=true;
  fx.client.findIssues=async(...args)=>{if(slow){slow=false;fx.setClock(155000);}return find(...args);};
  fx.client.createIssue=async(...args)=>{await create(...args);throw new GitHubFailure('応答欠落',{uncertain:true});};
  const report=fx.report();await fx.worker.processOne();
  fx.setClock(160000);await fx.worker.reconcile(fx.actors.admin,report.id);
  const early=fx.store.registration(report.id);
  assert.deepEqual(early.candidates,[]);assert.equal(early.holdUntil,215000);
  await assert.rejects(fx.worker.retryUnknown(fx.actors.admin,report.id,{confirmNoIssue:true,revision:early.revision}),error=>error.status===409);
  assert.equal(fx.client.posts.length,1);
  fx.setClock(215000);await fx.worker.reconcile(fx.actors.admin,report.id);
  assert.equal(fx.store.registration(report.id).state,'registered');assert.equal(fx.client.posts.length,1);
});
test('registering after a restore to an older backup links the existing issue instead of creating another',async t=>{
  const fx=fixture(t);const report=fx.report();await fx.worker.processOne();
  const registered=fx.store.registration(report.id);assert.equal(registered.state,'registered');
  const restore=repository=>fx.store.db.prepare("UPDATE registration_queue SET state='pending',repository=?,issue_number=NULL,issue_url=NULL,attempts=0,attempted_at=NULL,label_state='unfetched',labels=NULL,labels_at=NULL,revision=1 WHERE report_id=?").run(repository,report.id);
  restore(fx.client.repository);fx.setClock(900000);await fx.worker.serialize(()=>fx.worker.processOne());
  assert.equal(fx.client.posts.length,1);assert.equal(fx.store.registration(report.id).state,'registered');assert.equal(fx.store.registration(report.id).number,registered.number);
  restore(null);await fx.worker.register(fx.actors.admin,report.id);await fx.worker.serialize(()=>fx.worker.processOne());
  assert.equal(fx.client.posts.length,1);assert.equal(fx.store.registration(report.id).number,registered.number);
});
test('復元直後に一覧に載っていない報告は再探索で関連付け、新しい報告は先に登録する',async t=>{
  const fx=fixture(t),report=fx.report();
  fx.client.lag=8100; // #16で観測した一覧への反映の遅れ。
  await fx.worker.processOne();
  const saved=fx.store.registration(report.id);
  await fx.worker.stop();
  // 送信前のバックアップには作成要求の時刻もIssue番号もない。
  fx.store.db.prepare("UPDATE registration_queue SET state='pending',attempted_at=NULL,attempts=0,issue_number=NULL,issue_url=NULL WHERE report_id=?").run(report.id);
  let time=101300;
  fx.client.now=()=>time;
  const worker=new GitHubWorker(fx.store,fx.client,{clock:()=>time});
  await worker.processOne();
  assert.equal(fx.store.registration(report.id).retryAt,161300);
  // 先に組まれた再探索のタイマーで、新着の送信まで60秒待つことを防ぐ。
  t.mock.timers.enable({apis:['setTimeout']});
  worker.wakeIfPending();
  const fresh=fx.report();worker.wake();
  time+=500;t.mock.timers.tick(500);worker.wake();
  time+=500;t.mock.timers.tick(500);await worker.serialize(()=>{});
  assert.equal(fx.store.registration(fresh.id).number,102);
  time=161300;t.mock.timers.tick(59000);await worker.serialize(()=>{});
  assert.equal(fx.store.registration(report.id).number,saved.number);
  assert.equal(fx.client.posts.length,2);
});
test('再探索の待機中に停止しても、再起動後の元の予定で未作成の報告を1件だけ登録する',async t=>{
  const fx=fixture(t),report=fx.report();
  await fx.worker.stop();
  let time=100000;
  const start=()=>new GitHubWorker(fx.store,fx.client,{clock:()=>time});
  const first=start();await first.processOne();first.wakeIfPending();await first.stop();
  time=159999;
  const second=start();await second.processOne();
  assert.equal(fx.client.posts.length,0);
  time=160000;await second.processOne();
  assert.equal(fx.store.registration(report.id).number,101);
  assert.equal(fx.store.registration(report.id).retryAt,0);
  assert.equal(fx.client.posts.length,1);
});
for(const manual of [false,true])test((manual?'手動再試行':'起動時の再探索')+'の予定を過ぎてから復元しても、元の保存先で作成したIssueの反映を待つ',async t=>{
  const fx=fixture(t),report=fx.report();
  fx.client.lag=8100;
  await fx.worker.stop();
  let time=100000;
  fx.client.now=()=>time;
  const start=()=>new GitHubWorker(fx.store,fx.client,{clock:()=>time});
  if(manual){
    // 応答が途絶えた後、照合して該当なしを確認し、手動で再試行した状態から始める。
    fx.store.db.prepare("UPDATE registration_queue SET state='unknown',attempted_at=? WHERE report_id=?").run(time-60000,report.id);
  }
  const source=start();
  if(manual){
    await source.reconcile(fx.actors.admin,report.id);
    await source.retryUnknown(fx.actors.admin,report.id,{confirmNoIssue:true,revision:fx.store.registration(report.id).revision});
  }else{
    time=101000;await source.processOne();
  }
  assert.equal(fx.store.registration(report.id).retryAt,160000);
  // バックアップには予定だけがあり、元の保存先では予定どおり1件作成した。
  fx.store.db.exec('CREATE TEMP TABLE saved_queue AS SELECT * FROM registration_queue');
  time=160000;await source.processOne();await source.stop();
  assert.equal(fx.store.registration(report.id).number,101);
  fx.store.db.exec('DELETE FROM registration_queue; INSERT INTO registration_queue SELECT * FROM saved_queue');
  time=162000;const restored=start();
  time=163000;await restored.processOne();
  assert.equal(fx.client.posts.length,1);
  assert.equal(fx.store.registration(report.id).retryAt,222000);
  time=222000;await restored.processOne();
  assert.equal(fx.store.registration(report.id).number,101);
  assert.equal(fx.client.posts.length,1);
});
test('再試行の受付後に元の作成が完了しても、再起動を挟んで同じIssueに関連付ける',async t=>{
  const fx=fixture(t),report=fx.report(),create=fx.client.createIssue.bind(fx.client);
  let pending;
  fx.client.createIssue=async(...args)=>{pending=args;throw new GitHubFailure('応答途絶',{uncertain:true});};
  await fx.worker.processOne();fx.client.createIssue=create;
  fx.setClock(160000);await fx.worker.reconcile(fx.actors.admin,report.id);
  const checked=fx.store.registration(report.id);
  await fx.worker.retryUnknown(fx.actors.admin,report.id,{confirmNoIssue:true,revision:checked.revision});
  fx.setClock(161000);await fx.worker.register(fx.actors.admin,report.id);
  await fx.worker.processOne();assert.equal(fx.client.posts.length,0);
  fx.setClock(165000);await create(...pending);
  await fx.worker.stop();let time=219999;
  const worker=new GitHubWorker(fx.store,fx.client,{clock:()=>time});
  await worker.processOne();assert.equal(fx.store.registration(report.id).state,'pending');
  time=220000;await worker.processOne();
  assert.equal(fx.store.registration(report.id).number,101);
  assert.equal(fx.client.posts.length,1);
});
test('再試行予定の探索で通信が途切れたら作成せず、登録をやり直すと既存のIssueを見つける',async t=>{
  const fx=fixture(t),report=fx.report(),find=fx.client.findIssues.bind(fx.client);
  await fx.worker.stop();
  let time=100000;
  const worker=new GitHubWorker(fx.store,fx.client,{clock:()=>time});
  await worker.processOne();
  fx.client.findIssues=async()=>{throw new GitHubFailure('一覧の取得失敗',{status:503});};
  time=160000;await worker.processOne();
  assert.equal(fx.store.registration(report.id).state,'failed');
  assert.equal(fx.client.posts.length,0);
  fx.client.findIssues=find;
  fx.client.issues.push({number:201,html_url:url(201),body:worker.marker(report.id)+'\n',labels:[]});
  await worker.register(fx.actors.admin,report.id);await worker.processOne();
  assert.equal(fx.store.registration(report.id).number,201);
  assert.equal(fx.client.posts.length,0);
});
test('several issues with the same identifier stop registration for a manual check',async t=>{
  const fx=fixture(t);const report=fx.report();
  // 再探索で候補が複数見つかったら、自動で再試行する予定を残さない。
  fx.store.db.prepare('UPDATE registration_queue SET retry_at=100000 WHERE report_id=?').run(report.id);
  fx.client.issues=[201,202].map(number=>({number,html_url:url(number),body:fx.worker.marker(report.id)+'\n',labels:[]}));
  await fx.worker.processOne();
  const row=fx.store.registration(report.id);
  assert.equal(row.state,'unknown');assert.deepEqual(row.candidates.map(item=>item.number),[201,202]);assert.equal(fx.client.posts.length,0);
  assert.equal(row.retryAt,0);
  await assert.rejects(fx.worker.retryUnknown(fx.actors.admin,report.id,{confirmNoIssue:true,revision:row.revision}),error=>error.status===409);
});
test('a failed lookup never reaches creation and does not mark the result unknown',async t=>{
  const fx=fixture(t);const find=fx.client.findIssues.bind(fx.client);
  const report=fx.report(),limited=fx.report();
  fx.client.findIssues=async()=>{throw new GitHubFailure('GitHubの処理を完了できませんでした。',{status:503});};
  await fx.worker.processOne();
  assert.equal(fx.store.registration(report.id).state,'failed');assert.equal(fx.client.posts.length,0);
  fx.client.findIssues=async()=>{throw new GitHubFailure('利用制限',{status:429,headers:{'retry-after':'120'}});};
  await fx.worker.processOne();
  assert.equal(fx.store.registration(limited.id).state,'pending');assert.equal(fx.store.registration(limited.id).retryAt,220000);assert.equal(fx.client.posts.length,0);
  fx.client.findIssues=find;fx.setClock(220001);
  await fx.worker.register(fx.actors.admin,report.id);await fx.worker.serialize(()=>fx.worker.processOne());await fx.worker.serialize(()=>fx.worker.processOne());
  assert.equal(fx.client.posts.length,2);
});
test('creation is serialized, linked durably, and tags are fetched without changing the report',async t=>{
  const fx=fixture(t);const report=fx.report();const before=fx.store.getReport(fx.actors.a,report.id);
  await Promise.all([fx.worker.serialize(()=>fx.worker.processOne()),fx.worker.serialize(()=>fx.worker.processOne())]);
  const after=fx.store.getReport(fx.actors.a,report.id);
  assert.equal(fx.client.posts.length,1);assert.equal(after.github.state,'registered');assert.equal(after.github.number,101);
  assert.deepEqual(after.github.tags.labels,[label]);
  for(const key of ['body','reportedVersion','revision','status','createdAt','updatedAt','attachments'])assert.deepEqual(after[key],before[key]);
});
test('connection-time backlog stays unbound until an administrator selects it',async t=>{
  const fx=fixture(t,{enabled:false});const report=fx.report();
  const worker=new GitHubWorker(fx.store,fx.client);
  await worker.processOne();assert.equal(fx.client.posts.length,0);
  await assert.rejects(worker.register(fx.actors.a,report.id),error=>error.status===403);
  await worker.register(fx.actors.admin,report.id);await worker.serialize(()=>worker.processOne());
  assert.equal(fx.client.posts.length,1);
});
test('a lost creation reply is reconciled to the existing issue without another POST',async t=>{
  const fx=fixture(t);const original=fx.client.createIssue.bind(fx.client);
  fx.client.createIssue=async(...args)=>{await original(...args);throw new GitHubFailure('応答欠落',{uncertain:true});};
  const report=fx.report();await fx.worker.processOne();assert.equal(fx.store.registration(report.id).state,'unknown');
  await fx.worker.processOne();await assert.rejects(fx.worker.register(fx.actors.admin,report.id),error=>error.status===409);
  await fx.worker.reconcile(fx.actors.admin,report.id);
  assert.equal(fx.client.posts.length,1);assert.equal(fx.store.registration(report.id).state,'registered');
});
test('uncertain network or server failures never automatically create again',async t=>{
  const fx=fixture(t);fx.client.createIssue=async()=>{fx.client.posts.push({});throw new GitHubFailure('通信失敗',{status:503,uncertain:true});};
  const report=fx.report();await fx.worker.processOne();await fx.worker.processOne();
  assert.equal(fx.store.registration(report.id).state,'unknown');assert.equal(fx.client.posts.length,1);assert.equal(fx.store.getReport(fx.actors.a,report.id).body,'バグ報告');
});
test('restart changes an in-flight creation to unknown and keeps its namespace',async t=>{
  const fx=fixture(t);const report=fx.report();const marker=fx.worker.marker(report.id);
  fx.store.db.prepare("UPDATE registration_queue SET state='creating' WHERE report_id=?").run(report.id);
  await fx.worker.stop();const worker=new GitHubWorker(fx.store,fx.client);
  assert.equal(fx.store.registration(report.id).state,'unknown');assert.equal(worker.marker(report.id),marker);
  await worker.processOne();assert.equal(fx.client.posts.length,0);
});
test('one worker owns the store while it is running',t=>{
  const fx=fixture(t);assert.throws(()=>new GitHubWorker(fx.store,fx.client),/実行中/);
});
test('association commit failure is recovered from the created issue',async t=>{
  const fx=fixture(t);const report=fx.report();
  fx.store.db.exec("CREATE TRIGGER fail_link BEFORE UPDATE ON registration_queue WHEN NEW.state='registered' BEGIN SELECT RAISE(ABORT,'write failed'); END");
  await fx.worker.processOne();assert.equal(fx.store.registration(report.id).state,'unknown');assert.equal(fx.client.posts.length,1);
  fx.store.db.exec('DROP TRIGGER fail_link');await fx.worker.reconcile(fx.actors.admin,report.id);
  assert.equal(fx.store.registration(report.id).state,'registered');assert.equal(fx.client.posts.length,1);
});
test('permission failure stays visible and only an administrator can retry',async t=>{
  const fx=fixture(t);const create=fx.client.createIssue.bind(fx.client);fx.client.createIssue=async()=>{throw new GitHubFailure('権限不足',{status:403});};
  const report=fx.report();await fx.worker.processOne();assert.equal(fx.store.registration(report.id).state,'failed');
  await assert.rejects(fx.worker.register(fx.actors.b,report.id),error=>error.status===403);
  fx.client.createIssue=create;await fx.worker.register(fx.actors.admin,report.id);await fx.worker.serialize(()=>fx.worker.processOne());
  assert.equal(fx.store.registration(report.id).state,'registered');
});
test('rate limits persist a shared cooldown and prevent every report from retrying early',async t=>{
  const fx=fixture(t);const original=fx.client.createIssue.bind(fx.client);let attempts=0;
  fx.client.createIssue=async(...args)=>{attempts++;if(attempts===1)throw new GitHubFailure('利用制限',{status:429,headers:{'retry-after':'120'}});return original(...args);};
  const first=fx.report(),second=fx.report();await fx.worker.processOne();await fx.worker.processOne();
  assert.equal(attempts,1);assert.equal(fx.store.registration(first.id).retryAt,220000);
  await assert.rejects(fx.worker.register(fx.actors.admin,second.id),error=>error.status===429);
  fx.setClock(220001);await fx.worker.processOne();await fx.worker.processOne();assert.equal(attempts,3);
});
test('retry time observes remaining/reset headers and backs off on secondary limits',()=>{
  assert.equal(retryTime({status:403,headers:{'x-ratelimit-remaining':'0','x-ratelimit-reset':'500'}},100000),500000);
  assert.equal(retryTime({status:403,headers:{'rate-limited':'true'}},100000,2),220000);
  assert.equal(retryTime({status:403,headers:{}},100000),0);
});
test('zero candidates require a fresh matching revision and explicit administrator acknowledgement',async t=>{
  const fx=fixture(t);fx.client.createIssue=async()=>{throw new GitHubFailure('不明',{uncertain:true});};
  const report=fx.report();await fx.worker.processOne();fx.setClock(160000);await fx.worker.reconcile(fx.actors.admin,report.id);
  const checked=fx.store.registration(report.id);
  for(const input of [{confirmNoIssue:false,revision:checked.revision},{confirmNoIssue:true,revision:checked.revision-1}])await assert.rejects(fx.worker.retryUnknown(fx.actors.admin,report.id,input),error=>error.status===409);
  await fx.worker.retryUnknown(fx.actors.admin,report.id,{confirmNoIssue:true,revision:checked.revision});
  await assert.rejects(fx.worker.retryUnknown(fx.actors.admin,report.id,{confirmNoIssue:true,revision:checked.revision}),error=>error.status===409);
});
test('expired or multiple-candidate reconciliation cannot release another creation',async t=>{
  const fx=fixture(t);fx.client.createIssue=async()=>{throw new GitHubFailure('不明',{uncertain:true});};
  const report=fx.report();await fx.worker.processOne();await fx.worker.reconcile(fx.actors.admin,report.id);
  let checked=fx.store.registration(report.id);fx.setClock(400001);
  await assert.rejects(fx.worker.retryUnknown(fx.actors.admin,report.id,{confirmNoIssue:true,revision:checked.revision}),error=>error.status===409);
  fx.client.issues=[201,202].map(number=>({number,html_url:url(number),body:fx.worker.marker(report.id)+'\n',labels:[]}));
  await fx.worker.reconcile(fx.actors.admin,report.id);checked=fx.store.registration(report.id);
  await assert.rejects(fx.worker.retryUnknown(fx.actors.admin,report.id,{confirmNoIssue:true,revision:checked.revision}),error=>error.status===409);
  assert.equal(checked.candidates.length,2);
});
test('tag changes and removal replace the snapshot; failed reads retain earlier tags',async t=>{
  const fx=fixture(t);const report=fx.report();await fx.worker.processOne();
  fx.client.labels=[{id:8,name:'入力画面',color:'abcdef'}];await fx.worker.refreshLabels(fx.actors.admin,report.id);
  assert.equal(fx.store.registration(report.id).tags.labels[0].name,'入力画面');
  const get=fx.client.getIssue;fx.client.getIssue=async()=>{throw new GitHubFailure('取得失敗',{status:403});};
  await fx.worker.refreshLabels(fx.actors.admin,report.id);
  assert.equal(fx.store.registration(report.id).tags.state,'error');assert.equal(fx.store.registration(report.id).tags.labels[0].name,'入力画面');
  fx.client.getIssue=get;fx.client.labels=[];await fx.worker.refreshLabels(fx.actors.admin,report.id);
  assert.equal(fx.store.registration(report.id).tags.state,'ok');assert.deepEqual(fx.store.registration(report.id).tags.labels,[]);
  assert.equal(fx.store.getReport(fx.actors.a,report.id).status,'received');
});
test('invalid tag snapshots never replace the last valid cache',async t=>{
  const fx=fixture(t);const report=fx.report();await fx.worker.processOne();fx.client.labels=[{...label,color:'url(javascript:x)'}];
  await fx.worker.refreshLabels(fx.actors.admin,report.id);
  assert.equal(fx.store.registration(report.id).tags.state,'error');assert.deepEqual(fx.store.registration(report.id).tags.labels,[label]);
});
async function registerAll(fx,count) {
  const reports=[];
  for(let index=0;index<count;index++){reports.push(fx.report('a','報告'+index));await fx.worker.processOne();}
  return reports;
}
const newTag={id:8,name:'入力画面',color:'abcdef'};
test('Issue一覧を50ページで打ち切ったとき、listIssuesは読めた分を返し、findIssuesは確定せずに失敗する',async()=>{
  const calls=[];
  const client=new GitHubClient(approvedRepository,{run:async args=>{
    calls.push(args.at(-1));const page=Number(/&page=(\d+)$/.exec(args.at(-1))[1]);
    return{status:200,headers:{},data:Array.from({length:100},(_,index)=>({number:page*1000+index,html_url:url(page*1000+index),body:'',created_at:new Date().toISOString()}))};
  }});
  const all=await client.listIssues();
  assert.equal(calls.length,50);assert.equal(all.size,5000);
  calls.length=0;
  await assert.rejects(client.findIssues('<!-- なし -->'),error=>error instanceof GitHubFailure&&/全件取得できませんでした/.test(error.message));
  assert.equal(calls.length,50);
});
test('Issue一覧の読み取りは、新しい順に読み、PRを除き、境界で止まる',async()=>{
  const calls=[],base=Date.parse('2026-10-01T12:00:00Z');
  const issue=(number,minutesAgo,extra={})=>({number,html_url:url(number),body:'',created_at:new Date(base-minutesAgo*60000).toISOString(),...extra});
  const client=new GitHubClient(approvedRepository,{run:async args=>{
    calls.push(args.at(-1));const page=Number(/&page=(\d+)$/.exec(args.at(-1))[1]);
    return{status:200,headers:{},data:page===1?[issue(1000,1),issue(999,2,{pull_request:{}}),...Array.from({length:98},(_,index)=>issue(900-index,3+index*2))]:[issue(5,9000)]};
  }});
  const all=await client.listIssues();
  assert.equal(calls.length,2);assert.match(calls[0],/sort=created&direction=desc&/);
  assert.ok(all.has(1000)&&all.has(5)&&!all.has(999));assert.equal(all.size,100);
  calls.length=0;
  const bounded=await client.listIssues({createdAfter:new Date(base-60*60000).toISOString()});
  assert.equal(calls.length,1);assert.ok(bounded.has(1000));assert.ok(!bounded.has(5));
});
test('タグのまとめての取得は、一覧を1回だけ読み、登録済みの全報告のタグを取り直す',async t=>{
  const fx=fixture(t);const reports=await registerAll(fx,3);const reads=fx.client.reads.length;
  fx.client.labels=[newTag];
  assert.deepEqual(await fx.worker.refreshAllLabels(fx.actors.admin),{total:3,updated:3,failed:0});
  assert.equal(fx.client.lists,1);assert.equal(fx.client.reads.length,reads);
  for(const report of reports){const tags=fx.store.registration(report.id).tags;assert.equal(tags.state,'ok');assert.deepEqual(tags.labels,[newTag]);}
  assert.equal(fx.store.getReport(fx.actors.a,reports[0].id).status,'received');
});
test('一覧に載らなかった報告だけ、番号で個別に取得する',async t=>{
  const fx=fixture(t);await registerAll(fx,3);const reads=fx.client.reads.length;
  fx.client.notListed.add(102);fx.client.labels=[newTag];
  assert.deepEqual(await fx.worker.refreshAllLabels(fx.actors.admin),{total:3,updated:3,failed:0});
  assert.deepEqual(fx.client.reads.slice(reads),[102]);
});
test('一覧に載らなかった報告が上限を超えるときは、上限までを個別に取得し、残りは取得失敗にして前回のタグを残す',async t=>{
  const fx=fixture(t);const count=labelFallbackLimit+2;const reports=await registerAll(fx,count);const reads=fx.client.reads.length;
  for(let number=101;number<101+count;number++)fx.client.notListed.add(number);fx.client.labels=[newTag];
  assert.deepEqual(await fx.worker.refreshAllLabels(fx.actors.admin),{total:count,updated:labelFallbackLimit,failed:2});
  assert.equal(fx.client.reads.length-reads,labelFallbackLimit);
  const states=reports.map(report=>fx.store.registration(report.id).tags);
  assert.deepEqual(states.map(tags=>tags.state),[...Array(labelFallbackLimit).fill('ok'),'error','error']);
  assert.deepEqual(states.at(-1).labels,[label]);assert.match(states.at(-1).error,/もう一度/);
  fx.client.notListed.clear();
  assert.deepEqual(await fx.worker.refreshAllLabels(fx.actors.admin),{total:count,updated:count,failed:0});
});
test('一覧に載らない報告が上限を超えて続いても、「更新」のたびに前回の続きから取得し、すべての報告に順番が回る',async t=>{
  const fx=fixture(t);const count=labelFallbackLimit+2;const reports=await registerAll(fx,count);
  for(let number=101;number<101+count;number++)fx.client.notListed.add(number);fx.client.labels=[newTag];
  const fetched=new Set();
  for(let round=0;round<2;round++) {
    const reads=fx.client.reads.length;await fx.worker.refreshAllLabels(fx.actors.admin);
    for(const number of fx.client.reads.slice(reads))fetched.add(number);
  }
  assert.equal(fetched.size,count);
  for(const report of reports)assert.deepEqual(fx.store.registration(report.id).tags.labels,[newTag]);
});
test('Issueが見つからない報告だけが取得失敗になり、前回のタグを残す',async t=>{
  const fx=fixture(t);const reports=await registerAll(fx,2);
  fx.client.issues=fx.client.issues.filter(issue=>issue.number!==101);fx.client.labels=[newTag];
  assert.deepEqual(await fx.worker.refreshAllLabels(fx.actors.admin),{total:2,updated:1,failed:1});
  const lost=fx.store.registration(reports[0].id).tags;assert.equal(lost.state,'error');assert.deepEqual(lost.labels,[label]);
  assert.deepEqual(fx.store.registration(reports[1].id).tags.labels,[newTag]);
});
test('一覧を読めなかったときは、個別に取得せず、全報告を取得失敗にして前回のタグを残す',async t=>{
  const fx=fixture(t);const reports=await registerAll(fx,2);const reads=fx.client.reads.length;
  fx.client.listIssues=async()=>{throw new GitHubFailure('取得失敗',{status:500});};
  assert.deepEqual(await fx.worker.refreshAllLabels(fx.actors.admin),{total:2,updated:0,failed:2});
  assert.equal(fx.client.reads.length,reads);
  for(const report of reports){const tags=fx.store.registration(report.id).tags;assert.equal(tags.state,'error');assert.deepEqual(tags.labels,[label]);}
});
test('無効なタグを含むIssueだけが取得失敗になり、ほかの報告は更新される',async t=>{
  const fx=fixture(t);const reports=await registerAll(fx,2);
  const list=fx.client.listIssues.bind(fx.client);
  fx.client.listIssues=async()=>{const issues=await list();issues.get(101).labels=[{...label,color:'url(javascript:x)'}];issues.get(102).labels=[newTag];return issues;};
  assert.deepEqual(await fx.worker.refreshAllLabels(fx.actors.admin),{total:2,updated:1,failed:1});
  assert.equal(fx.store.registration(reports[0].id).tags.state,'error');assert.deepEqual(fx.store.registration(reports[0].id).tags.labels,[label]);
  assert.deepEqual(fx.store.registration(reports[1].id).tags.labels,[newTag]);
});
test('現在の接続先でない報告と、登録済みでない報告は、タグの取得の対象にしない',async t=>{
  const fx=fixture(t);const [moved]=await registerAll(fx,1);fx.report('a','登録待ちのまま');
  fx.store.db.prepare('UPDATE registration_queue SET repository=? WHERE report_id=?').run('other/repository',moved.id);
  assert.deepEqual(await fx.worker.refreshAllLabels(fx.actors.admin),{total:0,updated:0,failed:0});
  assert.equal(fx.client.lists,0);
});
test('タグのまとめての取得は、管理者だけが行え、利用制限の待機中は読み取らない',async t=>{
  const fx=fixture(t);await registerAll(fx,1);
  await assert.rejects(fx.worker.refreshAllLabels(fx.actors.a),error=>error.status===403);
  fx.store.db.prepare('UPDATE github_runtime SET cooldown_until=? WHERE id=1').run(200000);
  await assert.rejects(fx.worker.refreshAllLabels(fx.actors.admin),error=>error.status===429);
  assert.equal(fx.client.lists,0);
});
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return{promise,resolve};};
async function completesWhileReading(promise) {
  let timer;
  try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('タグ取得が登録処理の列を塞いでいる')),5000);})]);}
  finally{clearTimeout(timer);}
}

test('タグ一覧の応答を待つ間も新しい報告をGitHubへ登録できる',async t=>{
  const fx=fixture(t);await registerAll(fx,2);const entered=deferred(),release=deferred();
  const list=fx.client.listIssues.bind(fx.client);
  fx.client.listIssues=async()=>{const rows=await list();entered.resolve();await release.promise;return rows;};
  const refresh=fx.worker.refreshAllLabels(fx.actors.admin);await entered.promise;
  try{
    const report=fx.report();await completesWhileReading(fx.worker.serialize(()=>fx.worker.processOne()));
    assert.equal(fx.store.registration(report.id).state,'registered');
    release.resolve();assert.deepEqual(await refresh,{total:2,updated:2,failed:0});
    assert.equal(fx.client.posts.length,3);
  } finally {release.resolve();await refresh.catch(()=>{});}
});

test('一括更新で個別のタグ取得を待つ間も新しい報告を登録できる',async t=>{
  const fx=fixture(t);await registerAll(fx,1);const entered=deferred(),release=deferred();
  fx.client.notListed.add(101);const get=fx.client.getIssue.bind(fx.client);
  fx.client.getIssue=async number=>{if(number===101){entered.resolve();await release.promise;}return get(number);};
  const refresh=fx.worker.refreshAllLabels(fx.actors.admin);await entered.promise;
  try{
    const report=fx.report();await completesWhileReading(fx.worker.serialize(()=>fx.worker.processOne()));
    assert.equal(fx.store.registration(report.id).state,'registered');
    release.resolve();assert.deepEqual(await refresh,{total:1,updated:1,failed:0});
  } finally {release.resolve();await refresh.catch(()=>{});}
});

test('同時に要求された一括更新同士は順番に取得し、その間の登録を妨げない',async t=>{
  const fx=fixture(t);await registerAll(fx,1);const entered=deferred(),release=deferred();
  const list=fx.client.listIssues.bind(fx.client);
  fx.client.listIssues=async()=>{const rows=await list();if(fx.client.lists===1){entered.resolve();await release.promise;}return rows;};
  const first=fx.worker.refreshAllLabels(fx.actors.admin);await entered.promise;
  const second=fx.worker.refreshAllLabels(fx.actors.admin);
  try{
    const report=fx.report();await completesWhileReading(fx.worker.serialize(()=>fx.worker.processOne()));
    assert.equal(fx.client.lists,1);assert.equal(fx.store.registration(report.id).state,'registered');
    release.resolve();assert.deepEqual(await first,{total:1,updated:1,failed:0});
    assert.deepEqual(await second,{total:2,updated:2,failed:0});assert.equal(fx.client.lists,2);
  } finally {release.resolve();await Promise.allSettled([first,second]);}
});

test('一覧取得中の個別更新を古い一覧や一覧取得の失敗で上書きしない',async t=>{
  for(const fail of [false,true]){
    const fx=fixture(t);const [report]=await registerAll(fx,1);const entered=deferred(),release=deferred();
    const list=fx.client.listIssues.bind(fx.client);
    fx.client.listIssues=async()=>{const rows=await list();entered.resolve();await release.promise;if(fail)throw new GitHubFailure('取得失敗',{status:500});return rows;};
    const refresh=fx.worker.refreshAllLabels(fx.actors.admin);await entered.promise;
    try{
      fx.client.labels=[newTag];await completesWhileReading(fx.worker.refreshLabels(fx.actors.admin,report.id));
      const before=fx.store.registration(report.id);
      release.resolve();assert.deepEqual(await refresh,{total:1,updated:1,failed:0});
      assert.deepEqual(fx.store.registration(report.id),before);
    } finally {release.resolve();await refresh.catch(()=>{});}
  }
});

test('一覧取得中に関連付けが変わった報告へ古いタグを反映しない',async t=>{
  const fx=fixture(t);const [report]=await registerAll(fx,1);const entered=deferred(),release=deferred();
  const list=fx.client.listIssues.bind(fx.client);fx.client.labels=[newTag];
  fx.client.listIssues=async()=>{const rows=await list();entered.resolve();await release.promise;return rows;};
  const refresh=fx.worker.refreshAllLabels(fx.actors.admin);await entered.promise;
  try{
    await completesWhileReading(fx.worker.serialize(()=>fx.store.db.prepare('UPDATE registration_queue SET repository=?,revision=revision+1 WHERE report_id=?').run('other/repository',report.id)));
    release.resolve();assert.deepEqual(await refresh,{total:1,updated:0,failed:1});
    assert.deepEqual(fx.store.registration(report.id).tags.labels,[label]);
  } finally {release.resolve();await refresh.catch(()=>{});}
});

test('一覧取得中に判明した利用制限に従い、個別取得と後続の登録を待機させる',async t=>{
  const fx=fixture(t);await registerAll(fx,1);fx.client.notListed.add(101);
  const entered=deferred(),release=deferred(),list=fx.client.listIssues.bind(fx.client);
  fx.client.listIssues=async()=>{const rows=await list();entered.resolve();await release.promise;return rows;};
  const refresh=fx.worker.refreshAllLabels(fx.actors.admin);await entered.promise;
  try{
    const reads=fx.client.reads.length,posts=fx.client.posts.length;
    fx.client.findIssues=async()=>{throw new GitHubFailure('利用制限',{status:429});};
    const report=fx.report();await completesWhileReading(fx.worker.serialize(()=>fx.worker.processOne()));
    assert.ok(fx.worker.cooldown()>100000);
    release.resolve();assert.deepEqual(await refresh,{total:1,updated:0,failed:1});
    await fx.worker.serialize(()=>fx.worker.processOne());
    assert.equal(fx.client.reads.length,reads);assert.equal(fx.client.posts.length,posts);
    assert.equal(fx.store.registration(report.id).state,'pending');
  } finally {release.resolve();await refresh.catch(()=>{});}
});

test('登録前の探索が制限されたら、応答待ちだったタグ一覧は次のページを送らない',async t=>{
  const fx=fixture(t);
  const [known]=await registerAll(fx,1);
  const started=deferred(),first=deferred(),pages=[];
  const client=new GitHubClient(approvedRepository,{run:async args=>{
    pages.push(Number(/&page=(\d+)$/.exec(args.at(-1))[1]));
    if(pages.length===1){started.resolve();return first.promise;}
    return {status:200,headers:{},data:[]};
  }});
  fx.client.listIssues=client.listIssues.bind(client);
  const refresh=fx.worker.refreshAllLabels(fx.actors.admin);
  await started.promise;
  const report=fx.report();
  fx.client.findIssues=async()=>{throw new GitHubFailure('制限',{status:429,headers:{'retry-after':'120'}});};
  try {
    await completesWhileReading(fx.worker.serialize(()=>fx.worker.processOne()));
    assert.equal(fx.worker.cooldown(),220000);
    fx.setClock(190000);
  } finally {
    first.resolve({status:200,headers:{},data:Array.from({length:100},(_,i)=>({number:101+i,html_url:url(101+i),body:'',labels:[newTag]}))});
  }
  const result=await refresh;
  assert.deepEqual(pages,[1]);
  assert.deepEqual(result,{total:1,updated:0,failed:1});
  assert.deepEqual(fx.store.registration(known.id).tags.labels,[label]);
  assert.equal(fx.store.registration(report.id).retryAt,220000);
  assert.equal(fx.worker.cooldown(),220000);
});

test('タグ一覧が制限されたら、進行中の探索後に作成せず、解除後に既存Issueを探し直す',async t=>{
  const fx=fixture(t);
  await registerAll(fx,1);
  const listing=deferred(),limit=deferred(),finding=deferred(),finish=deferred();
  fx.client.listIssues=async()=>{listing.resolve();await limit.promise;throw new GitHubFailure('制限',{status:429,headers:{'retry-after':'120'}});};
  const refresh=fx.worker.refreshAllLabels(fx.actors.admin);
  const report=fx.report(),find=fx.client.findIssues.bind(fx.client);
  await listing.promise;
  fx.client.findIssues=async()=>{finding.resolve();await finish.promise;return [];};
  const registration=fx.worker.serialize(()=>fx.worker.processOne());
  try {
    await completesWhileReading(finding.promise);
    limit.resolve();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(fx.worker.cooldown(),220000);
    fx.setClock(190000);
  } finally {limit.resolve();finish.resolve();}
  await Promise.all([registration,refresh]);
  assert.equal(fx.client.posts.length,1);
  assert.deepEqual(fx.client.reads,[101]);
  const until=220000;
  assert.equal(fx.worker.cooldown(),until);
  const row=fx.worker.row(report.id);
  assert.equal(row.state,'pending');
  assert.equal(row.attempted_at,null);
  assert.equal(row.retry_at,until);
  fx.client.findIssues=find;
  fx.client.issues.push({number:202,html_url:url(202),body:fx.worker.marker(report.id)+'\n復元済み'});
  fx.setClock(until-1);await fx.worker.processOne();
  assert.equal(fx.store.registration(report.id).state,'pending');
  fx.setClock(until);await fx.worker.processOne();
  assert.equal(fx.store.registration(report.id).number,202);
  assert.equal(fx.client.posts.length,1);
});

test('一覧の制限と探索の1ページ目が続けて届いても探索を打ち切り、照合結果を確定しない',async t=>{
  const fx=fixture(t,{enabled:false});
  const listing=deferred(),finding=deferred(),limit=deferred(),first=deferred(),pages=[];
  const client=new GitHubClient(approvedRepository,{run:args=>{
    pages.push(Number(/&page=(\d+)$/.exec(args.at(-1))[1]));
    if(pages.length===1){listing.resolve();return limit.promise;}
    if(pages.length===2){finding.resolve();return first.promise;}
    return {status:200,headers:{},data:[]};
  }});
  const worker=new GitHubWorker(fx.store,client,{clock:()=>100000});
  worker.link(fx.report().id,{number:101,html_url:url(101)});
  const report=fx.report();
  fx.store.db.prepare("UPDATE registration_queue SET state='unknown' WHERE report_id=?").run(report.id);
  const refresh=worker.refreshAllLabels(fx.actors.admin);
  await listing.promise;
  const check=worker.reconcile(fx.actors.admin,report.id);
  try {await completesWhileReading(finding.promise);}
  finally {
    limit.resolve({status:403,headers:{},data:{message:'secondary rate limit'}});
    first.resolve({status:200,headers:{},data:Array.from({length:100},(_,i)=>({number:101+i,html_url:url(101+i),body:''}))});
  }
  await Promise.all([refresh,assert.rejects(check,error=>error.status===429)]);
  assert.deepEqual(pages,[1,1]);
  assert.equal(worker.cooldown(),160000);
  assert.equal(worker.row(report.id).checked_at,null);
  assert.equal(worker.row(report.id).state,'unknown');
});

test('個別取得の制限後は、確認中だったカテゴリの続きも作成要求も送らない',async t=>{
  const fx=fixture(t);
  fx.client.labels=[label,newTag];
  await registerAll(fx,1);
  fx.store.setTagRoles(fx.actors.admin,{roles:[{id:7,role:'main'},{id:8,role:'sub'}]});
  fx.client.notListed.add(101);
  const individual=deferred(),limit=deferred(),category=deferred(),finish=deferred(),names=[];
  fx.client.getIssue=async()=>{individual.resolve();await limit.promise;throw new GitHubFailure('制限',{status:429});};
  const refresh=fx.worker.refreshAllLabels(fx.actors.admin);
  const report=fx.store.createReport(fx.actors.a,{body:'入力の誤り',reportedVersion:'test',requestId:crypto.randomUUID(),uploadIds:[],categories:[7,8]});
  await individual.promise;
  fx.client.getLabel=async name=>{
    names.push(name);category.resolve();await finish.promise;
    return fx.client.labels.find(tag=>tag.name===name);
  };
  const registration=fx.worker.serialize(()=>fx.worker.processOne());
  try {
    await completesWhileReading(category.promise);
    limit.resolve();
    await new Promise(resolve=>setImmediate(resolve));
  } finally {limit.resolve();finish.resolve();}
  await Promise.all([refresh,registration]);
  assert.deepEqual(names,[label.name]);
  assert.equal(fx.client.posts.length,1);
  assert.equal(fx.worker.row(report.id).attempted_at,null);
  assert.equal(fx.store.registration(report.id).retryAt,160000);
});

test('一覧の制限前に送った作成要求は結果を反映し、応答が失われても再送しない',async t=>{
  for(const lost of [false,true]) {
    const fx=fixture(t);
    await registerAll(fx,1);
    const listing=deferred(),limit=deferred(),sent=deferred(),finish=deferred();
    fx.client.listIssues=async()=>{listing.resolve();await limit.promise;throw new GitHubFailure('制限',{status:429});};
    const refresh=fx.worker.refreshAllLabels(fx.actors.admin);
    const report=fx.report(),create=fx.client.createIssue.bind(fx.client);
    await listing.promise;
    fx.client.createIssue=async(...args)=>{
      const issue=await create(...args);
      sent.resolve();await finish.promise;
      if(lost)throw new GitHubFailure('応答欠落',{uncertain:true});
      return issue;
    };
    const registration=fx.worker.serialize(()=>fx.worker.processOne());
    try {
      await completesWhileReading(sent.promise);
      limit.resolve();
      await new Promise(resolve=>setImmediate(resolve));
      fx.setClock(150000);
    } finally {limit.resolve();finish.resolve();}
    await Promise.all([refresh,registration]);
    assert.deepEqual(fx.client.reads,[101]);
    assert.equal(fx.worker.cooldown(),160000);
    fx.setClock(160000);await fx.worker.processOne();
    assert.equal(fx.client.posts.length,2);
    const result=fx.store.registration(report.id);
    assert.equal(result.state,lost?'unknown':'registered');
    if(!lost){assert.equal(result.number,102);assert.equal(result.tags.state,'error');}
  }
});

test('照合時の権限不足は利用制限として扱わず、次の個別取得を止めない',async t=>{
  const fx=fixture(t,{enabled:false});
  const client=new GitHubClient(approvedRepository,{run:async args=>args.at(-1).endsWith('/issues/101')?
    {status:200,headers:{},data:{number:101,html_url:url(101),labels:[label],body:''}}:
    {status:403,headers:{},data:{message:'forbidden'}}});
  const worker=new GitHubWorker(fx.store,client);
  const report=fx.report();
  fx.store.db.prepare("UPDATE registration_queue SET state='unknown' WHERE report_id=?").run(report.id);
  await assert.rejects(worker.reconcile(fx.actors.admin,report.id),error=>error.status===503);
  assert.equal(worker.cooldown(),0);
  const known=fx.report();
  worker.link(known.id,{number:101,html_url:url(101)});
  await worker.refreshLabels(fx.actors.admin,known.id);
  assert.deepEqual(fx.store.registration(known.id).tags.labels,[label]);
});

test('停止は一覧取得と後続の更新を待ち、新しい通信や停止後のDB反映を行わない',async t=>{
  const fx=fixture(t);const [report]=await registerAll(fx,1);const entered=deferred(),release=deferred();
  const list=fx.client.listIssues.bind(fx.client);fx.client.labels=[newTag];
  fx.client.listIssues=async()=>{const rows=await list();entered.resolve();await release.promise;return rows;};
  const first=fx.worker.refreshAllLabels(fx.actors.admin);await entered.promise;
  const second=fx.worker.refreshAllLabels(fx.actors.admin);
  const failures=Promise.all([assert.rejects(first,error=>error.status===503),assert.rejects(second,error=>error.status===503)]);
  let stopped=false;const stopping=fx.worker.stop().then(()=>{stopped=true;});
  try{
    await Promise.resolve();assert.equal(stopped,false);
    release.resolve();await completesWhileReading(Promise.all([stopping,failures]));
    assert.equal(fx.client.lists,1);assert.deepEqual(fx.store.registration(report.id).tags.labels,[label]);
  } finally {release.resolve();await Promise.allSettled([stopping,failures]);}
});

test('HTTPのタグのまとめての取得は、共通の利用者で行い、POSTのJSONだけを受け付ける',async t=>{
  const fx=fixture(t,{enabled:false});const report=fx.report();const server=createProgressServer({dataDir:fx.dir,githubClient:fx.client});
  server.listen(0,'127.0.0.1');await once(server,'listening');const base='http://127.0.0.1:'+server.address().port+'/api/bugs/';
  try {
    assert.equal((await fetch(base+'reports/'+report.id+'/github/register',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,200);
    await server.bugWorker.serialize(()=>server.bugWorker.processOne());
    fx.client.labels=[newTag];
    const post=(options={})=>fetch(base+'github/tags',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',...options});
    const done=await post();assert.equal(done.status,200);assert.deepEqual(await done.json(),{total:1,updated:1,failed:0});
    assert.deepEqual(fx.store.registration(report.id).tags.labels,[newTag]);
    assert.equal((await fetch(base+'github/tags')).status,404);
    assert.equal((await post({headers:{'Content-Type':'application/json',Origin:'https://other.example'}})).status,403);
    assert.equal((await post({headers:{}})).status,415);
  } finally {await server.bugWorker.stop();await new Promise(resolve=>server.close(resolve));await server.bugClosed;}
});
test('GitHubの接続が無効なら、タグのまとめての取得は503を返す',async t=>{
  const fx=fixture(t,{enabled:false});fx.report();
  const server=createProgressServer({dataDir:fx.dir});server.listen(0,'127.0.0.1');await once(server,'listening');
  try {assert.equal((await fetch('http://127.0.0.1:'+server.address().port+'/api/bugs/github/tags',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,503);}
  finally {await new Promise(resolve=>server.close(resolve));await server.bugClosed;}
});
test('report excerpts keep the full text locally and a stable first-line marker in GitHub',t=>{
  const fx=fixture(t);const body='音'.repeat(20000);const report=fx.report('a',body),payload=fx.worker.payload(report.id);
  assert.ok(payload.body.startsWith(fx.worker.marker(report.id)+'\n'));assert.match(payload.body,/抜粋/);assert.ok(Buffer.byteLength(payload.body)<65536);
  assert.equal(fx.store.getReport(fx.actors.a,report.id).body,body);
});
test('schema v1 migration preserves reports, attachments, and the pending queue',t=>{
  const fx=fixture(t,{enabled:false});const report=fx.report();
  const attached=fx.store.reserveAttachment(fx.actors.a,report.id,{name:'save',size:3,type:''});writeFileSync(fx.store.filePath(attached.id),'abc');fx.store.finishAttachment(attached.id,'hash');
  fx.store.db.exec("DROP TABLE report_rank_changes; DROP TABLE report_body_changes; ALTER TABLE reports DROP COLUMN decision; ALTER TABLE reports DROP COLUMN decision_note; ALTER TABLE reports DROP COLUMN decided_at; ALTER TABLE reports DROP COLUMN kind; DROP TABLE report_categories; DROP TABLE tag_roles; DROP TABLE report_events; ALTER TABLE reports DROP COLUMN status; ALTER TABLE reports DROP COLUMN target_version; ALTER TABLE reports DROP COLUMN developer_note; DROP TABLE registration_queue; CREATE TABLE registration_queue(report_id TEXT PRIMARY KEY REFERENCES reports(id),state TEXT NOT NULL DEFAULT 'pending') STRICT; DROP TABLE github_runtime; PRAGMA user_version=1;");
  fx.store.db.prepare('INSERT INTO registration_queue(report_id) VALUES(?)').run(report.id);
  // Reopen another connection only for migration; the fixture closes the original handle afterwards.
  const reopened=new BugStore(fx.dir);
  try{assert.equal(reopened.getReport(fx.actors.a,report.id).body,'バグ報告');assert.equal(reopened.registration(report.id).state,'pending');assert.equal(readFileSync(reopened.filePath(attached.id),'utf8'),'abc');assert.equal(reopened.db.prepare('PRAGMA user_version').get().user_version,10);}finally{reopened.close();}
});
test('schema v3 migration treats an unconfirmed report as attempted at the update',t=>{
  const fx=fixture(t,{enabled:false});const unknown=fx.report(),failed=fx.report();
  fx.store.db.prepare("UPDATE registration_queue SET state='unknown' WHERE report_id=?").run(unknown.id);
  fx.store.db.prepare("UPDATE registration_queue SET state='failed' WHERE report_id=?").run(failed.id);
  fx.store.db.exec('DROP TABLE report_rank_changes; DROP TABLE report_body_changes; ALTER TABLE reports DROP COLUMN decision; ALTER TABLE reports DROP COLUMN decision_note; ALTER TABLE reports DROP COLUMN decided_at; ALTER TABLE reports DROP COLUMN kind; DROP TABLE report_categories; DROP TABLE tag_roles; ALTER TABLE registration_queue DROP COLUMN category_miss; ALTER TABLE registration_queue DROP COLUMN attempted_at; PRAGMA user_version=3;');
  const before=Date.now();const reopened=new BugStore(fx.dir);
  try{
    assert.ok(reopened.registration(unknown.id).holdUntil>=before+60000);
    assert.equal(reopened.registration(failed.id).holdUntil,null);
    assert.equal(reopened.db.prepare('PRAGMA user_version').get().user_version,10);
  }finally{reopened.close();}
});
test('HTTP GitHub operations use the common local user and report reads use saved metadata',async t=>{
  const fx=fixture(t,{enabled:false});const report=fx.report();const server=createProgressServer({dataDir:fx.dir,githubClient:fx.client});
  server.listen(0,'127.0.0.1');await once(server,'listening');const base='http://127.0.0.1:'+server.address().port+'/api/bugs/';
  try {
  const post=(action,user,input={})=>fetch(base+'reports/'+report.id+'/github/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
  assert.equal((await post('register','admin')).status,200);await server.bugWorker.serialize(()=>server.bugWorker.processOne());
  const read=await fetch(base+'reports/'+report.id,{headers:{Authorization:'Bearer '+fx.keys.a.secret}});
  assert.equal((await read.json()).report.github.state,'registered');
  const calls=fx.client.reads.length;await fetch(base+'reports',{headers:{Authorization:'Bearer '+fx.keys.a.secret}});assert.equal(fx.client.reads.length,calls);
  assert.equal((await post('tags','admin')).status,200);assert.equal((await post('tags','b')).status,200);
  } finally {await server.bugWorker.stop();await new Promise(resolve=>server.close(resolve));await server.bugClosed;}
});

test('repository configuration accepts GitHub repositories and keeps the default empty',()=>{
  for(const value of [undefined,null,'','   '])assert.equal(parseBugRepository(value),null);
  assert.equal(parseBugRepository(' qa-fixture/booking-reports '),approvedRepository);
  assert.equal(parseBugRepository('https://github.com/qa-fixture/booking-reports.git'),approvedRepository);
  for(const value of [42,{},'owner','owner/repo/issues','https://example.com/owner/repo','https://github.com/owner/repo?token=x'])assert.throws(()=>parseBugRepository(value));
});
test('unconfigured HTTP registration stores reports without GitHub writes',async t=>{
  const fx=fixture(t,{enabled:false});const report=fx.report();
  const server=createProgressServer({repositories:[],dataDir:fx.dir,githubRepository:''});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port+'/api/bugs/';
  try {
    const me=await(await fetch(base+'me')).json();
    assert.equal(me.github.enabled,false);assert.equal(me.github.repository,null);
    const registration=await fetch(base+'reports/'+report.id+'/github/register',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    assert.equal(registration.status,503);
    const saved=(await(await fetch(base+'reports/'+report.id)).json()).report;
    assert.equal(saved.github.repository,null);assert.equal(saved.body,'バグ報告');
    assert.equal(fx.client.posts.length,0);assert.equal(server.bugWorker,undefined);
  } finally {await new Promise(resolve=>server.close(resolve));await server.bugClosed;}
});
test('changed repository preserves old queues and processes only new reports',async t=>{
  const fx=fixture(t);const pending=fx.report(),creating=fx.report();
  fx.store.db.prepare("UPDATE registration_queue SET state='creating' WHERE report_id=?").run(creating.id);
  await fx.worker.stop();
  const client=fake('qa-fixture/another');const worker=new GitHubWorker(fx.store,client);
  await worker.processOne();assert.equal(client.posts.length,0);
  assert.equal(fx.store.registration(pending.id).state,'pending');assert.equal(fx.store.registration(creating.id).state,'unknown');
  await worker.register(fx.actors.admin,pending.id);
  await worker.serialize(()=>worker.processOne());
  assert.equal(fx.store.registration(pending.id).repository,client.repository);
  assert.equal(fx.store.registration(pending.id).state,'registered');
  const fresh=fx.report();await worker.processOne();
  assert.equal(client.posts.length,2);assert.equal(fx.store.registration(fresh.id).repository,client.repository);
  assert.equal(fx.store.registration(fresh.id).url,url(102,client.repository));
});
function switchRepository(fx,repository) {
  const client=fake(repository);
  return fx.worker.stop().then(()=>({client,worker:new GitHubWorker(fx.store,client)}));
}
test('a report that failed against a wrong repository registers again after the setting is fixed',async t=>{
  const fx=fixture(t,{enabled:false});const wrong=fake('qa-fixture/booking-reportz');
  wrong.createIssue=async()=>{throw new GitHubFailure('GitHubリポジトリまたはIssueを確認してください。',{status:404});};
  const first=new GitHubWorker(fx.store,wrong);const report=fx.report();
  await first.processOne();assert.equal(fx.store.registration(report.id).state,'failed');assert.equal(fx.store.registration(report.id).repository,wrong.repository);
  await first.stop();
  const worker=new GitHubWorker(fx.store,fx.client);
  await assert.rejects(worker.reconcile(fx.actors.admin,report.id),error=>error.status===409);
  await worker.register(fx.actors.admin,report.id);
  assert.equal(fx.store.registration(report.id).repository,approvedRepository);assert.equal(fx.store.registration(report.id).state,'pending');
  await worker.serialize(()=>worker.processOne());
  const saved=fx.store.registration(report.id);
  assert.equal(saved.state,'registered');assert.equal(saved.url,url(101));assert.equal(fx.client.posts.length,1);
});
test('a registered report cannot be registered again under another repository',async t=>{
  const fx=fixture(t);const report=fx.report();await fx.worker.processOne();
  const before=fx.store.registration(report.id);assert.equal(before.state,'registered');
  const {client,worker}=await switchRepository(fx,'qa-fixture/another');
  for(const action of [()=>worker.register(fx.actors.admin,report.id),()=>worker.reconcile(fx.actors.admin,report.id),()=>worker.refreshLabels(fx.actors.admin,report.id)])await assert.rejects(action(),error=>error.status===409);
  await worker.processOne();
  const after=fx.store.registration(report.id);
  assert.equal(client.posts.length,0);assert.equal(client.reads.length,0);
  assert.deepEqual([after.repository,after.number,after.url,after.state],[before.repository,before.number,before.url,before.state]);
});
test('an unconfirmed report is reconciled and confirmed before registering, even after the repository changes',async t=>{
  const fx=fixture(t);fx.client.createIssue=async(...args)=>{fx.client.posts.push({});throw new GitHubFailure('不明',{uncertain:true});};
  const report=fx.report();await fx.worker.processOne();assert.equal(fx.store.registration(report.id).state,'unknown');
  const {client,worker}=await switchRepository(fx,'qa-fixture/another');
  for(const action of [()=>worker.register(fx.actors.admin,report.id),()=>worker.reconcile(fx.actors.admin,report.id),()=>worker.retryUnknown(fx.actors.admin,report.id,{confirmNoIssue:true,revision:fx.store.registration(report.id).revision})])await assert.rejects(action(),error=>error.status===409);
  await worker.processOne();
  assert.equal(client.posts.length,0);assert.equal(fx.store.registration(report.id).state,'unknown');assert.equal(fx.store.registration(report.id).repository,approvedRepository);
  await worker.stop();const original=new GitHubWorker(fx.store,fx.client);
  await assert.rejects(original.register(fx.actors.admin,report.id),error=>error.status===409);
  await assert.rejects(original.retryUnknown(fx.actors.admin,report.id,{confirmNoIssue:true,revision:fx.store.registration(report.id).revision}),error=>error.status===409);
  await original.reconcile(fx.actors.admin,report.id);assert.equal(fx.store.registration(report.id).candidates.length,0);
});

test('repository recovery keeps each namespace, attempt time and revision across database reopen',async t=>{
  const fx=fixture(t),reports=[fx.report(),fx.report(),fx.report(),fx.report()];
  const repositories=[approvedRepository,'qa-fixture/another','qa-fixture/third',approvedRepository];
  reports.forEach((report,index)=>fx.store.db.prepare("UPDATE registration_queue SET repository=?,state=?,attempted_at=90000,revision=7 WHERE report_id=?").run(repositories[index],index===3?'unknown':'creating',report.id));
  const marker=fx.worker.marker(reports[0].id);await fx.worker.stop();
  const reopened=new BugStore(fx.dir),client=fake('qa-fixture/another'),worker=new GitHubWorker(reopened,client,{clock:()=>100000});
  try {
    for(const [index,report] of reports.entries()) {
      const row=reopened.registration(report.id);
      assert.equal(row.state,'unknown');assert.equal(row.repository,repositories[index]);
      assert.equal(row.holdUntil,150000);assert.equal(row.revision,index===3?7:8);
    }
    assert.equal(worker.marker(reports[0].id),marker);await worker.processOne();assert.equal(client.posts.length,0);
    await worker.stop();const again=new GitHubWorker(reopened,client);
    assert.equal(reopened.registration(reports[0].id).revision,8);await again.stop();
  } finally {await reopened.githubWorker.stop();reopened.close();}
});

test('retargeting an unsent pending report requires an active administrator and observes cooldown',async t=>{
  const fx=fixture(t),report=fx.report(),{client,worker}=await switchRepository(fx,'qa-fixture/another');
  const before=fx.store.registration(report.id);
  await assert.rejects(worker.register(fx.actors.a,report.id),error=>error.status===403);
  fx.store.db.prepare('UPDATE github_runtime SET cooldown_until=? WHERE id=1').run(Date.now()+60000);
  await assert.rejects(worker.register(fx.actors.admin,report.id),error=>error.status===429);
  assert.deepEqual(fx.store.registration(report.id),before);assert.equal(client.posts.length,0);
  fx.store.db.prepare('UPDATE github_runtime SET cooldown_until=0 WHERE id=1').run();
  await worker.register(fx.actors.admin,report.id);await worker.serialize(()=>worker.processOne());
  assert.equal(fx.store.registration(report.id).repository,client.repository);assert.equal(client.posts.length,1);
  await assert.rejects(worker.register(fx.actors.admin,report.id),error=>error.status===409);assert.equal(client.posts.length,1);
});

test('a sent pending creation is recovered before a repository change can duplicate its issue',async t=>{
  const fx=fixture(t),create=fx.client.createIssue.bind(fx.client),report=fx.report();
  fx.client.createIssue=async(...args)=>{await create(...args);throw new GitHubFailure('limited',{status:429,uncertain:true});};
  await fx.worker.processOne();assert.equal(fx.store.registration(report.id).state,'pending');
  const before=fx.store.registration(report.id),{client,worker}=await switchRepository(fx,'qa-fixture/another');
  const recovered=fx.store.registration(report.id);
  assert.equal(recovered.state,'unknown');assert.equal(recovered.repository,approvedRepository);assert.equal(recovered.holdUntil,160000);assert.equal(recovered.revision,before.revision+1);
  assert.equal(recovered.retryAt,0);
  await assert.rejects(worker.register(fx.actors.admin,report.id),error=>error.status===409);await worker.processOne();assert.equal(client.posts.length,0);
  await worker.stop();fx.setClock(300000);const original=new GitHubWorker(fx.store,fx.client,{clock:()=>300000});
  await original.reconcile(fx.actors.admin,report.id);assert.equal(fx.store.registration(report.id).state,'registered');assert.equal(fx.client.posts.length,1);
});

test('a pending retry at the same repository retains its schedule on restart',async t=>{
  const fx=fixture(t),report=fx.report();
  fx.store.db.prepare('UPDATE registration_queue SET attempted_at=90000,retry_at=160000 WHERE report_id=?').run(report.id);
  const before=fx.store.registration(report.id);await fx.worker.stop();
  const worker=new GitHubWorker(fx.store,fx.client,{clock:()=>100000});
  assert.deepEqual(fx.store.registration(report.id),before);await worker.processOne();assert.equal(fx.client.posts.length,0);
});

test('新規Issueには登録開始時の報告文だけを使い、作成中と登録後に本文を変えても再登録しない',async t=>{
  const {store,worker,client,report}=fixture(t);
  const {id}=report('a','受付原文'),actor=store.sharedActor();
  const edit=(revision,text)=>store.changeBody(actor,id,{mode:'edit',text,revision,name:'記名欄',requestId:'edit'+revision});
  edit(1,'登録前の本文');
  const entered=deferred(),finish=deferred();
  client.findIssues=async()=>{entered.resolve();await finish.promise;return [];};
  const registration=worker.processOne();
  try {await completesWhileReading(entered.promise);edit(2,'作成中の本文');}
  finally {finish.resolve();await registration;}
  const before=store.registration(id);
  assert.equal(before.state,'registered');
  edit(3,'登録後の本文');
  await worker.processOne();
  assert.deepEqual(store.registration(id),before);
  assert.equal(client.posts.length,1);
  assert.equal(client.posts[0].title,'登録前の本文');
  assert.match(client.posts[0].body,/登録前の本文/);
  assert.doesNotMatch(client.posts[0].body,/記名欄|受付原文|作成中の本文|登録後の本文/);
});

// 旧版の受付キーで原文を再送できるよう、本文と受付時の照合値をそろえる。
function legacyReport({store,actors},body) {
  const input={body,reportedVersion:'S-1',requestId:crypto.randomUUID(),uploadIds:[]};
  const {id}=store.createReport(actors.a,{...input,body:'旧報告'});
  const hash=digest(JSON.stringify([body,input.reportedVersion,input.uploadIds]));
  store.db.prepare('UPDATE reports SET body=?,request_hash=? WHERE id=?').run(body,hash,id);
  return {id,input};
}

test('旧報告の詳細に復元したNUL以降の文字列を新たにGitHubに送らない',async t=>{
  const fx=fixture(t),{store,worker,client,actors}=fx;
  const {id,input}=legacyReport(fx,'ABC\0DEF');
  const snapshot=()=>({
    row:store.db.prepare('SELECT hex(body) AS bytes,request_id,request_hash,revision FROM reports WHERE id=?').get(id),
    history:store.bodyHistory(actors.a,id)
  });
  const before=snapshot();
  await worker.processOne();
  assert.equal(client.posts.length,1);
  const {title,body}=client.posts[0];
  assert.equal(title,'ABC');
  assert.match(body,/\nABC\n/);
  assert.doesNotMatch(body,/\0|DEF/);
  assert.deepEqual(snapshot(),before);
  const detail=store.getReport(actors.a,id);
  assert.equal(detail.body,input.body);
  assert.deepEqual(store.createReport(actors.a,input),detail);
  await worker.processOne();
  assert.equal(client.posts.length,1);
});

test('旧報告の登録失敗後も、最初のNULより前の複数行だけを再送する',async t=>{
  const fx=fixture(t),{worker,client,store,actors}=fx;
  const {id}=legacyReport(fx,'予約できない\r\n空きあり\0非公開\0続き');
  const create=client.createIssue.bind(client);
  let first;
  client.createIssue=async(title,body)=>{
    first={title,body};
    throw new GitHubFailure('登録に失敗しました。',{status:422});
  };
  await worker.processOne();
  assert.equal(store.registration(id).state,'failed');
  client.createIssue=create;
  await worker.register(actors.admin,id);
  await worker.processOne();
  assert.equal(store.registration(id).state,'registered');
  assert.deepEqual(client.posts,[first]);
  assert.equal(first.title,'予約できない');
  assert.match(first.body,/\n予約できない\r\n空きあり\n/);
  assert.doesNotMatch(first.body,/\0|非公開|続き/);
  assert.ok(first.body.includes('/bugs/?report='+id));
});

test('NULより前が空か空白だけなら再試行でも作成せず、理由を報告詳細に残す',async t=>{
  const fx=fixture(t),{worker,client,store,actors}=fx;
  for(const source of ['\0非公開',' \r\n　\0非公開']) {
    const {id}=legacyReport(fx,source);
    for(let attempt=0;attempt<2;attempt++) {
      if(attempt)await worker.register(actors.admin,id);
      await worker.processOne();
      const {github,body}=store.getReport(actors.a,id);
      assert.equal(github.state,'failed');
      assert.match(github.error,/NUL.*送信できる文字がありません/);
      assert.equal(body,source);
      assert.equal(worker.row(id).attempted_at,null);
    }
  }
  assert.equal(client.posts.length,0);
});

test('送信できる文字がない旧報告でも、復元前に作成済みのIssueを変更せず関連付ける',async t=>{
  const fx=fixture(t),{worker,client,store}=fx;
  const {id}=legacyReport(fx,'\0非公開');
  const issue={number:101,html_url:url(101),title:'登録済み',body:worker.marker(id)+'\n元の内容',labels:[]};
  client.issues.push({...issue});
  await worker.processOne();
  assert.equal(store.registration(id).number,101);
  assert.equal(client.posts.length,0);
  assert.deepEqual(client.issues,[issue]);
});
