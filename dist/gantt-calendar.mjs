import { parseDate, monthDay } from './gantt-axis.mjs';

// Read-only presentation input. No automatic substitution of milestone or iteration dates.
export function publicationDates(source) {
  function read(date) {
    if (date === null || date === '') return null;
    if (typeof date !== 'string' || !/^[1-9]\d{3}-\d\d-\d\d$/.test(date)) return;
    const value = parseDate(date);
    if (Number.isFinite(+value) && value.toISOString().startsWith(date)) return date;
  }
  return { planned:read(source?.planned), calculated:read(source?.calculated) };
}

export function publicationLabel(date) {
  return date ?? (date === null ? '未設定' : '不明');
}

export function releaseComparison({planned, calculated, certainty, published}, baseDate) {
  const format = value => value && value.slice(0,4) === baseDate.slice(0,4)
    ? monthDay(parseDate(value)) : publicationLabel(value);
  const tentative = certainty && certainty !== '確定' && planned;
  const days = !tentative && planned && calculated ? (parseDate(calculated) - parseDate(planned)) / 86400000 : null;
  const difference = days === null ? '' : days > 0 ? days+'日超過' : days === 0 ? '予定日どおり' : -days+'日早い';
  return '<div class="publication"><span>公開予定'+(tentative ? (certainty === '仮置き' ? '（仮）' : '（確度不明）') : '')+' <b>'+format(planned)+'</b></span>'+
    (published?'<span><b>公開済み</b></span>':'<span>公開見込み <b>'+format(calculated)+'</b></span>')+
    (difference ? '<strong class="diff'+(days > 0 ? ' late' : '')+'">'+difference+'</strong>' : '')+'</div>';
}

export function drawCalendar(dates, chart, axis, baseDate, planned, certainty) {
  const day = 86400000;
  const span = axis.end - axis.start;
  const position = time => 100 * (time - axis.start) / span;
  const layer = document.createElement('div');
  layer.className = 'month-band';
  dates.append(layer);
  const track = document.createElement('div');
  track.className = 'calendar-pins';
  track.setAttribute('aria-hidden','true');
  chart.querySelector('.calendar-pins')?.remove();
  chart.append(track);
  const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo'}).format(new Date());
  const pins = [[baseDate, baseDate === today ? '今日' : '基準日','now'],[planned,certainty === '仮置き' ? '公開（仮）' : certainty === '不明' ? '公開（確度不明）' : '公開','release']];
  const used = [];
  const width = dates.clientWidth;
  for (const [date,label,kind] of pins) {
    if (!date) continue;
    const x = position(+parseDate(date) + day/2);
    if (x < 0 || x > 100) continue;
    const pin = document.createElement('i');
    pin.className = 'pin '+kind;
    pin.style.left = x+'%';
    track.append(pin);
    const mark = document.createElement('span');
    mark.className = 'mark '+kind;
    mark.textContent = label+' '+monthDay(parseDate(date));
    layer.append(mark);
    const size = mark.offsetWidth;
    const wanted = x * width / 100 - size/2;
    const left = [wanted, ...used.flatMap(([a,b])=>[b+3,a-size-3])]
      .map(n=>Math.max(0,Math.min(n,width-size)))
      .find(n=>n+size<=width && used.every(([a,b])=>n+size<a || n>b));
    if (left === undefined) mark.remove();
    else {
      used.push([left,left+size]);
      mark.style.left = left+'px';
    }
  }
  if (axis.scale === 'month') return;
  for (let start = axis.start; start < axis.end;) {
    const next = new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+1,1));
    const left = position(start)*width/100;
    const right = Math.min(width,position(next)*width/100);
    const month = document.createElement('span');
    month.className = 'month-cell';
    month.style.left = left+'px';
    month.style.width = right-left+'px';
    layer.append(month);
    const space = Math.min(right,...used.filter(([,b])=>b>left).map(([a])=>a))-left;
    if (space>45) month.textContent = (space>80 ? start.getUTCFullYear()+'年':'')+(start.getUTCMonth()+1)+'月';
    start = next;
  }
}
