import { normalizeTable } from './case-import-model.mjs';
import { excelIsoText, excelSerialText } from './case-import-dates.mjs';

const maxBytes = 8 * 1024 * 1024;
const decoder = new TextDecoder();
const invalid = () => { throw new Error('Excelの .xlsx ファイルを読み取れません。'); };
const names = (root,name)=>Array.from(root.getElementsByTagNameNS('*',name));
const direct = (root,name)=>Array.from(root.children).filter(element=>element.localName===name);

function zipEntries(buffer) {
  const bytes = new Uint8Array(buffer), view = new DataView(buffer);
  const u16 = at=>view.getUint16(at,true), u32 = at=>view.getUint32(at,true);
  let end=bytes.length-22;
  const first = Math.max(0,end-65535);
  while (end>=first && (u32(end)!==0x06054b50 || end+22+u16(end+20)!==bytes.length)) end--;
  if (end<first || u16(end+4) || u16(end+6) || u16(end+8)!==u16(end+10)) invalid();
  const count=u16(end+10), directory=u32(end+16);
  if (count>2000 || directory+u32(end+12)!==end) invalid();
  const entries = new Map();
  let at = directory;
  for (let index=0; index<count; index++) {
    if (at+46>end || u32(at)!==0x02014b50) invalid();
    const nameLength=u16(at+28), next=at+46+nameLength+u16(at+30)+u16(at+32);
    if (next>end) invalid();
    const name=decoder.decode(bytes.subarray(at+46,at+46+nameLength));
    if (entries.has(name)) invalid();
    entries.set(name,{flags:u16(at+8),method:u16(at+10),size:u32(at+24),packed:u32(at+20),offset:u32(at+42)});
    at=next;
  }
  async function readPart(name) {
    const entry=entries.get(name);
    if (!entry || entry.flags&1 || ![0,8].includes(entry.method) || entry.size>maxBytes) invalid();
    const {offset,packed,size,method}=entry;
    if (offset+30>directory || u32(offset)!==0x04034b50) invalid();
    const start=offset+30+u16(offset+26)+u16(offset+28);
    if (start+packed>directory) invalid();
    const content=bytes.subarray(start,start+packed);
    if (method===0) {
      if (packed!==size) invalid();
      return decoder.decode(content);
    }
    const reader=new Blob([content]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const expanded=new Uint8Array(size);
    let length=0;
    try {
      for (;;) {
        const next=await reader.read();
        if (next.done) break;
        if (length+next.value.length>size) invalid();
        expanded.set(next.value,length);
        length+=next.value.length;
      }
    } finally { await reader.cancel().catch(()=>{}); }
    if (length!==size) invalid();
    return decoder.decode(expanded);
  }
  return { readPart, has: name=>entries.has(name) };
}

function xml(text) {
  if (/<!DOCTYPE/i.test(text)) invalid();
  const document=new DOMParser().parseFromString(text,'application/xml');
  if (names(document,'parsererror').length) invalid();
  return document;
}

function workbookTarget(value) {
  if (!value) invalid();
  const target=value.startsWith('/') ? value.slice(1) : 'xl/' + value;
  if (!target.startsWith('xl/') || target.split('/').some(part=>!part || part==='.' || part==='..') || /[\\:]/.test(target)) invalid();
  return target;
}

function inlineText(node) {
  return direct(node,'t').concat(direct(node,'r').flatMap(run=>direct(run,'t'))).map(value=>value.textContent).join('');
}

function columnIndex(cell,fallback) {
  const ref=cell.getAttribute('r');
  if (!ref) return fallback;
  const found=/^([A-Z]+)[1-9]\d*$/.exec(ref);
  if (!found) invalid();
  return Array.from(found[1]).reduce((n,letter)=>n*26+letter.charCodeAt(0)-64,0)-1;
}

function workbookFormats(styles) {
  const child = (name, item) => direct(direct(styles,name)[0] ?? {children:[]},item);
  const custom = new Map(child('numFmts','numFmt').map(item=>[
    Number(item.getAttribute('numFmtId')),item.getAttribute('formatCode')
  ]));
  const masters = child('cellStyleXfs','xf');
  return child('cellXfs','xf').map(style=>{
    const own = style.getAttribute('numFmtId');
    const master = masters[style.getAttribute('xfId')];
    const inherited = master?.getAttribute('numFmtId');
    const useMaster = ['0','false'].includes(style.getAttribute('applyNumberFormat'));
    const id = Number(useMaster ? inherited ?? 0 : own ?? inherited ?? 0);
    return {id,custom:custom.get(id)};
  });
}

export async function openCaseWorkbook(file) {
  try {
    if (file.size>maxBytes) throw new RangeError('一度に取り込めるExcelファイルは8 MiBまでです。');
    const zip=zipEntries(await file.arrayBuffer());
    const workbook=xml(await zip.readPart('xl/workbook.xml'));
    const links=xml(await zip.readPart('xl/_rels/workbook.xml.rels'));
    const relationships=names(links,'Relationship').filter(link=>link.getAttribute('TargetMode')!=='External');
    const targets=new Map(relationships.filter(link=>link.getAttribute('Type')?.endsWith('/worksheet'))
      .map(link=>[link.getAttribute('Id'),link.getAttribute('Target')]));
    const styles=relationships.find(link=>link.getAttribute('Type')?.endsWith('/styles'));
    const formats=styles ? workbookFormats(xml(await zip.readPart(workbookTarget(styles.getAttribute('Target')))).documentElement) : [];
    const epoch=names(workbook,'workbookPr')[0]?.getAttribute('date1904')?.trim() ?? '0';
    const epochs=new Map([['0',false],['false',false],['1',true],['true',true]]);
    const date1904=epochs.get(epoch);
    const strings=zip.has('xl/sharedStrings.xml')
      ? names(xml(await zip.readPart('xl/sharedStrings.xml')),'si').map(inlineText) : [];
    const sheets=names(workbook,'sheet').filter(sheet=>sheet.getAttribute('state')!=='hidden' && sheet.getAttribute('state')!=='veryHidden')
      .flatMap(sheet=>{
        const id=Array.from(sheet.attributes).find(attribute=>attribute.localName==='id' && attribute.namespaceURI)?.value;
        return targets.has(id) ? [{name:sheet.getAttribute('name'),target:workbookTarget(targets.get(id))}] : [];
      });
    if (!sheets.length) invalid();
    return {
      sheets:sheets.map(sheet=>sheet.name),
      async read(index) {
        const rows=[];
        try {
          const sheet=sheets[index];
          if (!sheet) invalid();
          const root=xml(await zip.readPart(sheet.target));
          const data=names(root,'sheetData')[0];
          if (!data) invalid();
          let rowNumber=0;
          for (const row of direct(data,'row')) {
            const position=Number(row.getAttribute('r'));
            rowNumber=Number.isSafeInteger(position)&&position>0?position:rowNumber+1;
            const cells=[];
            for (const cell of direct(row,'c')) {
              const at=columnIndex(cell,cells.length);
              const type=cell.getAttribute('t'), saved=direct(cell,'v')[0]?.textContent || '';
              const inline=direct(cell,'is')[0];
              let value=saved;
              if (type==='inlineStr' && inline) value=inlineText(inline);
              else if (type==='s') value=strings[Number(saved)] || '';
              else if (type==='d') value=excelIsoText(saved);
              else if (!type || type==='n') value=excelSerialText(saved,formats[cell.getAttribute('s') ?? 0],date1904);
              if (!value.trim()) continue;
              if (at>=50) throw new RangeError('一度に取り込める列は50列までです。');
              cells[at]=value;
            }
            if (cells.length) rows.push({number:rowNumber,cells});
            if (rows.length>501) throw new RangeError('一度に取り込めるケースは500件までです。');
          }
        } catch (error) {
          if (error instanceof RangeError && error.message.startsWith('一度に')) throw error;
          throw new Error('Excelのシートを読み取れません。開けるシートを選び直してください。');
        }
        return normalizeTable(rows);
      }
    };
  } catch (error) {
    if (error instanceof RangeError && error.message.startsWith('一度に')) throw error;
    invalid();
  }
}
