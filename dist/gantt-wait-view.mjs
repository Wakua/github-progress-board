import { calendarPosition, positionText } from './gantt-axis.mjs';

// Wait intervals come from the calculation, never from the gap between two visible bars.
export function drawWaits(bar,item,percent) {
  const track=bar.parentElement;
  for(const mark of track.querySelectorAll('.sim-interval')) mark.remove();
  if(!item) return;
  for(const [label,intervals] of [['前提待ち',item.prerequisiteWait],['空き待ち',item.ownerWait]]) {
    const spans=[];
    for(const entry of intervals) {
      const last=spans.at(-1);
      if(last && calendarPosition(last.finish)===calendarPosition(entry.start) &&
        JSON.stringify(last.keys)===JSON.stringify(entry.keys)) {
        last.finish=entry.finish;
        last.days+=entry.days;
      } else spans.push({...entry});
    }
    for(const part of spans) {
      const left=Math.max(0,percent(calendarPosition(part.start)));
      const end=Math.min(100,percent(calendarPosition(part.finish)));
      if(end<=left) continue;
      const mark=document.createElement('span');
      mark.className='sim-interval '+(label==='空き待ち'?'sim-busy':'sim-prereq');
      mark.style.left=left+'%';
      mark.style.width=(end-left)+'%';
      const text=label+Number(part.days.toFixed(6))+'平日';
      mark.title=text+'　'+positionText(part.start)+' 〜 '+positionText(part.finish);
      mark.textContent=label==='前提待ち'?'':(end-left)*track.clientWidth/100>=76 ? text : '待';
      mark.onclick=()=>bar.click();
      track.append(mark);
    }
  }
}

export function labelPoint(bar,task,release) {
  if(!task.simulation) return;
  const badge=bar.nextElementSibling;
  if(!badge?.classList.contains('point-label')) return;
  const name=task.key===release?'公開':'受渡・判定';
  badge.onclick=()=>bar.click();
  badge.textContent=name+' '+badge.textContent;
  badge.classList.toggle('near-end',bar.offsetLeft>bar.parentElement.clientWidth-130);
}
