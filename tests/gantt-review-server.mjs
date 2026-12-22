// Fictional browser QA only. No GitHub writes or live credentials.
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { ganttSnapshot, repositoryUrl } from './gantt-fixture.mjs';
import { qaWorkspace } from './local-github-fixture.mjs';
import { validateWorkspace, STORAGE_KEY } from '../dist/workspace.mjs';
import { scheduleSnapshot } from './github-schedule-fixture.mjs';
import { samples } from '../docs/prototypes/milestone-gantt-samples.mjs';
const root=path.resolve(process.argv[3]||fileURLToPath(new URL('..',import.meta.url)));
const { createProgressServer }=await import(pathToFileURL(path.join(root,'server.mjs')));
const foreign = await scheduleSnapshot();
const choices = {...samples,search:{label:'予約変更の確認'},'search-unavailable':{label:'予約変更の確認の別ケース'},'search-owner-refresh':{label:'予約変更の更新確認'},diagnostics:{label:'子Issue一覧の取得失敗'},'owner-gaps':{label:'担当の取得結果'},points:{label:'予約管理版の準備'},inherited:{label:'親だけにリリースを設定'},dependencies:{label:'目標間・親内の依存関係'},goals:{label:'リリースの目標と作業進捗'},collapse:{label:'リリースと親Issueの開閉'},foreign:{label:'別repositoryの同番号'},'audio-plan':{label:'複数リリースの音源制作'},'audio-plan-ruler':{label:'音源制作（ガントの目盛り）'},phases:{label:'予約変更の提供'},'phase-review':{label:'予約変更の提供（再取得の確認）'}};
let mode='ok', sample=process.argv[4] || 'basic', progress=null, resume;
let phaseChange=false, phaseRevision=0, ownerChange=false;
const snapshot=(refresh=false)=>{
 const fixedTime = ['points','audio-plan-ruler','phases','phase-review','diagnostics','owner-gaps','search','search-unavailable','search-owner-refresh'].includes(sample);
 const minutes = refresh && ['phase-review','search-owner-refresh'].includes(sample) ? ++phaseRevision : 0;
 const start = sample === 'search-owner-refresh' ? '2026-11-02T14:58:00Z' : '2026-11-02T00:00:00Z';
 const fetchedAt = fixedTime ? new Date(Date.parse(start) + minutes * 60000).toISOString() : new Date().toISOString();
 if (sample === 'foreign') return {...structuredClone(foreign),fetchedAt};
 const data = ganttSnapshot(sample, progress, fetchedAt);
 if (sample === 'phase-review' && refresh && phaseChange) {
   data.planning.schedule.issues.find(issue => issue.key.endsWith('/502')).projects[0].phase.value = '検証';
 }
 if (sample === 'search-owner-refresh' && refresh && ownerChange) {
   for (const issue of data.planning.issues) {
     for (const project of issue.projects) if (project.owner === 'Codex') project.owner = 'Claude';
   }
   for (const issue of data.planning.schedule.issues) {
     for (const project of issue.projects) if (project.owner.value === 'Codex') project.owner.value = 'Claude';
   }
 }
 return data;
};
const seed=()=>{const w=qaWorkspace();w.projects=w.projects.slice(0,1);w.projects[0].repositoryUrl=snapshot().repositoryUrl;w.projects[0].githubSnapshot={...snapshot(),projectId:w.projects[0].id};validateWorkspace(w);return w;};
const server=createProgressServer({root:path.join(root,'dist'),repositories:[repositoryUrl,foreign.repositoryUrl],refresher:{refresh:async()=>{if(mode==='hold')await new Promise(r=>{resume=r;});if(mode==='fail')throw Object.assign(new Error('fixture failure'),{code:'network'});return snapshot(true);}}});
const production=server.listeners('request')[0];server.removeAllListeners('request');
server.on('request',async(req,res)=>{
 if(req.url==='/qa-clock') {
   const html=await readFile(path.join(root,'dist/index.html'),'utf8');
   res.setHeader('Content-Type','text/html;charset=utf-8');
   const controls = sample === 'phase-review' ? '<script type="module" src="/qa-phase-controls.mjs"></script>'
     : sample === 'search-owner-refresh' ? '<script src="/qa-owner-controls.mjs"></script>' : '';
   const clockStyle = sample === 'points' ? '<style>#qa-clock{display:none}</style>' : '';
   res.end(html.replace('<head>','<head>'+clockStyle+'<script src="/qa-clock.mjs"></script>'+controls));
 }
 else if(req.url==='/qa-clock.mjs') {
   res.setHeader('Content-Type','text/javascript;charset=utf-8');
   res.end(await readFile(new URL('./gantt-review-clock.mjs',import.meta.url),'utf8'));
 }
 else if(req.url==='/qa-phase-controls.mjs' && sample==='phase-review') {
   res.setHeader('Content-Type','text/javascript;charset=utf-8');
   res.end(await readFile(new URL('./gantt-review-phase-controls.mjs',import.meta.url),'utf8'));
 }
 else if(req.url==='/qa-owner-controls.mjs' && sample==='search-owner-refresh') {
   res.setHeader('Content-Type','text/javascript;charset=utf-8');
   res.end(await readFile(new URL('./gantt-review-owner-controls.mjs',import.meta.url),'utf8'));
 }
 else if(req.url==='/qa-phase-response' && req.method==='POST' && sample==='phase-review') {
   const chunks=[];
   for await(const chunk of req) chunks.push(chunk);
   const value=Buffer.concat(chunks).toString();
   if (value !== 'true' && value !== 'false') { res.writeHead(400).end(); return; }
   phaseChange = value === 'true';
   res.end('設定した');
 }
 else if(req.url==='/qa-text200') {
   const html=await readFile(path.join(root,'dist/index.html'),'utf8');
   const css='.gantt{font-size:32px}.gantt button,.gantt .task-button,.gantt .summary,.gantt .visible-range{font-size:28px}.gantt h2{font-size:36px}.gantt h3{font-size:30px}.gantt .hint,.gantt .task-progress,.gantt .legend,.gantt .duration,.gantt .dates,.gantt .row-warning,.gantt [data-gantt="alerts"] button{font-size:24px}.gantt .timeline-frame{--name-width:250px}.gantt .row{min-height:110px}.gantt .row.header{min-height:80px}.gantt .bar{top:40px}.gantt .bar.point{top:49px}.gantt dialog{max-width:740px}';
   res.setHeader('Content-Type','text/html;charset=utf-8');res.end(html.replace('</head>','<style>'+css+'</style></head>'));
 }
 else if(req.url==='/qa-review' && ['points','diagnostics','owner-gaps','search','search-unavailable','search-owner-refresh'].includes(sample)) {
   if (sample === 'search-owner-refresh') ownerChange = false;
   res.setHeader('Content-Type','text/html;charset=utf-8');
   res.end('<title>ガントの確認</title><script type="module">localStorage.setItem('+JSON.stringify(STORAGE_KEY)+',await(await fetch("/qa-seed")).text());localStorage.setItem("progress-tool.view.v1",JSON.stringify({tab:"release"}));location.replace("/qa-clock");</script>');
 }
 else if(req.url==='/qa'){res.setHeader('Content-Type','text/html;charset=utf-8');res.end('<title>ガント組込みQA</title><h1>架空データの操作検証</h1><label>サンプル <select id="sample">'+Object.entries(choices).map(([k,v])=>'<option value="'+k+'"'+(k===sample?' selected':'')+'>'+v.label+'</option>').join('')+'</select></label><label>取得応答 <select id="mode"><option value="ok">成功</option><option value="fail">失敗</option><option value="hold">待機</option></select></label><label>進捗率 <input id="progress" type="number" min="0" max="100"></label><button id="apply">応答を設定</button><button id="seed">QAデータを準備して開く</button><button id="saved">保存状態を確認</button><pre id="result"></pre><script>const $=s=>document.querySelector(s);$("#apply").onclick=async()=>{$("#result").textContent=await(await fetch("/qa-state",{method:"POST",body:JSON.stringify({sample:$("#sample").value,mode:$("#mode").value,progress:$("#progress").value===""?null:Number($("#progress").value)})})).text()};$("#seed").onclick=async()=>{localStorage.setItem('+JSON.stringify(STORAGE_KEY)+',await(await fetch("/qa-seed")).text());if(["dependencies","goals","collapse","inherited","audio-plan-ruler","phases","phase-review","diagnostics","owner-gaps"].includes($("#sample").value))localStorage.setItem("progress-tool.view.v1",JSON.stringify({tab:"release"}));location.href=["audio-plan-ruler","phases","phase-review","diagnostics","owner-gaps"].includes($("#sample").value)?"/qa-clock":"/"};$("#saved").onclick=async()=>{const w=JSON.parse(localStorage.getItem('+JSON.stringify(STORAGE_KEY)+')),p=w.projects[0],hash=async v=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(v))))).map(n=>n.toString(16).padStart(2,"0")).join("");$("#result").textContent=JSON.stringify({manual:await hash(p.data),snapshot:await hash(p.githubSnapshot),fetchedAt:p.githubSnapshot.fetchedAt})};</script>');}
 else if(req.url==='/qa-seed'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(seed()));}
 else if(req.url==='/qa-state'&&req.method==='POST'){const chunks=[];for await(const c of req)chunks.push(c);const v=JSON.parse(Buffer.concat(chunks));if(!Object.hasOwn(choices,v.sample)||!['ok','fail','hold'].includes(v.mode)||!(v.progress===null||Number.isInteger(v.progress)&&v.progress>=0&&v.progress<=100)){res.writeHead(400).end();return;}sample=v.sample;mode=v.mode;progress=v.progress;phaseChange=false;resume?.();resume=null;res.end('設定した');}
 else {
   if (sample === 'search-owner-refresh' && req.url === '/api/github/refresh' &&
       req.headers['x-gantt-qa-owner-refresh'] === '1') ownerChange = true;
   production(req,res);
 }
});
server.listen(Number(process.argv[2]),'127.0.0.1',()=>console.log('Gantt QA http://127.0.0.1:'+server.address().port+'/qa'));
