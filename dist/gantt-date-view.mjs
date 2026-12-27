import { parseDate, monthDay } from './gantt-axis.mjs';
import { publicationLabel } from './gantt-calendar.mjs';

function noteLabel(note) {
  return publicationLabel(note?.date) + (note?.date ? '（'+note.certainty+'）' : '');
}

export function dueDescription(row) {
  if (row.release) return '公開に当たる作業';
  if (row.done) return '完了・実績日未確認';
  if (row.late) return '期日超過 '+row.late+'日'+(row.finish ? '' : '以上');
  if (row.note?.certainty !== '確定') return '期日未確定';
  if (row.finish) return '期日内の見込み';
  return row.earliest ? '最短日だけのため判定保留' : '日程未算出';
}

export function annotateDates(root, dates, records, editDate, openRelease) {
  if (!dates) return;
  const publication = root.querySelector('.publication');
  const control = document.createElement('button');
  control.type = 'button';
  control.className = 'date-action';
  control.append(...publication.firstElementChild.childNodes);
  control.title = editDate ? '公開予定と公開に当たる作業を設定' : '日付の根拠を確認';
  control.onclick = () => editDate ? editDate() : openRelease(control);
  publication.firstElementChild.replaceWith(control);
  if (dates.unavailable) return;
  const tasks = root.querySelectorAll('[data-task]');
  for (const task of tasks) {
    const row = records.get(task.dataset.task);
    if (!row) continue;
    if (row.note || row.release) {
      task.title += ' · 期日 '+noteLabel(row.note)+' · '+dueDescription(row);
      if (row.note?.reason) task.title += ' · '+row.note.reason;
      task.setAttribute('aria-description',task.title);
    }
  }
  const groupKeys = new Map();
  for (const task of tasks) {
    const row = records.get(task.dataset.task);
    if (!dates.shipKey || !row?.late) continue;
    for (let group = task.closest('[role=group]'); group; group = group.parentElement.closest('[role=group]')) {
      groupKeys.set(group.id,(groupKeys.get(group.id) ?? 0)+1);
    }
  }
  for (const toggle of root.querySelectorAll('[data-parent]')) {
    const count = groupKeys.get(toggle.getAttribute('aria-controls'));
    if (count) {
      const chip = document.createElement('span');
      chip.className = 'late-count';
      chip.textContent = '超過 '+count;
      toggle.prepend(chip);
    }
  }
  if (dates.rows.some(row=>row.note?.date)) {
    const legend = document.createElement('span');
    legend.className = 'date-legend';
    legend.textContent = '赤斜線は期日超過・破線は仮置き';
    root.querySelector('.legend').insertBefore(legend,root.querySelector('.legend [data-gantt="release-details"]'));
  }
}

export function paintDeadline(bar, row, start, end) {
  if (!row?.note?.date) return;
  const {date,certainty,reason} = row.note;
  bar.classList.toggle('tentative',certainty === '仮置き');
  bar.classList.toggle('undecided',certainty === '不明');
  const text = bar.getAttribute('aria-label')+'、期日 '+noteLabel(row.note)+'、'+dueDescription(row)+(reason ? '、'+reason : '');
  bar.setAttribute('aria-label',text);
  bar.title = text;
  if (!row.late) return;
  bar.classList.add('late-date');
  if (end <= start) return;
  const boundary = +parseDate(date)+86400000;
  bar.style.setProperty('--late-start',Math.max(0,Math.min(100,100*(boundary-start)/(end-start)))+'%');
}

export function notePanel(record, edit, escape) {
  const forecast = record.finish || record.earliest;
  const format = date => date ? monthDay(parseDate(date)) : publicationLabel(date);
  return '<section class="date-panel"><div><span>期日</span><b>'+format(record.note?.date)+'</b></div>'+
    '<div><span>確からしさ</span><b>'+escape(record.note?.certainty ?? '不明')+'</b></div>'+
    '<div><span>'+(record.finish ? '見込み' : '最短')+'</span><b>'+format(forecast)+'</b></div>'+
    '<p>日付の根拠　'+escape(record.note?.reason || '記載なし')+'</p><strong>'+dueDescription(record)+'</strong>'+
    (edit ? '<button type="button" data-edit-due>期日を設定</button>' : '')+'</section>';
}

export function releaseNotes(dates, title, escape, taskLink) {
  if (!dates) return '';
  if (dates.unavailable) return '<p>このブラウザーの日付を取得できません。保存設定と保存内容を確認してください。試算条件も開けません。</p>';
  const ship = dates.shipKey ? escape(title(dates.shipKey)) : dates.missingShip ? '指定した作業を取得できません' : '未設定';
  const late = dates.rows.filter(row=>row.late);
  return '<section class="date-summary"><h3>公開予定と作業期日</h3><p>公開予定　'+noteLabel(dates.release)+
    '　根拠　'+escape(dates.release?.reason || '記載なし')+'</p><p>公開に当たる作業　'+ship+'</p>'+
    (dates.shipKey && !dates.calculated ? '<p>公開見込みは未算出です。割当順と担当の空きを確認してください。</p>' : '')+
    '<p>個別の期日超過　'+(dates.shipKey ? late.length+'件' : '公開作業未確定のため集計保留')+
    '　判定保留 '+dates.pending+'件</p>'+
    (dates.shipKey ? late : []).map(row=>'<p>'+taskLink(row.key)+'　'+dueDescription(row)+'</p>').join('')+
    '<p>赤斜線は期日超過、破線は仮置き、点線の棒は確からしさ不明。最短日だけでは完了を保証できません。</p></section>';
}
