import { createSpreadsheet, spreadsheet, xmlText } from './spreadsheet-package.mjs';

const cellWidth = (column, spanning) => spanning ? 48 : column ? 34 : 9;
const maxLinesPerRow = 20;
const lineBreak = /\r\n?|\n/;

function splitCell(text, width) {
  const parts = [];
  let part = '', lines = 0;
  for (const line of text.matchAll(/([^\r\n]*)(\r\n?|\n|$)/g)) {
    if (!line[0]) continue;
    const characters = Array.from(line[1]);
    let offset = 0;
    do {
      const end = Math.min(characters.length, offset + (maxLinesPerRow - lines) * width);
      part += characters.slice(offset, end).join('');
      lines += Math.max(1, Math.ceil((end - offset) / width));
      if (end === characters.length) part += line[2];
      if (lines === maxLinesPerRow) {
        parts.push(part);
        part = '';
        lines = 0;
      }
      offset = end;
    } while (offset < characters.length);
  }
  if (part || !parts.length) parts.push(part);
  return parts;
}

function worksheet(rows) {
  const merged = [];
  const physicalRows = rows.flatMap(row => {
    const columns = row.values.map((value, index) => splitCell(value, cellWidth(index, row.heading || row.span)));
    const count = Math.max(1, ...columns.map(parts => parts.length));
    return Array.from({ length: count }, (_, index) => ({
      ...row, values: columns.map(parts => parts[index] ?? ''),
    }));
  });
  const data = physicalRows.map(({ values, heading, span }, index) => {
    const number = index + 1;
    if (heading || span) merged.push(`<mergeCell ref="A${number}:B${number}"/>`);
    const lines = Math.max(1, ...values.map((value, column) => value.split(lineBreak).reduce((total, line) => {
      return total + Math.max(1, Math.ceil(Array.from(line).length / cellWidth(column, heading || span)));
    }, 0)));
    const cells = values.map((value, column) => `<c r="${column ? 'B' : 'A'}${number}" s="${heading ? 2 : 1}" t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`).join('');
    return `<row r="${number}" ht="${6 + 16 * lines}" customHeight="1">${cells}</row>`;
  });
  return `<worksheet xmlns="${spreadsheet}"><cols><col min="1" max="1" width="18" customWidth="1"/><col min="2" max="2" width="88" customWidth="1"/></cols><sheetData>${data.join('')}</sheetData><mergeCells count="${merged.length}">${merged.join('')}</mergeCells></worksheet>`;
}

// These are the workbook, worksheet and styles parts of a single-sheet XLSX.
const styles = `<styleSheet xmlns="${spreadsheet}">
  <fonts count="2"><font><sz val="11"/><name val="Yu Gothic"/></font><font><b/><sz val="11"/><name val="Yu Gothic"/></font></fonts>
  <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
  </cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

export function createWorkbook(rows) {
  return createSpreadsheet([{ name: 'テスト計画', xml: worksheet(rows) }], styles);
}
