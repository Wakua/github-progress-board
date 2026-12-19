import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';

export function storedWorkbookParts(bytes) {
  const zip = Buffer.from(bytes);
  const parts = new Map();
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    const nameSize = zip.readUInt16LE(offset + 26);
    const dataSize = zip.readUInt32LE(offset + 18);
    const name = zip.toString('utf8', offset + 30, offset + 30 + nameSize);
    const start = offset + 30 + nameSize;
    const data = zip.subarray(start, start + dataSize);
    assert.equal(crc32(data), zip.readUInt32LE(offset + 14));
    parts.set(name, data.toString('utf8'));
    offset = start + dataSize;
  }
  assert.equal(zip.readUInt32LE(offset), 0x02014b50);
  return parts;
}

function unescapeXml(value) {
  const entities = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#13;': '\r' };
  return value.replace(/&(?:amp|lt|gt|quot|#13);/g, entity => entities[entity]);
}

export function workbookSheets(bytes) {
  const parts = storedWorkbookParts(bytes);
  const index = parts.get('xl/workbook.xml');
  return new Map([...index.matchAll(/<sheet name="([^"]+)" sheetId="(\d+)"/g)].map(([, name, number]) =>
    [unescapeXml(name), parts.get('xl/worksheets/sheet' + number + '.xml')]));
}

export function workbookRows(sheet) {
  return [...sheet.matchAll(/<row\b[^>]*>(.*?)<\/row>/gs)].map(([, row]) => {
    const values = {};
    for (const [, addr, content] of row.matchAll(/<c r="([A-Z]+)\d+"[^>]*>(.*?)<\/c>/gs)) {
      const string = content.match(/<t xml:space="preserve">(.*?)<\/t>/s);
      const number = content.match(/<v>(.*?)<\/v>/s);
      values[addr] = string ? unescapeXml(string[1]) : number ? Number(number[1]) : undefined;
    }
    return values;
  });
}
