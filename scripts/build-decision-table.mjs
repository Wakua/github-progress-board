import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { combineResults, coverageMarkdown, parseManualResults, readDecisionTables } from './decision-table-data.mjs';

const colors = {
  ink: '#172E39', dark: '#103C38', pale: '#DCEFE8', rule: '#EFF3F7', link: '#075DAA',
  blue: '#102C50', blueFill: '#E3EDFF', blueText: '#1455B5', teal: '#00665D',
  gold: '#FFE7AE', brown: '#803F04', red: '#8D3217', redFill: '#FBE9E3', gray: '#495F73', paper: '#F7F4EB',
};
const verdicts = { A: '合格', D: '不合格', E: '実施不可', Z: 'ケース不備' };
const labels = ['前提データ', '操作', '出典'];

function range(sheet, row, col, height = 1, width = 1) {
  return sheet.getRangeByIndexes(row - 1, col - 1, height, width);
}

function line(sheet, row, values) {
  range(sheet, row, 2, 1, values.length).values = [values.map(value => needsLiteralText(value) ? null : value)];
  values.forEach((value, index) => {
    // Range.values interprets = as a formula and removes the apostrophe from '=.
    if (needsLiteralText(value)) sheet.writeTransferredCell(row - 1, index + 1, { dt: 3, v: value, p: [] });
  });
}

function needsLiteralText(value) {
  return typeof value === 'string' && (value.startsWith('=') || value.startsWith("'="));
}

function isOptionalGroup(group) {
  return group === 'オプション条件' || group === 'オプション条件（操作）';
}

function band(sheet, row, values, color = colors.dark) {
  line(sheet, row, values);
  const format = range(sheet, row, 2, 1, values.length).format;
  format.fill = color;
  format.font.color = '#FFFFFF';
  format.font.bold = true;
  format.rowHeight = 24;
}

function link(sheet, row, col, target, label) {
  const cell = range(sheet, row, col);
  cell.formulas = [[`=HYPERLINK("#${target}","${label}")`]];
  cell.format.font.color = colors.link;
  cell.format.font.underline = 'single';
}

function init(sheet, widths) {
  sheet.showGridLines = false;
  [3, ...widths].forEach((width, index) => {
    range(sheet, 1, index + 1).format.columnWidth = width;
  });
}

function heading(sheet, row, title, width, fill = colors.pale, ink = colors.ink) {
  range(sheet, row, 2, 1, width).merge();
  line(sheet, row, [title]);
  const format = range(sheet, row, 2, 1, width).format;
  format.fill = fill;
  format.font.bold = true;
  format.font.size = 16;
  format.font.color = ink;
  format.rowHeight = 32;
}

function body(sheet, row, values, widths, tint) {
  line(sheet, row, values);
  const format = range(sheet, row, 2, 1, values.length).format;
  format.wrapText = true;
  format.verticalAlignment = 'center';
  if (tint) format.fill = colors.rule;
  const lines = values.map((value, index) => String(value ?? '').split('\n').reduce((total, item) => {
    const length = [...item].reduce((size, char) => size + (char.codePointAt(0) > 255 ? 2 : 1), 0);
    return total + Math.max(1, Math.ceil(length / (widths[index] - 3)));
  }, 0));
  format.rowHeight = Math.min(409, Math.max(21, Math.max(...lines) * 15 + 6));
}

function labeled(sheet, row, label, value, widths, width = 5) {
  const valueWidth = widths.slice(1, width).reduce((total, size) => total + size, 0);
  range(sheet, row, 3, 1, width - 1).merge();
  body(sheet, row, [label, value || '未記録'], [widths[0], valueWidth], true);
  range(sheet, row, 2).format.font.bold = true;
}

function selected(field, index) {
  return field.values.flatMap(({ value, marks }) => {
    const mark = marks[index].trim();
    return mark === '○' ? [value] : mark ? [mark] : [];
  }).join('\n');
}

function resultRows(sheet, header, cases, environment, widths) {
  const width = widths.length;
  heading(sheet, header, '判定と実施記録', width);
  link(sheet, header + 1, 2, `'${sheet.name}'!B2`, '比較表に戻る');
  labeled(sheet, header + 2, 'テスト環境', environment, widths, width);
  const resultWidths = [...widths.slice(0, 4), widths.slice(4).reduce((total, size) => total + size, 0)];
  band(sheet, header + 4, ['ケースID', '判定', '担当者', '実施日', 'コメント', ...Array(width - 5).fill('')]);
  if (width > 5) range(sheet, header + 4, 6, 1, width - 4).merge();
  cases.forEach(({ id, result }, index) => {
    const row = header + 5 + index;
    const serial = result.date ? Date.parse(result.date + 'T00:00:00Z') / 86400000 + 25569 : null;
    body(sheet, row, [id, result.decision || null, result.performer, serial, result.comment], resultWidths, index % 2 === 0);
    if (width > 5) range(sheet, row, 6, 1, width - 4).merge();
    range(sheet, row, 5).setNumberFormat('yyyy-mm-dd');
    if (result.decision === 'D') range(sheet, row, 3).format.font.color = '#9F2633';
  });
  return header + 5;
}

function emphasize(cell, fill, color) {
  cell.format.fill = fill;
  cell.format.font.color = color;
  cell.format.font.bold = true;
}

function groupLabel(sheet, first, after, label, fill, color) {
  const target = range(sheet, first, 2, after - first);
  if (after - first > 1) target.merge();
  line(sheet, first, [label]);
  emphasize(target, fill, color);
  target.format.horizontalAlignment = 'center';
  target.format.verticalAlignment = 'center';
  target.format.wrapText = true;
}

function comparisonRows(table) {
  const { fields, cases } = table;
  const groups = [
    { label: '条件', fill: colors.pale, ink: colors.dark, rows: [] },
    { label: '期待結果', fill: colors.dark, ink: '#FFFFFF', rows: [] },
    { label: '確認件数', fill: colors.gold, ink: colors.brown, rows: [] },
    { label: 'ケース情報', fill: colors.rule, ink: colors.gray, rows: [] },
  ];
  for (const field of fields) {
    const values = cases.map((_, index) => selected(field, index));
    if (field.group === '期待される結果') {
      const counts = values.map(value => value.match(/^隠す(\d+)・外す(\d+)・残す(\d+)$/u));
      if (field.item === '確認の件数' && counts.every(Boolean)) {
        ['一覧から隠す', '計画から外す', '残す'].forEach((item, index) => {
          groups[2].rows.push({ item, values: counts.map(match => Number(match[index + 1])) });
        });
      } else {
        groups[1].rows.push({ item: field.item, values });
      }
    } else if (field.group === 'ケース情報') {
      if (field.item !== '備考') groups[3].rows.push({ item: field.item, values });
    } else {
      const item = field.item + (isOptionalGroup(field.group) ? '（任意）' : '');
      groups[0].rows.push({ item, values });
    }
  }
  return groups.filter(({ rows }) => rows.length);
}

function fillComparison(sheet, row, table, widths) {
  band(sheet, row++, ['ケースID', '', '', ...table.cases.map(({ id }) => id)]);
  range(sheet, row - 1, 2, 1, 3).merge();
  for (const [index, group] of comparisonRows(table).entries()) {
    if (index) range(sheet, row++, 2).format.rowHeight = 5;
    const first = row;
    const available = widths[1] + widths[2];
    for (const { item, values } of group.rows) {
      const stripe = (row - first) % 2 === 1;
      body(sheet, row, ['', item, '', ...values], [widths[0], available, ...widths.slice(2)], stripe);
      range(sheet, row, 3, 1, 2).merge();
      range(sheet, row, 3).format.font.bold = true;
      const comparable = values.filter(value => value && !String(value).startsWith('ー'));
      values.forEach((value, column) => {
        const cell = range(sheet, row, column + 5);
        cell.format.horizontalAlignment = 'center';
        if (typeof value === 'number') {
          cell.setNumberFormat('0" 件"');
          if (value > 0) emphasize(cell, colors.pale, colors.teal);
        } else if (group.label === '期待結果' && comparable.length === values.length && comparable.length >= 3 &&
            new Set(comparable).size === 2 && comparable.filter(other => other === value).length === 1) {
          emphasize(cell, colors.gold, colors.brown);
        } else if (group.label === '期待結果' && comparable.includes(value)) {
          cell.format.font.bold = true;
        }
      });
      row++;
    }
    groupLabel(sheet, first, row, group.label, group.fill, group.ink);
  }
  return row;
}

function shadeVerdicts(sheet, row, cases, resultStart, theme) {
  band(sheet, row, ['判定', '', '', ...cases.map(() => '')], theme);
  range(sheet, row, 2, 1, 3).merge();
  cases.forEach(({ result }, index) => {
    const cell = range(sheet, row, 5 + index);
    const ref = '$C' + (resultStart + index);
    const empty = result.state === 'mixed' ? '合格・スキップ混在' : '未実施';
    cell.formulas = [[`=IF(${ref}="","${empty}",${ref}&"（"&IF(${ref}="A","合格",IF(${ref}="D","不合格",IF(${ref}="E","実施不可","ケース不備")))&"）")`]];
    const position = cell.address.split('!').at(-1);
    cell.format.horizontalAlignment = 'center';
    cell.format.wrapText = true;
    cell.format.rowHeight = 30;
    for (const [condition, fill, color] of [
      [`LEFT(${position},1)="A"`, colors.pale, colors.teal],
      [`OR(LEFT(${position},1)="D",LEFT(${position},1)="E",LEFT(${position},1)="Z")`, colors.redFill, colors.red],
      [`OR(${position}="未実施",${position}="合格・スキップ混在")`, colors.gold, colors.brown],
    ]) cell.conditionalFormats.addCustom('=' + condition, { fill, font: { color, bold: true } });
    const fill = result.decision === 'A' ? colors.pale : result.decision ? colors.redFill : colors.gold;
    const ink = result.decision === 'A' ? colors.teal : result.decision ? colors.red : colors.brown;
    emphasize(cell, fill, ink);
  });
}

function fillMatrix(sheet, matrix, table, widths, width) {
  heading(sheet, matrix, '設計レビュー ／ 条件マトリクス', width, colors.blue, '#FFFFFF');
  groupLabel(sheet, matrix + 1, matrix + 2, '● 該当する値', colors.blueFill, colors.blueText);
  link(sheet, matrix + 1, 3, `'${sheet.name}'!B2`, '比較表に戻る');
  band(sheet, matrix + 3, ['区分', '項目', '値', ...table.cases.map(({ id }) => id)], colors.blue);
  let row = matrix + 4;
  const groups = [...new Set(table.fields.map(({ group }) => group))];
  for (const group of groups) {
    const fields = table.fields.filter(field => field.group === group);
    const expected = group === '期待される結果';
    const groupStart = row;
    for (const field of fields) {
      const itemStart = row;
      for (const { value, marks } of field.values) {
        const item = field.item === '備考' ? '設計時の備考' : field.item;
        body(sheet, row, ['', item, value, ...marks.map(mark => mark === '○' ? '●' : mark)], widths, row % 2 === 0);
        marks.forEach((mark, index) => {
          const cell = range(sheet, row, 5 + index);
          cell.format.horizontalAlignment = 'center';
          if (mark === '○') emphasize(cell, expected ? colors.pale : colors.blueFill, expected ? colors.teal : colors.blueText);
        });
        row++;
      }
      const column = range(sheet, itemStart, 3, row - itemStart);
      if (row - itemStart > 1) column.merge();
      emphasize(column, expected ? colors.pale : colors.blueFill, colors.ink);
    }
    const groupFill = expected ? colors.teal : isOptionalGroup(group) ? '#405B8B' : colors.blueText;
    groupLabel(sheet, groupStart, row, group, groupFill, '#FFFFFF');
  }
  const hasOutsideScope = table.fields.some(field => field.values.some(({ marks }) => marks.some(mark => mark.startsWith('ー'))));
  if (hasOutsideScope) labeled(sheet, row++, '記号', '「ー」はそのケースでは確認しない項目。空欄はその値を選んでいないことを示す。', widths, width);
  for (const note of table.notes) labeled(sheet, row++, '設計メモ', note, widths, width);
  return row;
}

function fillTable(sheet, table, environment) {
  const { cases, metadata } = table;
  const caseWidth = cases.length <= 2 ? 34 : cases.length <= 4 ? 24 : cases.length <= 6 ? 22 : 19;
  const widths = [14, 22, 23, ...Array(Math.max(2, cases.length)).fill(caseWidth)];
  const width = widths.length;
  init(sheet, widths);
  line(sheet, 2, ['', '', table.id]);
  link(sheet, 2, 2, "'目次'!B2", '全体集計へ');
  const title = table.title;
  heading(sheet, 3, title, width, colors.paper, colors.dark);
  labels.forEach((label, index) => labeled(sheet, 4 + index, label,
    label === '出典' ? [metadata[label], 'DT/' + table.filename].filter(Boolean).join('　') : metadata[label], widths, width));
  labeled(sheet, 7, '設計時の種別', metadata.種別, widths, width);
  const verdictRow = fillComparison(sheet, 9, table, widths);
  const matrix = verdictRow + 3;
  const matrixVerdict = fillMatrix(sheet, matrix, table, widths, width);
  const resultHeader = matrixVerdict + 3;
  const resultStart = resultRows(sheet, resultHeader, cases, environment, widths);
  shadeVerdicts(sheet, verdictRow, cases, resultStart, colors.dark);
  shadeVerdicts(sheet, matrixVerdict, cases, resultStart, colors.blue);
  link(sheet, 2, 3, `'${sheet.name}'!B${resultHeader}`, '判定と実施記録');
  link(sheet, 2, 5, `'${sheet.name}'!B${matrix}`, '設計レビュー ↓');
  return { resultStart, matrix };
}

function fillIndex(sheet, tables, layouts) {
  const widths = [15, 39, 10, 11, 11, 13, 13, 12, 14, 15];
  init(sheet, widths);
  heading(sheet, 2, 'デシジョンテーブル ／ 全体集計', widths.length, colors.dark, '#FFFFFF');
  const first = 9;
  const last = first + tables.length - 1;
  const totalCards = [
    [2, 1, '表', `COUNTA(B${first}:B${last})`, colors.rule, colors.ink, '0" 表"'],
    [3, 1, 'ケース', `SUM(D${first}:D${last})`, colors.blueFill, colors.blueText, '0" 件"'],
    [4, 2, '合格', `SUM(E${first}:E${last})`, colors.pale, colors.teal, '0" 件"'],
    [6, 3, '不合格・実施不可・不備', `SUM(F${first}:H${last})`, colors.redFill, colors.red, '0" 件"'],
    [9, 3, '未実施・判定保留', `SUM(I${first}:I${last})`, colors.gold, colors.brown, '0" 件"'],
  ];
  for (const [col, count, label, sum, fill, ink, format] of totalCards) {
    for (const [row, value] of [[4, label], [5, '=' + sum]]) {
      const cell = range(sheet, row, col, 1, count);
      if (count > 1) cell.merge();
      if (row === 4) range(sheet, row, col).values = [[value]];
      else range(sheet, row, col).formulas = [[value]];
      emphasize(cell, fill, ink);
      cell.format.horizontalAlignment = 'center';
      cell.format.rowHeight = row === 4 ? 22 : 29;
      if (row === 5) {
        cell.setNumberFormat(format);
        cell.format.font.size = 15;
      }
    }
  }
  range(sheet, 6, 2, 1, widths.length).merge();
  body(sheet, 6, ['判定記号　A 合格　／　D 不合格　／　E 実施不可　／　Z ケース不備　／　空欄 未実施・判定保留'],
    [widths.reduce((total, value) => total + value, 0)], true);
  band(sheet, first - 1, ['表ID', '確認すること', 'ケース数', 'A 合格', 'D 不合格', 'E 実施不可', 'Z ケース不備', '判定なし', '比較表', '設計レビュー']);
  emphasize(range(sheet, first - 1, 11), colors.blue, '#FFFFFF');
  tables.forEach((table, index) => {
    const row = first + index;
    const { resultStart, matrix } = layouts[index];
    body(sheet, row, [table.id, table.title, table.cases.length, null, null, null, null, null, null, null], widths, index % 2 === 1);
    const source = `'${table.id}'!$C$${resultStart}:$C$${resultStart + table.cases.length - 1}`;
    const counts = range(sheet, row, 5, 1, 5);
    counts.formulas = [[...Object.keys(verdicts).map(code => `=COUNTIF(${source},"${code}")`),
      `=D${row}-SUM(E${row}:H${row})`]];
    counts.setNumberFormat('0;[Red](0);"–"');
    range(sheet, row, 4, 1, 6).format.horizontalAlignment = 'center';
    emphasize(range(sheet, row, 10), colors.pale, colors.link);
    emphasize(range(sheet, row, 11), colors.blueFill, colors.link);
    link(sheet, row, 10, `'${table.id}'!B2`, '比較表 ›');
    link(sheet, row, 11, `'${table.id}'!B${matrix}`, 'レビュー ›');
  });
  range(sheet, first, 9, tables.length).conditionalFormats.addCustom(`=I${first}>0`,
    { fill: colors.gold, font: { color: colors.brown, bold: true } });
}

async function optionalFile(path, required) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (!required && error.code === 'ENOENT') return null;
    throw error;
  }
}

async function identity(path) {
  try {
    return await stat(path, { bigint: true });
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function protectInputs(destinations, inputs) {
  const key = path => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path);
  for (const destination of destinations) {
    const output = await identity(destination);
    for (const input of inputs) {
      const source = await identity(input);
      if (key(destination) === key(input) || (source && output && source.dev === output.dev && source.ino === output.ino)) {
        throw new Error('出力先が入力と重なっています: ' + destination);
      }
    }
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    directory: { type: 'string' }, auto: { type: 'string' }, manual: { type: 'string' },
    'output-dir': { type: 'string' }, environment: { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('node scripts/build-decision-table.mjs --directory <DT の親> --output-dir <出力先> [--auto <JSON>] [--manual <結果.md>] [--environment <テスト環境>]');
    return;
  }
  if (!values.directory || !values['output-dir']) throw new Error('--directory と --output-dir を指定してください。');
  const out = resolve(values['output-dir']);
  const xlsx = join(out, 'デシジョンテーブル.xlsx');
  const coverage = join(out, '網羅の確認.md');
  const manualPath = values.manual ?? join(values.directory, '結果.md');
  const [originals, auto, manual] = await Promise.all([
    readDecisionTables(values.directory),
    values.auto ? readFile(values.auto, 'utf8') : null,
    optionalFile(manualPath, Boolean(values.manual)),
  ]);
  await protectInputs([xlsx, coverage], [
    ...new Set(originals.map(({ filename }) => join(values.directory, 'DT', filename))),
    manualPath, ...(values.auto ? [values.auto] : []),
  ]);
  const tables = combineResults(originals, auto !== null ? JSON.parse(auto.replace(/^\uFEFF/, '')) : [],
    manual === null ? new Map() : parseManualResults(manual.replace(/^\uFEFF/, '')));
  const module = process.env.ARTIFACT_TOOL_MODULE
    ? pathToFileURL(resolve(process.env.ARTIFACT_TOOL_MODULE)).href : '@oai/artifact-tool';
  const { Workbook, SpreadsheetFile } = await import(module);
  const book = Workbook.create({ defaultFont: 'Yu Gothic' });
  const index = book.worksheets.add('目次');
  const sheets = tables.map(({ id }) => book.worksheets.add(id));
  const layouts = sheets.map((sheet, position) => fillTable(sheet, tables[position], values.environment));
  fillIndex(index, tables, layouts);
  book.recalculate();

  await mkdir(out, { recursive: true });
  const temporary = join(out, '.dt-' + randomUUID());
  const workbookFile = temporary + '.xlsx';
  const coverageFile = temporary + '.md';
  try {
    await (await SpreadsheetFile.exportXlsx(book)).save(workbookFile);
    await writeFile(coverageFile, coverageMarkdown(tables), 'utf8');
    await rename(workbookFile, xlsx);
    await rename(coverageFile, coverage);
  } finally {
    await rm(workbookFile, { force: true });
    await rm(workbookFile + '.inspect.ndjson', { force: true });
    await rm(coverageFile, { force: true });
  }
  console.log(xlsx);
  console.log(coverage);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
