import {statusNames} from './plan-model.mjs';
import {candidateResult, indexRuns, unitHref, unitKey} from './release-scope-model.mjs';

function resultLabel(planId, row, {latest, observed, reason}, esc) {
  if (latest) {
    const label = statusNames[latest.status] + (latest.corrector ? '（訂正）' : '');
    return `<a target="_blank" rel="noopener" href="${esc(unitHref(planId,row,latest))}">${label} · 履歴 #${latest.entryId}</a>`;
  }
  if (reason === 'other_build') return '別ビルド ' + esc(observed.build) + ' · ' + statusNames[observed.status];
  if (reason === 'unknown_build') return 'ビルド不明 · ' + statusNames[observed.status];
  return reason === 'not_run' ? '未実施' : '記録を確認できません';
}

export function showEvidence({plan, row, entryId, esc, localTime, showDialog}) {
  const records = plan.history.filter(h => h.after?.caseId === row.caseId &&
    h.after.envId === row.envId && !h.after.retestChanged);
  const hit = records.find(h => String(h.id) === entryId);
  const runs = indexRuns(plan).get(unitKey(row));
  if (!hit?.after.build || !runs?.some(r=>r.entryId===hit.id && r.version)) return false;
  const run = hit.after;
  const env = plan.conditions.find(e => e.id === row.envId);
  const selected = runs.find(r => r.version && r.build === run.build.trim());
  const overview = selected.entryId !== hit.id
    ? `<p role="alert">この記録より新しい同じビルドの判定があります。履歴 #${selected.entryId} · ${statusNames[selected.status]}</p>`
    : '';
  const changed = hit.corrector ? `<dt>訂正</dt><dd>${esc(hit.corrector)} · ${esc(localTime(hit.at))}<br>${statusNames[hit.before.status]} → ${statusNames[run.status]}</dd>` : '';
  showDialog('実施履歴 #' + hit.id,`<p>${plan.id} · ${row.caseId} · ${esc([env.os,env.version,env.model].join(' / '))}</p>
    <h3>${esc(run.build)} · ${statusNames[run.status]}</h3>${overview}
    <dl class="run-instructions">
    <dt>実施者</dt><dd>${esc(run.performer)} · ${esc(localTime(run.date))}</dd>${changed}
    ${run.actual ? '<dt>実際の結果</dt><dd>'+esc(run.actual)+'</dd>' : ''}
    ${run.comment ? '<dt>コメント</dt><dd>'+esc(run.comment)+'</dd>' : ''}</dl>
    <div class="actions"><button data-close>閉じる</button></div>`);
  return true;
}

export async function openScope({plan, repository, showDialog, modal, esc, title, envName, notify}) {
  showDialog('公開条件', '<div id="release-scope" role="status">取得中…</div><button data-close>閉じる</button>');
  const host = modal.querySelector('#release-scope');
  let scope;
  try {
    scope = await repository.loadScope(plan.id);
  } catch {
    host.textContent = '公開条件を取得できません。閉じて再度開いてください。';
    return;
  }
  if (!modal.open || !host.isConnected) return;
  if (scope.planRevision !== plan.revision || scope.version !== plan.version) {
    host.textContent = '計画が変更されました。閉じて計画を再取得してください。';
    return;
  }
  host.removeAttribute('role');
  host.nextElementSibling.remove();
  const runs = indexRuns(plan);
  const selected = new Set(scope.units.map(unitKey));
  const names = new Map(plan.conditions.map(env => [env.id,envName(env)]));
  const available = new Set(plan.results.map(unitKey));
  const missing = scope.units.filter(unit => !available.has(unitKey(unit)));
  let previous;
  const rows = plan.results.map((row,i) => {
    const heading = previous === row.caseId ? '' : `<h3>${row.caseId}　${esc(title(row.caseId))}</h3>`;
    previous = row.caseId;
    return `${heading}<div class="scope-row"><label>
      <input type="checkbox" data-index="${i}" ${selected.has(unitKey(row)) ? 'checked' : ''}>
      ${esc(names.get(row.envId))}</label><span data-verdict-for="${i}"></span></div>`;
  });
  host.innerHTML = `<form>
    <div>${plan.id} · ${esc(plan.name)} · 版 ${esc(plan.version)}</div>
    <p>${scope.configured ? '保存済み · '+esc(scope.candidateBuild)+' · 必須 '+scope.units.length+'件' : '必須の組は未設定'}</p>
    <label>候補ビルド<input name="candidateBuild" required maxlength="500" value="${esc(scope.candidateBuild)}"></label>
    <h3>必須の組</h3><output aria-live="polite"></output>
    <div class="scope-list">
      ${missing.map(unit=>`<label><input type="checkbox" checked data-missing>計画から外れた組 · ${esc(unit.caseId)} / ${esc(unit.envId)}（保存するには選択を解除）</label>`).join('')}
      ${rows.join('')}
    </div>
    <p role="alert"></p><div data-stored></div><div class="actions"><button type="button" data-cancel>キャンセル</button>
    <button class="primary" type="submit">保存</button></div></form>`;
  const form = host.querySelector('form');
  const build = form.elements.candidateBuild;
  const submit = form.querySelector('[type=submit]');
  const cancel = form.querySelector('[data-cancel]');
  const summary = form.querySelector('output');
  const cells = form.querySelectorAll('[data-verdict-for]');
  const boxes = form.querySelectorAll('[data-index]');
  let verdicts = [];
  let conflict = false;
  function display() {
    const candidate = build.value.trim();
    verdicts = plan.results.map(row=>candidateResult(row,runs.get(unitKey(row)),candidate));
    cells.forEach((cell,i)=>{
      cell.innerHTML = candidate ? resultLabel(plan.id,plan.results[i],verdicts[i],esc) : '';
    });
    count();
  }
  function count() {
    const required = form.querySelectorAll(':checked').length;
    const passed = verdicts.filter((v,i)=>boxes[i].checked && v.reason === 'passed').length;
    summary.textContent = '選択 '+required+'件' + (build.value.trim() ? ' · 候補で合格 '+passed+'件' : '');
    submit.textContent = required ? '公開条件を保存' : '必須0件で保存';
    submit.disabled = conflict || !build.value.trim() || !!form.querySelector('[data-missing]:checked');
  }
  cancel.onclick = () => modal.close();
  form.oninput = event => {
    if (!conflict) {
      form.querySelector('[role=alert]').textContent = '';
      submit.textContent = '公開条件を保存';
    }
    if (event.target === build) display();
    else count();
  };
  display();
  build.focus();
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const units = plan.results.filter((row,i)=>boxes[i].checked).map(({caseId,envId})=>({caseId,envId}));
    const packet = {version:plan.version, planRevision:plan.revision, revision:scope.revision,
      candidateBuild:build.value.trim(), units};
    const block = e => e.preventDefault();
    modal.addEventListener('cancel',block);
    form.inert = true;
    try {
      await repository.saveScope(plan.id,packet);
      modal.close();
      notify('公開条件を保存しました · 必須 '+units.length+'件');
    } catch (error) {
      form.querySelector('[role=alert]').textContent = error.message;
      if (error.code === 'scope_conflict') {
        conflict = true;
        submit.disabled = true;
        const current = error.current;
        const items = current.units.map(row => esc(row.caseId+' / '+
          (current.planRevision === plan.revision ? names.get(row.envId) ?? row.envId : row.envId)));
        form.querySelector('[data-stored]').innerHTML = `<details><summary>保存済みの公開条件</summary>
          <p>版 ${esc(current.version)} · ${current.configured ? esc(current.candidateBuild)+' · 必須 '+items.length+'件' : '未設定'}</p>
          ${items.join('<br>')}</details>`;
      } else submit.textContent = '再試行';
    } finally {
      modal.removeEventListener('cancel',block);
      form.inert = false;
    }
  };
}
