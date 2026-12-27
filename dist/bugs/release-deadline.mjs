// 入力は #374 で検査した日本時間の年月日時分。表示端末の時差や夏時間を使わない。
function timing(at, publish) {
  if (!at || !publish) return null;
  const minutes = (Date.parse(at+'Z') - Date.parse(publish+'Z')) / 60000;
  if (!Number.isFinite(minutes)) return null;
  if (minutes < 0) return '公開予定より前';
  if (!minutes) return '余裕なし';
  const hours = Math.floor(minutes / 60);
  return '+' + (hours ? hours+'時間' : '') + (minutes % 60 ? minutes % 60+'分' : '');
}

export function compareDeadline(items, byId) {
  const publish = items.find(item=>item.stage==='publish')?.at;
  const tests = items.filter(item=>item.stage==='retest');
  const reports = new Map();
  const missing = new Map();
  const reversed = new Set();
  const unknown = new Set();
  const comparisons = new Map();
  let latest = null;
  function consider(item) {
    const fields = [];
    if (!item.assignee) fields.push('担当');
    if (!item.at) fields.push('見込み');
    if (fields.length) missing.set(item.key,fields);
    if (item.at && (!latest || item.at > latest.at)) latest = item;
  }
  for (const item of items) {
    if (!item.reportId) continue;
    if (!reports.has(item.reportId)) reports.set(item.reportId,{});
    reports.get(item.reportId)[item.stage] = item;
  }
  // 必須の残りからたどる。ランク変更だけで持ち越しや合格にはしない。
  for (const test of tests) {
    consider(test);
    const ranks = new Set();
    for (const id of test.reportIds) {
      const report = byId.get(id);
      if (!report || !['received','working','fixed','checking','complete'].includes(report.status)) {
        unknown.add(id);
        continue;
      }
      if (report.rank && report.status !== 'complete') ranks.add(report.rank);
      const {fix,provide} = reports.get(id) ?? {};
      const needsFix = ['received','working'].includes(report.status);
      if (Boolean(fix)!==needsFix || Boolean(provide)!==(needsFix || report.status==='fixed')) {
        unknown.add(id);
        continue;
      }
      if (fix) consider(fix);
      if (provide) consider(provide);
      if (fix?.at && provide?.at && fix.at > provide.at) reversed.add(provide.key);
      if (provide?.at && test.at && provide.at > test.at) reversed.add(test.key);
    }
    comparisons.set(test.key,{ranks:[...ranks].sort(),delta:timing(test.at,publish)});
  }
  const hold = [];
  if (unknown.size) hold.push('関連報告を再取得');
  if (!publish) hold.push('公開予定未入力');
  if (missing.size) hold.push('予定不足 '+missing.size+'件');
  if (reversed.size) hold.push('順序を確認');
  const decision = !tests.length ? '残りの組なし' : hold.length ? '日程保留 · '+hold.join(' · ') :
    '最終見込み '+latest.at.replace('T',' ')+' · '+timing(latest.at,publish);
  return {decision,missing,reversed,comparisons,publish};
}

export function clearDeadline(header) {
  header.querySelector('.deadline-summary')?.remove();
  for (const note of header.parentElement.querySelectorAll('.deadline-note')) note.remove();
}

export function showDeadline(header,items,byId,controls) {
  clearDeadline(header);
  const {decision,missing,reversed,comparisons,publish} = compareDeadline(items,byId);
  const summary = document.createElement('strong');
  summary.className = 'deadline-summary';
  summary.textContent = decision;
  summary.setAttribute('aria-live','polite');
  header.append(summary);
  for (const [key,buttons] of controls) {
    const comparison = comparisons.get(key);
    const parts = [];
    if (comparison) {
      if (missing.has(key) && comparison.ranks.length) parts.push(comparison.ranks.join('・'));
      parts.push(publish ? '公開 '+publish.replace('T',' ') : '公開予定未入力');
      if (comparison.delta) parts.push(comparison.delta);
    }
    if (missing.has(key)) parts.push(missing.get(key).join('・')+'不足');
    if (reversed.has(key)) parts.push(comparison ? '提供前の再テスト' : '修正前の提供');
    if (!parts.length) continue;
    for (const button of buttons) {
      const note = document.createElement('span');
      note.className = 'deadline-note';
      if (missing.has(key) || reversed.has(key) || comparison?.delta?.startsWith('+')) {
        note.classList.add('deadline-alert');
      }
      note.textContent = parts.join(' · ');
      button.after(note);
    }
  }
}
