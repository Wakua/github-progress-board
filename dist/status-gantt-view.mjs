import { buildStatusGantt } from './status-gantt-model.mjs';
import { addDays, isoDate, monthDay, parseDate } from './gantt-axis.mjs';

const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const labels = [['done','完了'],['active','作業中'],['review','確認待ち'],['blocked','止まっている'],['todo','未着手'],['unknown','状態未確認']];
const barLabels = [['done','完了'],['active','作業中・確認待ち'],['blocked','止まっている'],['todo','未着手・状態未確認'],
  ['test','テスト'],['overdue','期限超過のテスト'],['late','予測の期日超過分']];
const showDay = value => monthDay(parseDate(value));
const points = value=>Number(value.toFixed(2));

function monthAxis(model) {
  const dates=[model.today];
  for(const row of model.rows){
    dates.push(row.start,row.due,row.forecast?.predicted);
    for(const test of row.tests)dates.push(test.start,test.end);
  }
  for(const test of model.unassigned)dates.push(test.start,test.end);
  const times=dates.filter(Boolean).map(date=>+parseDate(date));
  const month=time=>new Date(new Date(time).toISOString().slice(0,7)+'-01T00:00:00Z');
  const first=month(Math.min(...times)), last=month(Math.max(...times));
  last.setUTCMonth(last.getUTCMonth()+1);
  const position = value => 100 * (+parseDate(value)-first)/(last-first);
  const months=[];
  for(const cursor=new Date(first); cursor<last;cursor.setUTCMonth(cursor.getUTCMonth()+1)){
    months.push({date:isoDate(cursor),left:position(isoDate(cursor))});
  }
  return {position,months};
}

function track(model, params) {
  const position = model.axis.position;
  const mark=(cls,left)=>'<span class="sg-line '+cls+'" style="left:'+left+'%"></span>';
  const monthLines=model.axis.months.map(month=>mark('sg-month-line',month.left)).join('');
  const today=mark('sg-today',position(model.today));
  const due=model.due ? mark('sg-due',position(isoDate(addDays(parseDate(model.due),1)))) : '';
  return '<span class="sg-track" aria-hidden="true">'+monthLines+today+due+params+'</span>';
}

function span(cls, left, width, inner=''){
  return '<span class="'+cls+'" style="left:'+left+'%;width:'+width+'%">'+inner+'</span>';
}

function devTrack(row, model) {
  if (!row.start || !row.due || row.start>row.due) return track(model,'');
  const axis = model.axis.position, start=axis(row.start), deadline=axis(isoDate(addDays(parseDate(row.due),1)));
  const widths=[row.points.done,row.points.active+row.points.review,row.points.blocked,row.points.todo+row.points.unknown];
  const segments=barLabels.slice(0,4).map(([cls],i)=>'<span class="sg-'+cls+'" style="width:'+(row.total?100*widths[i]/row.total:0)+'%"></span>').join('');
  const bar=span('sg-dev-bar',start,deadline-start,segments);
  const due='<span class="sg-line sg-row-due" style="left:'+deadline+'%"></span>';
  const estimate=row.forecast.predicted;
  const late=estimate && estimate>row.due ? span('sg-late',deadline,axis(isoDate(addDays(parseDate(estimate),1)))-deadline) : '';
  return track(model,bar+due+late);
}

function testTrack(test, model) {
  if (!test.start) return track(model,'');
  const pos=model.axis.position;
  const end=isoDate(addDays(parseDate(test.end),1));
  const bar=test.point ? '<span class="sg-test-point'+(test.overdue?' sg-overdue':'')+'" style="left:'+pos(test.start)+'%"></span>'
    : span('sg-test-bar'+(test.overdue?' sg-overdue':''),pos(test.start),pos(end)-pos(test.start),
      '<span style="width:'+(test.progress ?? 0)+'%"></span>');
  return track(model,bar);
}

function testMarkup(test, model) {
  if(test.unavailable){
    return '<div class="sg-row sg-test"><span class="sg-label"><a href="'+esc(test.url)+'">#'+esc(test.title)+'</a><small>テスト作業未取得</small></span>'+track(model,'')+'</div>';
  }
  const dates=test.start ? showDay(test.start)+(test.point?'':'–'+showDay(test.end)) : '期間未取得';
  const overdue = test.overdue ? test.point ? '期限超過（'+showDay(test.deadline)+'）' : '期限超過' : null;
  const facts=[test.active?'作業中':null,test.progress===null?'進捗未取得':test.progress+'%',dates,overdue].filter(Boolean);
  return '<div class="sg-row sg-test"><span class="sg-label"><a href="'+esc(test.url)+'">'+esc(test.title)+'</a><small>'+facts.join(' · ')+'</small></span>'+testTrack(test,model)+'</div>';
}

function priorityMarkup(row) {
  const cells=row.priorities.map(item=>'<tr><th scope="row">'+esc(item.priority ?? '優先度未設定')+'</th><td>'+
    (item.missing?'未確定':item.percent===null?'—':item.percent+'%')+'</td>'+labels.map(([state])=>'<td>'+item.counts[state]+'</td>').join('')+'<td>'+item.missing+'</td></tr>').join('');
  return '<div class="sg-breakdown"><table aria-label="'+esc(row.title)+'の優先度別内訳"><thead><tr><th>優先度</th><th>開発完了率</th>'+
    labels.map(([,label])=>'<th>'+label+'</th>').join('')+'<th>Estimate不足</th></tr></thead><tbody>'+cells+'</tbody></table>'+
    '<a href="'+esc(row.url)+'">Milestoneを開く</a></div>';
}

function development(row, model, expanded) {
  if (row.unavailable) {
    return '<div class="sg-row sg-development"><span class="sg-label">'+esc(row.title)+'<small>Milestone未取得</small></span>'+track(model,'')+'</div>';
  }
  const forecast = row.forecast;
  const percent = row.missing?'未確定':row.percent===null?'—':row.percent+'%';
  const dates = [row.start && row.due?showDay(row.start)+'–'+showDay(row.due):[row.start?showDay(row.start):'作成日未取得',row.due?'期日 '+showDay(row.due):'期日未設定'].join(' · '),
    forecast.count<3?'直近2週間の完了 '+forecast.count+'件':forecast.rate===null?'速度未算出':points(forecast.rate)+'pt／平日',
    forecast.predicted?'予測 '+showDay(forecast.predicted):null].filter(Boolean).join(' · ');
  const availability = [row.missing?'Estimate不足 '+row.missing+'件':null,
    row.missing && row.total && row.start && row.due && row.start<=row.due?'帯は判明分 '+row.total+'pt':null,
    row.priorityMissing?'優先度未取得 '+row.priorityMissing+'件':null].filter(Boolean).join(' · ');
  return '<details data-status-gantt-row="'+esc(row.url)+'"'+(expanded.has(row.url)?' open':'')+
    '><summary class="sg-row sg-development"><span class="sg-label"><span class="sg-heading"><span>'+esc(row.title)+'</span><strong aria-label="開発完了率 '+percent+'">'+percent+'</strong></span>'+
    '<small>作業中'+row.counts.active+'・確認待ち'+row.counts.review+'</small><small>'+dates+'</small>'+
    (availability?'<small>'+availability+'</small>':'')+'</span>'+devTrack(row,model)+'</summary>'+priorityMarkup(row)+'</details>';
}

export function renderStatusGantt(root, config, snapshots, today, preferences) {
  const data=buildStatusGantt(config,snapshots,today);
  const [due] = data.rows.map(row=>row.due).filter(Boolean).sort().reverse();
  const model={...data,due,axis:monthAxis(data)};
  const legend=barLabels.map(([cls,label])=>'<span><i class="sg-'+cls+'"></i>'+label+'</span>').join('');
  const months=model.axis.months.map(month=>'<span style="left:'+month.left+'%">'+month.date.slice(0,7).replace('-','/')+'</span>').join('');
  const rows=model.rows.map(row=>development(row,model,preferences.expanded)+row.tests.map(test=>testMarkup(test,model)).join('')).join('');
  const unassigned=model.unassigned.length?'<div class="sg-row sg-unassigned"><b class="sg-label">関連する開発行のないテスト作業</b>'+track(model,'')+'</div>'+model.unassigned.map(test=>testMarkup(test,model)).join(''):'';
  let section=root.querySelector('.status-gantt');
  if(!section){
    root.insertAdjacentHTML('beforeend','<section class="status-gantt" aria-label="開発とテストのガント"><div class="sg-context"><h2>開発とテストのガント</h2>'+
      '<span class="sg-dates"></span></div><div class="sg-legend">'+legend+
      '<span><i class="sg-point-key"></i>0日</span><span><i class="sg-today-key"></i>今日</span><span><i class="sg-due-key"></i>期日</span></div>'+
      '<div class="sg-scroll" tabindex="0" role="region" aria-label="開発とテストの月軸"></div></section>');
    section=root.querySelector('.status-gantt');
    section.addEventListener('toggle',event=>{
      const row=event.target;
      if(!row.dataset.statusGanttRow)return;
      if(row.open)preferences.expanded.add(row.dataset.statusGanttRow);
      else preferences.expanded.delete(row.dataset.statusGanttRow);
    },true);
  }
  section.querySelector('.sg-dates').textContent='今日 '+showDay(today)+(due?' · 期日 '+showDay(due):'');
  const scroll=section.querySelector('.sg-scroll');
  scroll.innerHTML='<div class="sg-grid" style="--sg-month-count:'+model.axis.months.length+'">'+
    '<div class="sg-row sg-axis"><b class="sg-label">開発完了率</b><span class="sg-months">'+months+'</span></div>'+rows+unassigned+'</div>';
  if(preferences.scroll!==null){
    scroll.scrollLeft=preferences.scroll;
  }else{
    const marker=section.querySelector('.sg-today').getBoundingClientRect();
    const offset=marker.left-scroll.getBoundingClientRect().left;
    const labelWidth=section.querySelector('.sg-label').getBoundingClientRect().width;
    if(offset>=scroll.clientWidth)scroll.scrollLeft=offset-labelWidth-(scroll.clientWidth-labelWidth)/2;
  }
}
