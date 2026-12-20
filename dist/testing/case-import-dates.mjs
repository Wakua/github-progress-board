// Some locale-dependent IDs represent a date in one locale and a time in another.
const dateFormats = new Set([14,15,16,17,27,28,29,30,31,36,50,51,54,57,58]);
const timeFormats = new Set([18,19,20,21,32,33,45,47]);
const millisecondsPerDay = 86_400_000;
const base1900 = Date.UTC(1899,11,31);
const base1904 = Date.UTC(1904,0,1);
const dateLimit = Date.UTC(10000,0,1);
const serialLimit1900 = (dateLimit-base1900)/millisecondsPerDay+1;
const serialLimit1904 = (dateLimit-base1904)/millisecondsPerDay;
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function customKind(format, value) {
  // Quoted and escaped characters are display text, even when they contain a semicolon.
  const sections = format.replace(/"[^"]*"|[\\_*][\s\S]/g,'').toLowerCase().split(';');
  if (sections.some(section=>/\[\s*[<>=]/.test(section))) return null;
  const section = sections[value===0 && sections.length>=3 ? 2 : 0];
  if (/\[[hms]+\]|\[\$[^-]/.test(section)) return null;
  const fields = section.replace(/\[[^\]]+\]/g,'').replace(/(am\/pm|a\/p)|s+\.(0{1,3})(?!0)/g,
    (matched, meridiem)=>meridiem?'h':'s');
  if (/[^ymdhseg\s:.,/\-()]/.test(fields)) return null;
  const tokens = fields.match(/y+|m+|d+|h+|s+|e+|g+/g) ?? [];
  let date = false;
  let time = false;
  for (const [index, token] of tokens.entries()) {
    if (/[hs]/.test(token)) time = true;
    if (token.startsWith('m')) {
      if (token.length<=2 && (tokens[index-1]?.startsWith('h') || tokens[index+1]?.startsWith('s'))) time = true;
      else date = true;
    }
    if (/[ydeg]/.test(token)) date = true;
  }
  if (date && time) return 'datetime';
  return date ? 'date' : time ? 'time' : null;
}

function numberFormatKind(id, custom, value) {
  if (custom != null) return customKind(custom,value);
  if (dateFormats.has(id)) return 'date';
  if (timeFormats.has(id)) return 'time';
  if (id===22) return 'datetime';
  return null;
}

function timeText(iso) {
  const time = iso.slice(11,-1);
  return time.endsWith('.000') ? time.slice(0,-4) : time;
}

export function excelSerialText(saved, format, date1904) {
  if (!format || !decimal.test(saved.trim())) return saved;
  const serial = Number(saved);
  const serialLimit = date1904 ? serialLimit1904 : serialLimit1900;
  if (!Number.isFinite(serial) || serial<0 || serial>=serialLimit) return saved;
  const kind = numberFormatKind(format.id,format.custom,serial);
  if (!kind) return saved;
  let days = Math.floor(serial);
  const clock = Math.round((serial-days)*millisecondsPerDay);
  if (kind==='time') return timeText(new Date(clock%millisecondsPerDay).toISOString());
  // Serial 60 represents Excel's fictitious 1900-02-29.
  if (date1904==null || (!date1904 && (days===0 || days===60))) return saved;
  if (!date1904 && kind==='datetime' && days===59 && clock===millisecondsPerDay) return saved;
  if (!date1904 && days>60) days--;
  const date = (date1904?base1904:base1900)+days*millisecondsPerDay;
  const datetime = kind==='datetime'?date+clock:date;
  if (datetime>=dateLimit) return saved;
  const iso = new Date(datetime).toISOString();
  return kind==='date'?iso.slice(0,10):iso.slice(0,10)+' '+timeText(iso);
}

export function excelIsoText(saved) {
  const [date, time, extra] = /^\d{4}-\d{2}-\d{2}/.test(saved) ? saved.split('T') : ['',saved];
  if (extra!==undefined) return saved;
  if (date && (date.startsWith('0000-') || new Date(date+'T00:00:00Z').toJSON()?.slice(0,10)!==date)) return saved;
  if (time===undefined) return date;
  const clock = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,3}))?)?$/.exec(time);
  if (!clock) return saved;
  const [,hour,minute,second='00',fraction=''] = clock;
  const millis = fraction.padEnd(3,'0');
  const formatted = hour+':'+minute+':'+second+(millis==='000'?'':'.'+millis);
  return date?date+' '+formatted:formatted;
}
