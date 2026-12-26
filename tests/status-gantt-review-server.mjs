import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createProgressServer } from '../server.mjs';
import { STORAGE_KEY } from '../dist/workspace.mjs';
import { developmentRepo,testingRepo,statusGanttConfig,statusGanttSnapshots,statusGanttWorkspace,today } from './status-gantt-fixture.mjs';

export async function startStatusGanttReview(port=0,{latePoint=false,longAxis=null,staleTesting=false,legacyTesting=false} = {}) {
  const repositories=[developmentRepo,testingRepo];
  const snapshots=statusGanttSnapshots({latePoint,longAxis,staleTesting});
  if(legacyTesting)delete snapshots[1].planning.schedule;
  const seed=JSON.stringify(JSON.stringify(statusGanttWorkspace(snapshots))).replaceAll('<','\\u003c');
  const config=latePoint ? {...statusGanttConfig,unassignedTestIssueUrls:[...statusGanttConfig.unassignedTestIssueUrls,testingRepo+'/issues/203']} : statusGanttConfig;
  const html=await readFile(new URL('../dist/index.html',import.meta.url),'utf8');
  const clock='<script>const ActualDate=window.Date;const now=ActualDate.parse("'+today+'T12:00:00+09:00");'+
    'window.Date=new Proxy(ActualDate,{apply:()=>new ActualDate(now).toString(),construct:(object,args,target)=>Reflect.construct(object,args.length?args:[now],target),get:(object,key)=>key==="now"?()=>now:Reflect.get(object,key)});</script>';
  const directory=mkdtempSync(join(tmpdir(),'status-gantt-qa-'));
  const cleanup=()=>rmSync(directory,{recursive:true,force:true});
  try{
    const server=createProgressServer({repositories,statusGantt:config,
      dataDir:join(directory,'bugs'),testDataDir:join(directory,'tests'),decisionTableDir:join(directory,'decisions'),
      githubRepository:null,testBugRepository:null,
      refresher:{refresh:async repo=>snapshots.find(snapshot=>snapshot.repositoryUrl.toLowerCase()===repo.toLowerCase())}});
    server.once('close',cleanup);
    const original=server.listeners('request')[0];
    server.removeAllListeners('request');
    server.on('request',(request,response)=>{
      if(request.url==='/qa-status-gantt'){
        response.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
        return response.end('<!doctype html><meta charset="utf-8"><title>開発とテストのガント確認</title><script>localStorage.setItem('+
          JSON.stringify(STORAGE_KEY)+','+seed+');localStorage.setItem("progress-tool.view.v1",\'{"tab":"release"}\');location.replace("/");</script>');
      }
      if(request.url==='/'){
        response.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
        return response.end(html.replace('<head>','<head>'+clock));
      }
      return original(request,response);
    });
    server.listen(port,'127.0.0.1');
    await once(server,'listening');
    return {server,base:'http://127.0.0.1:'+server.address().port,directory};
  }catch(error){
    cleanup();
    throw error;
  }
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const longAxis=process.argv.find(arg=>arg.startsWith('--long-axis='))?.split('=')[1];
  const {server,base}=await startStatusGanttReview(Number(process.argv[2]??0),{latePoint:process.argv.includes('--late-point'),longAxis});
  const stop=()=>server.close();
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
  console.log(base+'/qa-status-gantt');
}
