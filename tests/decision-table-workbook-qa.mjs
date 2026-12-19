import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const repo = fileURLToPath(new URL('../', import.meta.url));
const location = process.env.ARTIFACT_TOOL_MODULE
  ? pathToFileURL(resolve(process.env.ARTIFACT_TOOL_MODULE)).href : '@oai/artifact-tool';
const { FileBlob, SpreadsheetFile } = await import(location);

function recordRow(sheet, caseId) {
  const used = sheet.getUsedRange();
  const row = used.values.findIndex(([id]) => id === caseId);
  assert.notEqual(row, -1, caseId + ' の実施記録がありません。');
  return used.getRow(row);
}

test('Markdownの不合格と入力どおりのコメントを保存し、比較表に任意条件を示す', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gpb-dt-workbook-'));
  try {
    await cp(join(repo, 'docs', 'verification', '296', 'DT'), join(dir, 'DT'), { recursive: true });
    const manual = join(dir, '結果.md');
    const template = await readFile(join(repo, 'docs', 'verification', '298', '結果.md'), 'utf8');
    const input = template +
      "| CI-21-1 | D | 田中 | 2026-12-19 | '=1+1\n" +
      'CI-21-2 | A | 佐藤 | 2026-12-19 | =1+1\n' +
      "| QA-01-1 | A | 鈴木 | 2026-12-19 | '先頭に引用符 |";
    await writeFile(manual, input);
    await writeFile(join(dir, 'DT', '05_QA.md'), [
      '## DT-QA-01 引用符の確認',
      '- 種別：手のケース',
      '',
      '区分 | 項目 | 値 | 1',
      '--- | --- | --- | ---',
      '期待される結果 | コメント | 引用符が残る | ○',
    ].join('\n'));
    const output = join(dir, 'out');
    const args = [join(repo, 'scripts', 'build-decision-table.mjs'), '--directory', dir, '--output-dir', output];
    execFileSync(process.execPath, args, { stdio: 'pipe' });
    const path = join(output, 'デシジョンテーブル.xlsx');
    const saved = await readFile(path);
    const book = await SpreadsheetFile.importXlsx(await FileBlob.load(path));
    const hands = book.worksheets.getItem('DT-CI-21');
    const first = recordRow(hands, 'CI-21-1');
    const second = recordRow(hands, 'CI-21-2');
    assert.deepEqual(first.values[0].slice(0, 3), ['CI-21-1', 'D', '田中']);
    assert.deepEqual(second.values[0].slice(0, 3), ['CI-21-2', 'A', '佐藤']);
    assert.equal(first.values[0][4], "'=1+1");
    assert.equal(second.values[0][4], '=1+1');
    assert.equal(first.formulas[0][4], '');
    assert.equal(second.formulas[0][4], '');

    const qa = book.worksheets.getItem('DT-QA-01');
    const quote = recordRow(qa, 'QA-01-1');
    assert.equal(quote.values[0][4], "'先頭に引用符");
    assert.equal(quote.formulas[0][4], '');
    assert.ok(qa.getUsedRange().values.flat().includes('引用符が残る'));
    const labels = id => book.worksheets.getItem(id).getUsedRange().values.map(([, label]) => label);
    assert.ok(labels('DT-CI-09').includes('ファイルの選び方（任意）'));
    assert.ok(labels('DT-CI-10').includes('プレビュー後の操作（任意）'));

    await writeFile(manual, input + '\nCI-21-2 D 佐藤');
    assert.throws(() => execFileSync(process.execPath, args, { stdio: 'pipe' }), error => {
      assert.equal(error.status, 1);
      assert.match(error.stderr.toString('utf8'), /結果\.md.*列数.*CI-21-2/u);
      return true;
    });
    assert.deepEqual(await readFile(path), saved);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
