import { assignmentWarnings } from './manual-availability.mjs';
import { findProject } from './workspace.mjs';
import { applyManualPlan, listManualPlan, manualRevision } from './manual-plan.mjs';

// 中継先の16MiB制限にはリクエストIDと外側のJSONも含まれる。
export function checkManualReply(result) {
  if (new Blob([JSON.stringify(result)]).size > 16*1024*1024 - 128) {
    throw new Error('重複の警告を含む応答が大きすぎます。画面で計画を確認してください。');
  }
  return result;
}

export function startManualSession({projectId,store,save,notify}) {
  const key=Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join('');
  const controller=new AbortController();
  const {signal}=controller;
  const stop=()=>controller.abort();
  const lifetime = 30 * 60 * 1000;
  const until = Date.now() + lifetime;
  const valid=()=>!signal.aborted && Date.now() < until && !store.status().readOnly && store.snapshot().selectedProjectId===projectId;
  const live=expires=>{
    if (!valid() || Date.now()>expires) throw new Error('接続が終了しました。');
  };
  async function run({command,expires}) {
    live(expires);
    if(command?.projectId!==projectId) throw new Error('接続したプロジェクトと一致しません。');
    const snapshot=store.snapshot();
    if(command.action==='list') return checkManualReply(await listManualPlan(snapshot,projectId));
    if(command.action!=='apply') throw new Error('list または apply を指定してください。');
    const current=findProject(snapshot,projectId).data;
    if(await manualRevision(current)!==command.revision) throw new Error('計画の版が変わりました。一覧を再取得してください。');
    let ids, warnings;
    live(expires);
    await save(draft=>{
      live(expires);
      if(JSON.stringify(findProject(draft,projectId).data)!==JSON.stringify(current)) {
        throw new Error('計画が変更されました。一覧を再取得してください。');
      }
      ids=applyManualPlan(draft,projectId,command.operations);
      warnings=assignmentWarnings(findProject(draft,projectId).data);
      checkManualReply({ids,projectId,revision:'0'.repeat(64),assignmentWarnings:warnings});
      live(expires);
    });
    const saved=findProject(store.snapshot(),projectId).data;
    return {ids,projectId,revision:await manualRevision(saved),assignmentWarnings:warnings};
  }
  async function post(path,data) {
    const response=await fetch('/api/manual-plan/'+path,{
      method:'POST',mode:'same-origin',redirect:'error',cache:'no-store',signal,
      headers:{'Content-Type':'application/json','X-Manual-Session':key},body:JSON.stringify(data)
    });
    if(!response.ok) throw new Error('通信に失敗しました。');
    return response.json();
  }
  async function serve() {
    while(valid()) {
      const message=await post('poll',{});
      if(!message) continue;
      let result;
      try { result=await run(message); }
      catch(error) { result={error:error.message}; }
      await post('result',{requestId:message.requestId,result});
    }
  }
  const timeout=setTimeout(stop,lifetime);
  const strip=document.createElement('div');
  strip.className='actions manual-connection';
  strip.innerHTML='<span>CLI接続中</span><button class="button secondary" type="button">接続キーをコピー</button><button type="button" class="button secondary">切断</button>';
  document.querySelector('.entry-top').before(strip);
  strip.querySelector('span').textContent='CLI接続中 · '+projectId;
  const copy=strip.querySelector('button');
  copy.focus();
  copy.onclick=async()=>{
    try { await navigator.clipboard.writeText(key); notify('接続キーをコピーしました。'); }
    catch { notify('ブラウザーのクリップボードの許可を確認してください。'); }
  };
  strip.lastElementChild.onclick=stop;
  window.addEventListener('pagehide',stop,{once:true});
  signal.addEventListener('abort',()=>{
    window.removeEventListener('pagehide',stop);
    if (strip.contains(document.activeElement)) document.querySelector('.entry-tools summary')?.focus();
    strip.remove();
    clearTimeout(timeout);
  },{once:true});
  serve().catch(()=>{ if(!signal.aborted) notify('CLIとの接続が切れました。一覧で保存結果を確認してください。'); }).finally(stop);
  return {stop,projectId,signal};
}
