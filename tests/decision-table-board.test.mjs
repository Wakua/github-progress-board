import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createProgressServer } from '../server.mjs';
import { decisionTableWorkbook } from '../dist/testing/decision-table-workbook.mjs';
import { workbookRows, workbookSheets } from './support/stored-workbook.mjs';

const source = [
  '## DT-QA-01 予約',
  '- 種別：統合',
  '',
  '| 区分 | 項目 | 値 | 1 | 2 | 3 |',
  '|---|---|---|---|---|---|',
  '| 必須条件 | 予約の状態 | 予約済み | ○ | ○ | ○ |',
  '| 期待される結果 | 表示 | 予約が残る | ○ | ○ | ○ |',
].join('\n');
const result = (id, status) => ({ id, status, finishedAt: '2026-12-18T01:00:00.000Z',
  file: 'tests/qa.test.mjs', testName: '予約を確認', commit: 'a'.repeat(40) });

test('デシジョンテーブルの取得は読み取り専用で、書き出しは表示した入力版を保持する', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'gpb-dt-board-'));
  const dir = join(temp, 'design');
  const auto = join(dir, '実施結果.json');
  let server;
  try {
    await mkdir(join(dir, 'DT'), { recursive: true });
    await writeFile(join(dir, 'DT', '予約.md'), source);
    const initial = [result('QA-01-1', 'failed'), result('QA-01-2', 'passed'), result('QA-01-2', 'skipped')];
    await writeFile(auto, JSON.stringify(initial));
    server = createProgressServer({ repositories: [], testDataDir: join(temp, 'testing'),
      dataDir: join(temp, 'bugs'), decisionTableDir: dir });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const endpoint = origin + '/api/testing/decision-tables';
    const headers = { 'x-test-client': '1' };
    const response = await fetch(endpoint, { headers });
    assert.equal(response.status, 200);
    const old = await response.json();
    assert.deepEqual(old.tables[0].cases.map(({ id, result }) => [id, result.decision, result.state]), [
      ['QA-01-1', 'D', 'automatic'], ['QA-01-2', '', 'mixed'], ['QA-01-3', '', 'missing'],
    ]);
    assert.equal((await fetch(endpoint)).status, 403);
    assert.equal((await fetch(endpoint + '?name=example', { headers })).status, 403);
    assert.equal((await fetch(endpoint, { method: 'POST', headers: { ...headers, origin } })).status, 405);
    await assert.rejects(stat(join(temp, 'testing')), { code: 'ENOENT' });

    await writeFile(auto, JSON.stringify([result('QA-01-1', 'passed')]));
    const current = await (await fetch(endpoint, { headers })).json();
    assert.notEqual(current.version, old.version);
    assert.equal(current.tables[0].cases[0].result.decision, 'A');
    const exportOf = data => workbookSheets(Buffer.concat(decisionTableWorkbook(data).map(part => Buffer.from(part))));
    const exported = exportOf(old);
    assert.equal(workbookRows(exported.get('目次')).find(({ B }) => B === '入力版').C, old.version);
    const detail = workbookRows(exported.get('DT-QA-01'));
    assert.equal(detail.find(({ B }) => B === 'QA-01-1').C, 'D');
    assert.ok(detail.some(({ F }) => F === '合格・スキップ混在'));
    assert.equal(workbookRows(exportOf(current).get('DT-QA-01')).find(({ B }) => B === 'QA-01-1').C, 'A');

    await writeFile(auto, '{');
    const invalid = await fetch(endpoint, { headers });
    assert.equal(invalid.status, 422);
    assert.deepEqual(await invalid.json(), { error: 'decision_table_input', message: '実施結果.json のJSON形式を確認してください。' });
    await rm(auto);
    const noRun = await (await fetch(endpoint, { headers })).json();
    assert.ok(noRun.tables[0].cases.every(({ result }) => result.state === 'missing'));
    assert.deepEqual(noRun.autoCommits, []);
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await server?.bugClosed;
    await rm(temp, { recursive: true, force: true });
  }
});
