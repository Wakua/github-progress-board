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
     sources.scope!=='complete') throw Error('scope');
  if(sources.results==='partial' && Array.isArray(units)){
    const lost=units.filter(u=>u.required && u.planId===scope.planId && u.reason==='missing');
    if(lost.length)throw Object.assign(Error('missing'),{lost});
  }
  if(sources.results!=='complete')throw Error('scope');
  if(!scope.configured) return null;
  const required=units.filter(u=>u.required===true);
  const rows=required.filter(u=>u.reason!=='passed');
  if(required.some(u=>u.planId!==scope.planId || !u.caseId || !u.envId || !evidenceHref(u)) ||
     new Set(required.map(u=>workKey(scope,u))).size!==required.length ||
     required.length!==summary.required || rows.length!==summary.remaining ||
     required.length-rows.length!==summary.passed) throw Error('incomplete');
  return {rows,units,summary,partial:sources.reports!=='complete'};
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

// 合格済み・必須外の組にだけひも付く未完了報告を、報告単位でまとめる。
// 取得不足のときは「必須に関係しない」と判断できない。
export function otherReports(work,byId) {
  const linked=new Set(work.rows.flatMap(row=>row.reportIds));
  const others=new Map();
  if(work.partial)return [];
  for(const unit of work.units) {
    for(const id of new Set(unit.reportIds)) {
      const report=byId.get(id);
      if(linked.has(id)||!report||report.status==='complete')continue;
      if(!others.has(id))others.set(id,{report,units:[]});
      others.get(id).units.push(unit);
    }
  }
  return [...others.values()];
}

function evidence(unit) {
  const href=evidenceHref(unit);
  if(!href)return node('span','記録を取得できません');
  const link=node('a',unit.latest?'実施履歴 #'+unit.latest.entryId:'実施条件を開く');
  link.href=href;link.target='_blank';link.rel='noopener';
  link.append(' ↗');
  link.setAttribute('aria-label',unit.caseTitle+' '+unit.condition+' '+link.textContent+'（別タブ）');
  return link;
}

function group(title,count,kind) {
  const heading=node('h4',title,'work-group '+kind);
  heading.append(node('span',String(count)));
  return heading;
}

function reveal(button) {
  for(let p=button.parentElement;p;p=p.parentElement)if(p.tagName==='DETAILS')p.open=true;
  return button;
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
  const toggle=node('button','内訳を閉じる','quiet');
  toggle.setAttribute('aria-controls',content.id);
  toggle.ariaExpanded='true';
  toggle.onclick=()=>{
    content.hidden=!content.hidden;
    toggle.textContent=content.hidden?'内訳を表示':'内訳を閉じる';
    toggle.ariaExpanded=String(!content.hidden);
  };
  heading.append(node('h2','公開までの確認'),target,retry);
  const tools=node('div',null,'release-tools');
  tools.append(toggle);
  const totals=node('div',null,'release-totals');
  const publish=node('div',null,'release-publish');
  const forecast=node('div',null,'release-forecast');
  publish.onclick=()=>{if(content.hidden)toggle.click();};
  totals.append(score);
  root.append(heading,tools,totals,content);
  content.setAttribute('role','region');
  content.setAttribute('aria-label','残りの組');
  let scopes=[], chosen=history.state?.releaseScope, serial=0, loaded;
  const reportButtons=new Map();
  function reportEntry(report,key) {
    const button=node('button',null,'report-link');
    const number=report.github?.number;
    const title=(number?'#'+number+' ':'')+report.title;
    button.append(node('span',statusNames[report.status]),node('b',title));
    button.title=title;
    const ref=JSON.stringify([key,report.id]);
    button.dataset.reportId=report.id;
    button.onclick=()=>openReport(report.id,ref);
    reportButtons.set(ref,button);
    return rankControls?rankControls.row(report,button,ref):button;
  }
  function unitRow(scope,unit,byId,partial) {
    const key=workKey(scope,unit);
    const row=node('li',null,'release-unit');
    row.dataset.workKey=key;
    const name=node('div',null,'release-case');
    name.append(node('b',unit.caseId+'　'+unit.caseTitle),node('span',unit.condition),
      node('em',label(unit)),evidence(unit));
    if(unit.assignee)name.append(node('span','ケース担当 '+unit.assignee));
    const check=node('div',null,'release-check');
    const related=node('div',null,'release-reports');
    const ids=new Set(unit.reportIds);
    if(!ids.size)related.append(node('span',partial?'関連不明':'関連報告なし'));
    const more=node('details',null,'more-reports');
    more.dataset.key=key;
    if(ids.size>2){
      const ranks=new Set([...ids].slice(2).map(id=>byId.get(id)?.rank).filter(Boolean));
      const summary=node('summary','ほか '+(ids.size-2)+'件');
      for(const rank of [...ranks].sort()){
        const badge=node('span',rank,'more-rank');
        badge.dataset.rank=rank;
        summary.append(badge);
      }
      more.append(summary);
    }
    let i=0;
    for(const id of ids) {
      const report=byId.get(id);
      const target=i++<2?related:more;
      target.append(report?reportEntry(report,key):node('span','関連報告を取得できません'));
    }
    if(ids.size>2)related.append(more);
    const trial=node('button','試算','row-trial');
    trial.title=unit.caseId+' '+unit.condition+' の担当を試算';
    trial.disabled=true;
    row.append(name,related,check,trial);
    return row;
  }
  function relatedSection(work,byId) {
    const extra=node('section',null,'work-extra');
    const other=otherReports(work,byId);
    for(const [rank,title] of [['A','公開を止める報告'],['B','対処・持ち越しの判断待ち'],
      [null,'ランク未設定'],['C','持ち越し候補']]){
      const items=other.filter(({report})=>(report.rank||null)===rank);
      if(!items.length)continue;
      const section=node('div',null,rank==='C'?'carry-group':'');
      section.append(group(title,items.length,'extra-group'));
      extra.append(section);
      for(const {report,units} of items) {
        const line=node('div',null,'extra-line');
        const refs=node('details');
        refs.dataset.key='related-'+report.id;
        refs.append(node('summary','関連する組 '+units.length+'件'));
        for(const unit of units) {
          const source=node('div',[unit.caseId,unit.caseTitle,unit.condition,unit.required?'合格済み':'必須外'].join(' · ')+' ');
          source.append(evidence(unit));
          refs.append(source);
        }
        line.append(reportEntry(report,'related'),refs);
        section.append(line);
      }
    }
    return extra;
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
  let viewScope, onlyRequired=false, expanded=new Set();
  function rememberView() {
    if(!content.querySelector('.work-grid'))return;
    onlyRequired=!!content.querySelector('.carry-group')?.hidden;
    expanded=new Set([...content.querySelectorAll('details[open][data-key]')].map(d=>d.dataset.key));
  }
  function display() {
    if(!loaded || editing())return;
    const {scope,work}=loaded;
    rememberView();
    if(viewScope!==scopeKey(scope)){
      viewScope=scopeKey(scope);
      onlyRequired=false;
      expanded.clear();
    }
    reportButtons.clear();
    content.replaceChildren();
    totals.replaceChildren(score);
    toggle.hidden=!work;
    if(!work){score.textContent='必須の組は未指定です';return;}
    const {rows,summary,partial}=work;
    publish.replaceChildren(node('span','公開予定'),node('b','取得中…'));
    forecast.replaceChildren(node('span','必須作業の完了見込み'),node('b','日程保留'));
    const meter=node('i',null,'pass-meter');
    if(!summary.required)meter.hidden=true;
    meter.style.setProperty('--segments',Math.min(12,summary.required)||1);
    meter.style.setProperty('--passed',(summary.required?100*summary.passed/summary.required:0)+'%');
    const count=node('b',summary.passed+' / '+summary.required);
    count.append(node('small',' 合格'));
    score.replaceChildren(node('span','必須テスト'),count,meter);
    totals.prepend(publish,forecast);
    const bar=node('div',null,'work-bar');
    const remaining=node('span',summary.remaining+'組');
    if(summary.unknown)remaining.append('（判定不明 '+summary.unknown+'組を含む）');
    const title=node('h3','残作業');
    title.append(remaining);
    bar.append(title);
    const jumpLoad=node('button','担当別の余力 ↓','quiet');
    jumpLoad.onclick=()=>{
      const panel=content.querySelector('.schedule-heading');
      panel.tabIndex=-1;
      panel.focus({preventScroll:true});
      panel.scrollIntoView({block:'start'});
    };
    if(rows.length>3 && !partial)bar.append(jumpLoad);
    content.append(bar);
    const byId=new Map(getReports().map(r=>[r.id,r]));
    const missing=partial||work.units.some(u=>u.reportIds.some(id=>!byId.has(id)));
    if(missing)content.append(node('p','関連報告の取得が不完全です。','release-warning'));
    const grid=node('div',null,'work-grid');
    if(rows.length){
      const headings=node('div',null,'work-columns');
      for(const text of ['作業','ランク・関連する報告','担当','完了見込み'])headings.append(node('span',text));
      const list=node('ul');
      for(const unit of rows)list.append(unitRow(scope,unit,byId,missing));
      grid.append(headings,group('公開前に必須',rows.length,'required-group'),list);
    }
    if(!missing){
      const extra=relatedSection(work,byId);
      if(extra.childElementCount)grid.append(extra);
      const carry=extra.querySelector('.carry-group');
      if(carry){
        const filter=node('div',null,'work-filter');
        const all=node('button','すべて'),required=node('button','公開前のみ');
        const choose=only=>{
          carry.hidden=only;
          all.ariaPressed=String(!only);
          required.ariaPressed=String(only);
        };
        all.onclick=()=>choose(false);
        required.onclick=()=>choose(true);
        choose(!!onlyRequired);
        filter.append(all,required);
        bar.append(filter);
      }
    }
    if(grid.childElementCount)content.append(grid);
    for(const more of grid.querySelectorAll('details[data-key]'))more.open=expanded.has(more.dataset.key);
    return mountReleaseSchedule(content,scope,byId,rows,{publish,forecast,missing,expanded});
  }
  function pending() {
    rememberView();
    loaded=null;toggle.hidden=true;reportButtons.clear();content.replaceChildren();
    totals.replaceChildren(score);
    score.textContent='確認中…';
  }
  function failure(error) {
    if(select.disabled)caption.textContent='計画を取得できません';
    if(error?.lost?.length){
      const first=error.lost[0];
      const more=error.lost.length>1?' ほか'+(error.lost.length-1)+'組':'';
      score.textContent='判断保留。'+first.caseId+' / '+first.envId+more+'が計画にありません。テスト計画の「公開条件」を見直してください。';
      return;
    }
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
      await display();
    }catch(error){if(token===serial)failure(error);}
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
    if(loaded?.work?.units.some(unit=>unit.reportIds.includes(id))) {
      // 変更後の分類や折り畳み部分のランクは再取得時に確定する。
      for(const badge of content.querySelectorAll('.more-rank'))badge.remove();
      content.querySelector('.work-extra')?.remove();
      content.querySelector('.work-filter')?.remove();
      invalidateSchedule(content);
    }
    for(const button of reportButtons.values()){
      if(button.dataset.reportId===id)button.querySelector('span').textContent=statusNames[status];
    }
  }
  return {refresh,display,updateStatus,returnTo:ref=>reportButtons.get(ref)?.isConnected?reveal(reportButtons.get(ref)):retry};
}
