import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

async function main() {
  const {values,positionals}=parseArgs({allowPositionals:true,options:{
    project:{type:'string'},revision:{type:'string'},url:{type:'string'},help:{type:'boolean'}
  }});
  const [action]=positionals;
  if(values.help) {
    console.log('node scripts/manual-plan.mjs list --project ID [--url http://127.0.0.1:4319]\n'+
      'node scripts/manual-plan.mjs apply --project ID --revision VERSION < changes.json\n'+
      '接続キーは環境変数 MANUAL_PLAN_TOKEN に設定します。操作一覧は docs/manual-plan.md を参照してください。');
    return;
  }
  if(!values.project || positionals.length!==1 || !['list','apply'].includes(action)) throw new Error('操作と --project を指定してください。');
  const url=new URL(values.url || 'http://127.0.0.1:4319');
  if(url.protocol!=='http:' || !['127.0.0.1','localhost'].includes(url.hostname) ||
     !url.port || url.username || url.password || url.pathname!=='/' || url.search || url.hash) throw new Error('ローカルのURLを確認してください。');
  const token=process.env.MANUAL_PLAN_TOKEN;
  if(!/^[0-9a-f]{64}$/.test(token||'')) throw new Error('画面で接続を許可し、MANUAL_PLAN_TOKEN を設定してください。');
  const command={action,projectId:values.project};
  if(action==='apply'){
    if(!/^[0-9a-f]{64}$/.test(values.revision||'')) throw new Error('list で得た --revision が必要です。');
    command.revision=values.revision;
    let input='';
    process.stdin.setEncoding('utf8');
    for await(const chunk of process.stdin){
      input+=chunk;
      if(input.length>131072) throw new Error('入力が大きすぎます。');
    }
    try { command.operations=JSON.parse(input.replace(/^\uFEFF/,'')); }
    catch { throw new Error('標準入力にJSON配列を指定してください。'); }
  }
  for (let attempt=0;attempt<6;attempt++) {
    let response,result;
    try {
      response=await fetch(new URL('/api/manual-plan/command',url),{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(18000),
        headers:{'Content-Type':'application/json','X-Manual-Session':token},body:JSON.stringify(command)
      });
      result=await response.json();
    } catch {throw new Error('通信結果が不明です。接続先を確認し、list で現在の計画を確認してください。');}
    // A 409 is the only response that guarantees the browser did not receive a command.
    if(response.status===409 && attempt<5){await delay(150);continue;}
    if(!response.ok || result?.error) throw new Error(result?.error || '接続先を確認してください。');
    if(result?.projectId!==values.project || !result.revision) throw new Error('応答を確認できません。保存結果を一覧で確認してください。');
    console.log(JSON.stringify(result));
    return;
  }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
