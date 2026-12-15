import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {existsSync,mkdtempSync,rmSync,statSync} from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {BugStore,digest} from '../server/bug-store.mjs';
import {createProgressServer} from '../server.mjs';

// この試験プロセスで対象のファイルだけ削除を拒否する。API側が読み込んだ名前付きのunlinkも元に戻す。
function blockDeletion(t,blocked) {
  const unlink=fs.unlink;
  const mock=t.mock.method(fs,'unlink',async file=>{
    if(blocked(file))throw Object.assign(new Error('一時ロック'),{code:'EBUSY'});
    return unlink(file);
  });
  syncBuiltinESMExports();
  t.after(()=>{mock.mock.restore();syncBuiltinESMExports();});
}

async function fixture(t,policy) {
  const dataDir=mkdtempSync(path.join(tmpdir(),'bug-upload-recovery-'));
  const init=new BugStore(dataDir,{initialize:true,policy});
  const report=init.createReport(init.sharedActor(),{body:'架空の予約一覧',reportedVersion:'S-1',requestId:'sample',uploadIds:[]});
  init.close();
  const server=createProgressServer({dataDir,repositories:[],githubRepository:null});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const store=server.bugStore,url='http://127.0.0.1:'+server.address().port+'/api/bugs/reports/'+report.id;
  const route=url+'/attachments';
  const detail=async()=> (await (await fetch(url)).json()).report;
  const send=(name,body)=>fetch(route,{method:'POST',headers:{'X-File-Name':name},body});
  const row=name=>store.db.prepare('SELECT id,state FROM attachments WHERE name=?').get(name);
  const open=new Set();
  t.after(async()=>{
    for(const req of open)req.destroy();
    server.close();await server.bugClosed;
    const relative=path.relative(tmpdir(),dataDir);
    assert.ok(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative));
    rmSync(dataDir,{recursive:true,force:true});
  });

  async function start(name,size) {
    const req=http.request(route,{method:'POST',headers:{'X-File-Name':name,'Content-Length':size}});
    open.add(req);
    req.on('error',error=>{if(error.code!=='ECONNRESET')throw error;});
    req.write('abc');
    await t.waitFor(()=>{
      const item=row(name);
      assert.equal(item?.state,'uploading');
      assert.equal(statSync(store.filePath(item.id,true)).size,3);
    },{timeout:5000});
    return {req,file:store.filePath(row(name).id,true)};
  }

  async function interrupt() {
    const {req,file}=await start('broken',10);
    let locked=true,failed=false;
    blockDeletion(t,target=>{
      if(target!==file||!locked)return false;
      failed=true;
      return true;
    });
    req.destroy();
    await t.waitFor(()=>assert.ok(failed),{timeout:5000});
    assert.equal(row('broken').state,'uploading');
    assert.ok(existsSync(file));
    return {file,unlock(){locked=false;}};
  }
  return {store,report,route,detail,send,row,start,interrupt};
}

for(const [limit,policy] of [['容量',{maxBytes:13,maxFiles:3}],['件数',{maxBytes:20,maxFiles:2}]]) {
  test('添付の中断と削除失敗の後、ロック解除後の再送で'+limit+'の枠を回復する',async t=>{
    const fx=await fixture(t,policy);
    const saved=(await (await fx.send('saved','xyz')).json()).attachment;
    const broken=await fx.interrupt();
    assert.deepEqual((await fx.detail()).attachments.map(a=>a.id),[saved.id]);
    assert.equal((await fx.send('next','a')).status,413,'削除できない間は予約を維持する');
    assert.ok(existsSync(broken.file));
    assert.equal(fx.row('broken').state,'uploading');
    broken.unlock();
    const retry=await fx.send('next','a');
    assert.equal(retry.status,201);
    const added=(await retry.json()).attachment;
    assert.equal(fx.row('broken'),undefined);
    assert.equal(existsSync(broken.file),false);
    const result=await fx.detail();
    assert.equal(result.id,fx.report.id);
    assert.equal(result.body,fx.report.body);
    assert.equal(result.attachmentCount,2);
    assert.equal(result.attachmentBytes,4);
    for(const [file,body] of [[saved,'xyz'],[added,'a']]) {
      const info=result.attachments.find(item=>item.id===file.id);
      assert.equal(info.hash,digest(body));
      assert.equal(await (await fetch(fx.route+'/'+file.id)).text(),body);
    }
    assert.equal((await fx.send('over','0123456789')).status,413);
  });
}

test('削除の再試行中も、別の送信中の添付を予約に含め、最後まで保存できる',async t=>{
  const fx=await fixture(t,{maxBytes:16,maxFiles:3});
  const live=await fx.start('live',6);
  const broken=await fx.interrupt();
  broken.unlock();
  assert.equal((await fx.send('over','01234567890')).status,413);
  assert.ok(existsSync(live.file));
  assert.equal(fx.row('live').state,'uploading');
  assert.equal((await fx.send('next','0123456789')).status,201);
  const received=once(live.req,'response');
  live.req.end('def');
  const [response]=await received;
  response.resume();
  assert.equal(response.statusCode,201);
  const result=await fx.detail();
  assert.equal(result.attachmentBytes,16);
  assert.equal(result.attachments.find(a=>a.name==='live').hash,digest('abcdef'));
  assert.equal(fx.row('broken'),undefined);
  assert.equal(existsSync(broken.file),false);
});

test('確定直前に失敗した本体も追跡し、ロック中に保存した別の添付を残す',async t=>{
  const fx=await fixture(t,{maxBytes:3,maxFiles:3});
  const locked=new Set();
  blockDeletion(t,file=>locked.has(file));
  // 一時ファイルを移動した後、DBに確定できない状況を2回作る。
  t.mock.method(fx.store,'finishAttachment',id=>{
    locked.add(fx.store.filePath(id));
    throw new Error('確定失敗');
  },{times:2});
  for(const name of ['first','second'])assert.equal((await fx.send(name,'x')).status,503);
  assert.equal((await fx.send('saved','y')).status,201,'残りの枠は使える');
  assert.deepEqual((await fx.detail()).attachments.map(a=>a.name),['saved']);
  const files=[...locked];
  assert.equal(files.length,2);
  for(const file of files)assert.ok(existsSync(file));
  locked.clear();
  await fs.unlink(files[0]); // 片方は既に消えていても予約を解除する。
  assert.equal((await fx.send('next','zz')).status,201);
  assert.equal(fx.row('first'),undefined);
  assert.equal(fx.row('second'),undefined);
  assert.equal(existsSync(files[1]),false);
  assert.deepEqual((await fx.detail()).attachments.map(a=>a.name).sort(),['next','saved']);
});
