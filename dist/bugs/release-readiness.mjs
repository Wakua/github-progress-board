import {mountReleaseSchedule,invalidateSchedule} from './release-schedule.mjs';
import {statusNames} from './view.mjs';

const endpoint='/api/testing/release-readiness';
const reasons={
  failed:'不合格', blocked:'実施不可', skipped:'見送り', not_applicable:'対象外',
  not_run:'未実施', unknown_build:'実施ビルド不明', other_build:'別ビルドのみ',
  missing:'実施条件を確認できません', unknown:'結果を確認できません'
};
const results={Passed:'合格',Failed:'不合格',Blocked:'実施不可',Skipped:'見送り','Not Applicable':'対象外'};
const scopeKey=s=>JSON.stringify([s.planId,s.version,s.candidateBuild]);
export const workKey=(scope,unit)=>JSON.stringify([scope.planId,scope.candidateBuild,unit.caseId,unit.envId]);

// 合否はテスト管理が判定する。絞り込み済みの報告件数から残数を推定しない。
export function remainingWork(scope,data) {
  const {sources,summary,units}=data;
  if(!data.scope || scopeKey(data.scope)!==scopeKey(scope) || data.scope.revision!==scope.revision ||
     data.scope.configured!==scope.configured ||
     sources.scope!=='complete' || sources.results!=='complete') throw Error('scope');
  if(!scope.configured) return null;
  const required=units.filter(u=>u.required===true);
  const rows=required.filter(u=>u.reason!=='passed');
  if(required.some(u=>u.planId!==scope.planId || !u.caseId || !u.envId || !evidenceHref(u)) ||
     new Set(required.map(u=>workKey(scope,u))).size!==required.length ||
     required.length!==summary.required || rows.length!==summary.remaining ||
     required.length-rows.length!==summary.passed) throw Error('incomplete');
  return {rows,summary,partial:sources.reports!=='complete'};
}

export function evidenceHref(unit) {
  // 報告の作成元とは限らない。選んだ組と候補の履歴だけを開く。
  if(!unit.href || unit.reason==='missing')return null;
  const query=new URLSearchParams({plan:unit.planId,case:unit.caseId,env:unit.envId});
  if(unit.latest)query.set('entry',unit.latest.entryId);
  const path='/testing/plans.html?'+query;
  return unit.href===path?path:null;
}

function label(unit) {
  const reason=reasons[unit.reason]??reasons.unknown;
  if(unit.latest || !unit.observed)return reason;
  const {build,status}=unit.observed;
  return [reason,build,results[status]].filter(Boolean).join(' · ');
}
function node(tag,text,style) {
  const n=document.createElement(tag);
  if(text!=null)n.textContent=text;
  if(style)n.className=style;
  return n;
}
async function request(path) {
  const response=await fetch(endpoint+path,{headers:{'X-Test-Client':'1'},cache:'no-store'});
  if(!response.ok)throw Error('readiness');
  return response.json();
}

// 再読込で照合するのは選んだ対象だけ。結果と予定は毎回取り直す。
export function selectedScope(scopes,chosen) {
  if(chosen!==undefined)return scopes.find(scope=>scopeKey(scope)===chosen);
  return scopes.find(scope=>scope.configured)??scopes[0];
}

function mountPaging(root,content) {
  const bar=node('div',null,'release-paging');
  const back=node('button','↑ 前へ','quiet'),next=node('button','続き ↓','quiet');
  const position=node('span');
  bar.hidden=true;
  bar.append(back,position,next);
  root.append(bar);
  content.tabIndex=0;
  content.setAttribute('role','region');
  content.setAttribute('aria-label','残りの組');
  for(const button of [back,next]) {
    button.type='button';
    button.setAttribute('aria-controls',content.id);
    button.onclick=()=>{
      const distance=Math.floor(content.clientHeight*0.85);
      content.scrollBy(0,button===next?distance:-distance);
    };
  }
  function update() {
    const limit=content.scrollHeight-content.clientHeight;
    bar.hidden=!content.clientHeight||limit<=1;
    if(bar.hidden)return;
    back.disabled=content.scrollTop<=1;
    next.disabled=content.scrollTop>=limit-1;
    const {top,bottom}=content.getBoundingClientRect();
    const rows=content.querySelectorAll('.release-unit');
    let first=0,last=0,continued=false;
    for(let i=0;i<rows.length;i++) {
      const rect=rows[i].getBoundingClientRect();
      if(rect.top>=bottom)break;
      if(rect.bottom<=top)continue;
      const heading=rows[i].querySelector('.release-case b').getBoundingClientRect();
      if(heading.top>=bottom)break;
      if(!first){first=i+1;continued=heading.bottom<=top;}
      last=i+1;
    }
    if(continued && first===last){
      position.textContent=first+'組目の続き';
      return;
    }
    const range=last>first?first+'–'+last:first;
    position.textContent=(first?'表示 '+range+' / ':'全')+rows.length+'組';
  }
  content.addEventListener('scroll',update);
  // 予定の遅着や折り返しで行の高さが変わっても、表示範囲を更新する。
  const size=new ResizeObserver(update);
  return ()=>{
    size.disconnect();
    size.observe(content);
    for(const child of content.children)size.observe(child);
    update();
  };
}

export function mountReadiness(root,{openReport,getReports,refreshReports,rankControls}) {
  const heading=node('div',null,'release-heading');
  const select=node('select');
  select.setAttribute('aria-label','計画・対象版・候補ビルド');
  const target=node('div',null,'release-target');
  const caption=node('span','取得中…');
  caption.setAttribute('aria-hidden','true');
  target.append(caption,select);
  const retry=node('button','再取得','quiet');
  const score=node('strong');
  score.setAttribute('role','status');
  const content=node('div');
  content.id='remaining-units';
  const toggle=node('button','閉じる','quiet');
  toggle.setAttribute('aria-controls',content.id);
  toggle.ariaExpanded='true';
  toggle.onclick=()=>{
    content.hidden=!content.hidden;
    toggle.textContent=content.hidden?'内訳を表示':'閉じる';
    toggle.ariaExpanded=String(!content.hidden);
    updatePaging();
  };
  heading.append(node('h2','公開までの確認'),target,retry);
  const totals=node('div',null,'release-totals');
  totals.append(score,toggle);
  root.append(heading,totals,content);
  const updatePaging=mountPaging(root,content);
  let scopes=[], chosen=history.state?.releaseScope, serial=0, loaded;
  const reportButtons=new Map();
  function unitRow(scope,unit,byId,partial) {
    const key=workKey(scope,unit);
    const row=node('li',null,'release-unit');
    row.dataset.workKey=key;
    const name=node('div',null,'release-case');
    name.append(node('b',unit.caseId+'　'+unit.caseTitle),node('span',unit.condition));
    const check=node('div',null,'release-check');
    const action=unit.reason==='not_run'?'実施':unit.reason==='other_build'?'再テスト':
      unit.reason==='failed'?'不合格の調査':'記録の確認';
    check.append(node('b',label(unit)),node('span',action+'担当 未定'));
    if(unit.assignee)name.append(node('span','ケース担当 '+unit.assignee));
    const href=evidenceHref(unit);
    if(href){
      const link=node('a',unit.latest?'実施履歴 #'+unit.latest.entryId:'実施条件を開く');
      link.href=href;link.target='_blank';link.rel='noopener';
      link.append(node('span',' ↗'));
      link.setAttribute('aria-label',unit.caseTitle+' '+unit.condition+' '+link.textContent+'（別タブ）');
      check.append(link);
    }
    const related=node('div',null,'release-reports');
    const ids=new Set(unit.reportIds);
    if(!ids.size)related.append(node('span',partial?'関連不明':'関連報告なし'));
    for(const id of ids) {
      const report=byId.get(id);
      if(!report){related.append(node('span','関連報告を取得できません'));continue;}
      const button=node('button',null,'quiet');
      const number=report.github?.number;
      button.append(node('span',statusNames[report.status]),node('b',(number?'#'+number+' ':'')+report.title));
      const ref=JSON.stringify([key,id]);
      button.dataset.reportId=id;
      button.onclick=()=>openReport(id,ref);
      reportButtons.set(ref,button);
      related.append(rankControls?rankControls.row(report,button,ref):button);
    }
    row.append(name,check,related);
    return row;
  }
  // 報告の自動更新中も、編集中の予定を破棄しない。閉じた後に最新の組を取得する。
  let deferred=false;
  function editing() {
    if(!content.querySelector('dialog[open]'))return false;
    if(!deferred){
      deferred=true;
      content.addEventListener('close',()=>{
        deferred=false;
        refresh();
      },{capture:true,once:true});
    }
    return true;
  }
  function display() {
    if(!loaded || editing())return;
    const {scope,work}=loaded;
    const scroll=content.scrollTop;
    reportButtons.clear();
    content.replaceChildren();
    updatePaging();
    toggle.hidden=!work;
    if(!work){score.textContent='必須の組は未指定です';return;}
    const {rows,summary,partial}=work;
    score.replaceChildren(node('span','残り '+summary.remaining+'組'),
      node('span','合格 '+summary.passed+' / 必須 '+summary.required+'組'));
    if(summary.unknown)score.firstChild.append('（判定不明 '+summary.unknown+'組を含む）');
    if(partial)content.append(node('p','関連報告の取得が不完全です。','release-warning'));
    if(!rows.length){ mountReleaseSchedule(content,scope,new Map(),rows); return; }
    const byId=new Map(getReports().map(r=>[r.id,r]));
    const list=node('ul');
    for(const unit of rows)list.append(unitRow(scope,unit,byId,partial));
    const first=list.querySelector('.ranked-row');
    if(first)first.before(node('div','ランク','rank-heading'));
    content.append(list);
    mountReleaseSchedule(content,scope,byId,rows);
    content.scrollTop=scroll;
    updatePaging();
  }
  function pending() {
    loaded=null;toggle.hidden=true;reportButtons.clear();content.replaceChildren();
    updatePaging();
    score.textContent='確認中…';
  }
  function failure() {
    if(select.disabled)caption.textContent='計画を取得できません';
    score.textContent='残りの組を確認できません。再取得してください。';
  }
  async function load(scope) {
    const token=++serial;
    pending();
    chosen=scopeKey(scope);
    select.value=chosen;
    caption.textContent=select.selectedOptions[0].textContent;
    if(history.state?.releaseScope!==chosen)history.replaceState({...history.state,releaseScope:chosen},'');
    const query=new URLSearchParams({planId:scope.planId});
    if(scope.configured)query.set('candidateBuild',scope.candidateBuild);
    try{
      const data=await request('?'+query);
      if(token!==serial)return;
      loaded={scope,work:remainingWork(scope,data)};
      display();
    }catch{if(token===serial)failure();}
  }
  async function refresh(withReports=false) {
    if(editing())return;
    const token=++serial;
    pending();
    select.disabled=true;select.replaceChildren();caption.textContent='計画を取得中…';
    try{
      // 計画から返るのは関連報告のIDだけ。手動の再取得では表示する報告の状態も読み直す。
      if(withReports){
        await refreshReports(()=>token===serial);
        if(token!==serial)return;
      }
      const data=await request('');
      if(token!==serial)return;
      if(data.sources.scope!=='complete')throw Error('missing');
      scopes=data.scopes;
      select.replaceChildren();
      for(const s of scopes){
        const label=[s.planId+' '+s.planName,s.version,s.configured?s.candidateBuild:'未指定'].filter(Boolean);
        select.append(new Option(label.join(' / '),scopeKey(s)));
      }
      if(!scopes.length){caption.textContent='計画なし';score.textContent='対象の計画がありません';return;}
      select.disabled=false;
      const scope=selectedScope(scopes,chosen);
      if(!scope){
        select.selectedIndex=-1;
        caption.textContent='計画を選択';
        score.textContent='対象が変わりました。計画を選び直してください。';
        return;
      }
      await load(scope);
    }catch{if(token===serial)failure();}
  }
  select.onchange=()=>load(scopes[select.selectedIndex]);
  retry.onclick=()=>refresh(true);
  // 返事を待つ間に別の組で始めた操作を失わないよう、同じ報告の表示だけを更新する。
  function updateStatus(report) {
    const {id,status}=report;
    rankControls?.refresh(content,report);
    if(loaded?.work?.rows.some(unit=>unit.reportIds.includes(id))) invalidateSchedule(content);
    for(const button of reportButtons.values()){
      if(button.dataset.reportId===id)button.querySelector('span').textContent=statusNames[status];
    }
  }
  return {refresh,display,updateStatus,returnTo:ref=>reportButtons.get(ref)??retry};
}
