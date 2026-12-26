import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createProgressServer } from '../server.mjs';
import { STORAGE_KEY } from '../dist/workspace.mjs';
import { developmentRepo,testingRepo,statusGanttConfig,statusGanttSnapshots,statusGanttWorkspace,today } from './status-gantt-fixture.mjs';

export async function startStatusGanttReview(port=0,{latePoint=false} = {}) {
  const repositories=[developmentRepo,testingRepo];
  const snapshots=statusGanttSnapshots({latePoint});
  const config=latePoint ? {...statusGanttConfig,unassignedTestIssueUrls:[...statusGanttConfig.unassignedTestIssueUrls,testingRepo+'/issues/203']} : statusGanttConfig;
  const html=await readFile(new URL('../dist/index.html',import.meta.url),'utf8');
  const clock='<script>const ActualDate=window.Date;const now=ActualDate.parse("'+today+'T12:00:00+09:00");'+
    'window.Date=new Proxy(ActualDate,{apply:()=>new ActualDate(now).toString(),construct:(object,args,target)=>Reflect.construct(object,args.length?args:[now],target),get:(object,key)=>key==="now"?()=>now:Reflect.get(object,key)});</script>';
  const server=createProgressServer({repositories,statusGantt:config,
    refresher:{refresh:async repo=>snapshots.find(snapshot=>snapshot.repositoryUrl.toLowerCase()===repo.toLowerCase())}});
  const original=server.listeners('request')[0];
  server.removeAllListeners('request');
  server.on('request',(request,response)=>{
    if(request.url==='/qa-status-gantt'){
      const data=JSON.stringify(JSON.stringify(statusGanttWorkspace(snapshots))).replaceAll('<','\\u003c');
      response.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
      return response.end('<!doctype html><meta charset="utf-8"><title>開発とテストのガント確認</title><script>localStorage.setItem('+
        JSON.stringify(STORAGE_KEY)+','+data+');localStorage.setItem("progress-tool.view.v1",\'{"tab":"release"}\');location.replace("/");</script>');
    }
    if(request.url==='/'){
      response.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
      return response.end(html.replace('<head>','<head>'+clock));
    }
    return original(request,response);
  });
  server.listen(port,'127.0.0.1');
  await once(server,'listening');
  return {server,base:'http://127.0.0.1:'+server.address().port};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const {base}=await startStatusGanttReview(Number(process.argv[2]??0),{latePoint:process.argv.includes('--late-point')});
  console.log(base+'/qa-status-gantt');
}
