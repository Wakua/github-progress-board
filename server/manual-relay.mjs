import { randomUUID } from 'node:crypto';

// A browser holds one request open while the user allows CLI access.
// No workspace, token or command is written to disk. Never queue writes for a future connection.
export function createManualRelay() {
  const waiting=new Map(), active=new Map();
  return async function serve(req,res,path,origin) {
    const send=(status,body)=>res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(body));
    const token=req.headers['x-manual-session'];
    const command=path==='/api/manual-plan/command';
    if (req.method!=='POST' || !/^application\/json$/i.test(req.headers['content-type'] || '') ||
        typeof token!=='string' || !/^[a-f0-9]{64}$/.test(token) ||
        (command ? req.headers.origin!==undefined || req.headers['sec-fetch-site'] : req.headers.origin!==origin)) {
      return send(403,{error:'接続を確認してください。'});
    }
    const id=origin+' '+token;
    const chunks=[];
    let size=0;
    const limit=command ? 128*1024 : 16*1024*1024;
    for await (const chunk of req) {
      size+=chunk.length;
      if (size>limit) return send(413,{error:'データが大きすぎます。'});
      chunks.push(chunk);
    }
    let body;
    try { body=JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { return send(400,{error:'JSONを確認してください。'}); }

    if (path==='/api/manual-plan/poll') {
      if (waiting.has(id) || active.has(id) || waiting.size>=32) return send(409,{error:'接続中です。'});
      const deliver=message=>{
        if (waiting.get(id)!==deliver) return;
        waiting.delete(id);
        clearTimeout(timer);
        send(200,message);
      };
      const timer=setTimeout(()=>deliver(null),12000);
      waiting.set(id,deliver);
      res.once('close',()=>{
        clearTimeout(timer);
        if(waiting.get(id)===deliver) waiting.delete(id);
      });
      return;
    }
    if (command) {
      const deliver=waiting.get(id);
      if (!deliver) return send(409,{error:'接続待ちです。対象の画面と接続キーを確認してください。'});
      const requestId=randomUUID();
      const timer=setTimeout(()=>{
        active.delete(id);
        send(504,{error:'結果が不明です。一覧を再取得してください。'});
      },15000);
      active.set(id,{requestId,finish:result=>{
        active.delete(id);
        clearTimeout(timer);
        send(200,result);
      }});
      deliver({requestId,command:body,expires:Date.now()+10000});
      return;
    }
    const current=active.get(id);
    if (path!=='/api/manual-plan/result' || !current || current.requestId!==body?.requestId) {
      return send(404,{error:'接続が終了しました。'});
    }
    current.finish(body.result);
    send(200,null);
  };
}
