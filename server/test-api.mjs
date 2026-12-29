import { releaseLoad } from './release-load.mjs';
import { releaseSchedule } from './release-schedule.mjs';
import { releaseReadiness } from './test-release-readiness.mjs';
import { planScope } from './test-release-scope.mjs';
import { TestStoreError } from './test-store.mjs';
import { CASE_IMPORT_BODY_LIMIT } from '../dist/testing/case-import-model.mjs';

function readJson(req, limit = 262144, sizeError = 'invalid_request') {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || '')) throw new TestStoreError(415, 'invalid_request');
  if (Number(req.headers['content-length']) > limit) throw new TestStoreError(413, sizeError);
  return new Promise((resolve, reject) => {
    let size = 0, done = false; const chunks = [];
    const timer = setTimeout(() => finish(new TestStoreError(408, 'invalid_request')), 5000);
    function finish(error, value) {
      if (done) return; done = true; clearTimeout(timer);
      req.off('data', data); req.off('end', end); req.off('error', fail); req.off('aborted', fail);
      req.resume(); error ? reject(error) : resolve(value);
    }
    function data(chunk) { size += chunk.length; if (size > limit) finish(new TestStoreError(413, sizeError)); else chunks.push(chunk); }
    function fail() { finish(new TestStoreError(400, 'invalid_request')); }
    function end() { try { finish(null, JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { fail(); } }
    req.on('data', data); req.on('end', end); req.on('error', fail); req.on('aborted', fail);
  });
}

export async function handleTestApi(req, res, pathname, getStore, loadDecisionTables, bugs, params = new URLSearchParams(), reportStore) {
  const send = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));
  const sendPlan = plan => {
    bugs?.annotate([plan]);
    send(200,plan);
  };
  try {
    if (req.headers['x-test-client'] !== '1' || req.method !== 'GET' && req.headers.origin !== `http://${req.headers.host}`) throw new TestStoreError(403, 'forbidden');
    if (pathname === '/api/testing/decision-tables') {
      if (req.method !== 'GET') throw new TestStoreError(405, 'invalid_request');
      try {
        send(200, await loadDecisionTables());
      } catch (error) {
        send(422, { error: 'decision_table_input', message: error.code ? 'デシジョンテーブルの原本を読み込めません。' : error.message });
      }
      return;
    }
    if (pathname === '/api/testing/cases' && req.method === 'GET') { send(200, getStore().load()); return; }
    if (pathname === '/api/testing/coverage') {
      res.setHeader('Cache-Control', 'no-store');
      if (req.method === 'GET') { send(200, getStore().loadCoverage()); return; }
      if (req.method === 'PUT') {
        send(200, getStore().saveCoverage(await readJson(req, 262144, 'coverage_too_large'))); return;
      }
      throw new TestStoreError(405, 'invalid_request');
    }
    if (pathname === '/api/testing/case-imports') {
      if (req.method === 'GET') { send(200, getStore().listCaseImports()); return; }
      if (req.method === 'POST') { send(200, getStore().actOnCaseImport(await readJson(req, CASE_IMPORT_BODY_LIMIT, 'case_import_too_large'))); return; }
      throw new TestStoreError(405, 'invalid_request');
    }
    const undo = pathname.match(/^\/api\/testing\/case-imports\/([1-9]\d{0,14})\/undo$/);
    if (undo) {
      if (req.method !== 'GET') throw new TestStoreError(405,'invalid_request');
      send(200,getStore().previewCaseImportUndo(Number(undo[1]))); return;
    }
    if (pathname === '/api/testing/case-ids' && req.method === 'POST') {
      const body = await readJson(req);
      if (!body || Array.isArray(body) || typeof body !== 'object' || Object.keys(body).length) throw new TestStoreError(400, 'invalid_request');
      send(201, getStore().newCase()); return;
    }
    if (pathname === '/api/testing/cases' && req.method === 'PUT') { const body = await readJson(req); send(200, getStore().save(body)); return; }
    if (pathname === '/api/testing/release-schedule' || pathname === '/api/testing/release-load') {
      if (!['GET','PUT'].includes(req.method)) throw new TestStoreError(405,'invalid_request');
      const load = pathname === '/api/testing/release-load' ? releaseLoad : null;
      const change = req.method === 'PUT' ? await readJson(req,load ? 1500000 : undefined) : undefined;
      send(200,releaseSchedule(getStore,bugs,reportStore,params,change,load));
      return;
    }
    if (pathname === '/api/testing/release-readiness') {
      if (req.method !== 'GET') throw new TestStoreError(405,'invalid_request');
      const result = releaseReadiness(getStore,bugs,params);
      send(result.sources.scope === 'failed' ? 503 : 200,result);
      return;
    }
    const scope = pathname.match(/^\/api\/testing\/plans\/TP-([1-9]\d{0,9})\/release-scope$/);
    if (scope) {
      res.setHeader('Cache-Control','no-store');
      if (!['GET','PUT'].includes(req.method)) throw new TestStoreError(405,'invalid_request');
      const body = req.method === 'PUT' ? await readJson(req, 1500000) : undefined;
      send(200,planScope(getStore().db,Number(scope[1]),body));
      return;
    }
    if (pathname === '/api/testing/plans' && req.method === 'GET') {
      const data = getStore().loadPlans();
      bugs?.annotate(data.plans);
      send(200,data); return;
    }
    if (pathname === '/api/testing/plan-results/bug-link') {
      if (!bugs || req.headers.host !== '127.0.0.1:'+req.socket.localPort) throw new TestStoreError(403,'bug_destination');
      if (req.method === 'GET') { send(200,bugs.candidates()); return; }
      if (req.method !== 'PUT') throw new TestStoreError(405,'invalid_request');
      const body=await readJson(req);
      sendPlan(bugs.link(getStore().db,body)); return;
    }
    if (pathname === '/api/testing/plan-results/bug' && req.method === 'POST') {
      if (!bugs || req.headers.host !== '127.0.0.1:'+req.socket.localPort) throw new TestStoreError(403,'bug_destination');
      const body = await readJson(req, 768000);
      sendPlan(bugs.create(getStore().db,body)); return;
    }
    if (pathname === '/api/testing/plan-ids' && req.method === 'POST') {
      const body = await readJson(req);
      if (!body || Array.isArray(body) || typeof body !== 'object' || Object.keys(body).length) throw new TestStoreError(400, 'invalid_request');
      send(201,getStore().newPlan()); return;
    }
    if (pathname === '/api/testing/plans' && req.method === 'PUT') { const body = await readJson(req); sendPlan(getStore().savePlan(body)); return; }
    if (/^\/api\/testing\/plan-results\/(pass|fail|other|correct|require|retest)$/.test(pathname)) {
      if (req.method !== 'PUT') throw new TestStoreError(405, 'invalid_request');
      const input = await readJson(req);
      const action = {pass:'recordPass', fail:'recordFailure', other:'recordOther', correct:'correctResult',require:'setRetest',retest:'recordRetest'}[pathname.split('/').at(-1)];
      sendPlan(getStore()[action](input));
      return;
    }
    throw new TestStoreError(['/api/testing/cases','/api/testing/case-ids','/api/testing/plans','/api/testing/plan-ids'].includes(pathname) ? 405 : 404, 'invalid_request');
  } catch (error) {
    if (!res.headersSent && !res.destroyed) send(error instanceof TestStoreError ? error.status : 503,
      { error: error instanceof TestStoreError ? error.code : 'store_unavailable', ...(error.current ? { current: error.current } : {}) });
  }
}
