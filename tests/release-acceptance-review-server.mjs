// Isolated browser QA with fictional data. Every initial visit starts with the same records.
import { once } from 'node:events';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createProgressServer } from '../server.mjs';
import { attachSnapshot } from '../dist/github-snapshot.mjs';
import { STORAGE_KEY } from '../dist/workspace.mjs';
import { repositoryUrl } from './gantt-fixture.mjs';
import { qaWorkspace } from './local-github-fixture.mjs';
import { releaseAcceptanceSnapshot } from './release-acceptance-fixture.mjs';

export async function startReleaseAcceptanceReview(port = 0) {
  const requestMode = new AsyncLocalStorage();
  const html = await readFile(new URL('../dist/index.html',import.meta.url),'utf8');
  // The real refresh button changes the simulated GitHub response for this browser only.
  // Startup and visibility refreshes keep returning the browser's current fixture.
  const page = html.replace('<head>', '<head><script>document.addEventListener("click", event=>{' +
    'if(event.target.closest(\'[data-action="refresh-local-github"]\')) document.cookie="qa-acceptance=refreshed;path=/;SameSite=Strict";' +
    '},true)</script>');
  const server = createProgressServer({
    repositories:[repositoryUrl],
    refresher:{ refresh:async () => releaseAcceptanceSnapshot(requestMode.getStore()) }
  });
  const production = server.listeners('request')[0];
  server.removeAllListeners('request');
  server.on('request', (request, response) => {
    const legacy = request.url === '/qa-legacy';
    if (request.url === '/') {
      response.writeHead(200, {'Content-Type':'text/html;charset=utf-8', 'Cache-Control':'no-store'});
      return response.end(page);
    }
    if (request.url !== '/qa-review' && !legacy) {
      const cookie = (request.headers.cookie ?? '').split('; ').find(value => value.startsWith('qa-acceptance='));
      return requestMode.run({legacy:cookie === 'qa-acceptance=legacy', refreshed:cookie === 'qa-acceptance=refreshed'},
        () => production(request, response));
    }
    const workspace = qaWorkspace();
    workspace.projects = workspace.projects.slice(0, 1);
    workspace.projects[0].repositoryUrl = repositoryUrl;
    attachSnapshot(workspace.projects[0], releaseAcceptanceSnapshot({legacy}));
    const data = JSON.stringify(JSON.stringify(workspace)).replaceAll('<', '\\u003c');
    response.writeHead(200, {'Content-Type':'text/html;charset=utf-8', 'Cache-Control':'no-store',
      'Set-Cookie':'qa-acceptance=' + (legacy ? 'legacy' : 'initial') + '; Path=/; SameSite=Strict'});
    response.end('<!doctype html><meta charset="utf-8"><title>リリースの確認</title><script>localStorage.setItem(' +
      JSON.stringify(STORAGE_KEY) + ',' + data + ');localStorage.setItem("progress-tool.view.v1",\'{"tab":"release"}\');location.replace("/");</script>');
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return { server, base:'http://127.0.0.1:' + server.address().port };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {base} = await startReleaseAcceptanceReview(Number(process.argv[2] ?? 0));
  console.log(base + '/qa-review');
}
