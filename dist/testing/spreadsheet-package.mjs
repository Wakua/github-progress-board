const encoder = new TextEncoder();
export const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const officeRelations = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageRelations = 'http://schemas.openxmlformats.org/package/2006/relationships';
const typesNamespace = 'http://schemas.openxmlformats.org/package/2006/content-types';
const xmlHeader = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

export function xmlText(text) {
  return text.toWellFormed()
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/[&<>"\r]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\r': '&#13;' })[character])
    // SpreadsheetML treats this pattern as an encoded character, even in text cells.
    .replace(/_x[0-9a-f]{4}_/gi, value => `_x005F_${value.slice(1)}`);
}

function relationships(entries) {
  return `<Relationships xmlns="${packageRelations}">${entries.map(([type, target], index) =>
    `<Relationship Id="rId${index + 1}" Type="${officeRelations}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
}

export function createSpreadsheet(sheets, styles) {
  const parts = {
    '[Content_Types].xml': `<Types xmlns="${typesNamespace}">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
      ${sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}
      <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
    </Types>`,
    '_rels/.rels': relationships([['officeDocument', 'xl/workbook.xml']]),
    'xl/workbook.xml': `<workbook xmlns="${spreadsheet}" xmlns:r="${officeRelations}"><bookViews><workbookView/></bookViews><sheets>${sheets.map(({ name }, index) =>
      `<sheet name="${xmlText(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': relationships([...sheets.map((_, index) => ['worksheet', `worksheets/sheet${index + 1}.xml`]), ['styles', 'styles.xml']]),
  };
  sheets.forEach(({ xml }, index) => { parts[`xl/worksheets/sheet${index + 1}.xml`] = xml; });
  parts['xl/styles.xml'] = styles;
  return storeZip(parts);
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

// XLSX uses ZIP. All part names are ASCII and entries are stored without compression.
function storeZip(parts) {
  const local = [], directory = [];
  let fileOffset = 0, directorySize = 0;
  for (const [path, xml] of Object.entries(parts)) {
    const name = encoder.encode(path), data = encoder.encode(xmlHeader + xml);
    const localHeader = new DataView(new ArrayBuffer(30));
    localHeader.setUint32(0, 0x04034b50, true);
    localHeader.setUint16(4, 20, true);
    localHeader.setUint16(12, 33, true); // DOS date: 1980-01-01.
    localHeader.setUint32(14, crc32(data), true);
    localHeader.setUint32(18, data.length, true);
    localHeader.setUint32(22, data.length, true);
    localHeader.setUint16(26, name.length, true);
    local.push(localHeader.buffer, name, data);

    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    new Uint8Array(entry.buffer, 6, 26).set(new Uint8Array(localHeader.buffer, 4, 26));
    entry.setUint32(42, fileOffset, true);
    directory.push(entry.buffer, name);
    fileOffset += localHeader.byteLength + name.length + data.length;
    directorySize += entry.byteLength + name.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, directory.length / 2, true);
  end.setUint16(10, directory.length / 2, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, fileOffset, true);
  return [...local, ...directory, end.buffer];
}
