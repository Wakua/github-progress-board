import { recall, remember } from '../entry-state.mjs';
import {registrationName,registrationMark,registrationTarget,matchesFilters,roleMap,areaText,mainChoices,subChoices,statusNames,nextStatusNames,nextAction,threadEvents,beforeFixVersion,tagAcquisitionFailed} from './view.mjs';
import {mountReportRanks} from './report-rank.mjs';
import {mountReadiness} from './release-readiness.mjs';
import {mountTagRoles} from './tag-roles.mjs';
import {mountFilterPanel} from './filter-panel.mjs';
import {categoriesEditable,selectableCategories,kindNames,kindOf,boardColumns,decisionNames,decisionOf} from './view.mjs';
const $ = selector => document.querySelector(selector);
const element = (tag,text,className) => { const node=document.createElement(tag); if(text!==undefined) node.textContent=text; if(className) node.className=className; return node; };
const bytes = size => size >= 1024**3 ? (size/1024**3).toFixed(2)+' GiB' : size >= 1024**2 ? (size/1024**2).toFixed(1)+' MiB' : size>=1024 ? (size/1024).toFixed(1)+' KiB' : size+' B';
const time = value => new Date(value).toLocaleString('ja-JP');
let rolesError='', actor, reports=[], selected, draftId, uploaded=new Map(), pending=[], statusTimer, searchIds=null, searchSeq=0, searchTimer, searchWarning='';
let deepLink=new URL(location.href).searchParams.get('report');
// 一覧とかんばんの表示は、このブラウザに覚える。覚えられないときと、内容が読めないときは、一覧にする。
const viewKey='bug-report-view';
let viewMode=(()=>{try{return localStorage.getItem(viewKey)==='board'?'board':'list';}catch{return 'list';}})(),completeOpen=false;
let readiness,rankControls;
let listPosition={x:0,y:0,boardX:0},reportRequest=0;
async function api(route,options={}) {
  const response=await fetch('/api/bugs/'+route,{...options,credentials:'same-origin'});
  const value=await response.json();
  if(!response.ok) { const error=new Error(value.error || '処理を完了できませんでした。'); error.status=response.status; throw error; }
  return value;
}
const json = value => ({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});
// 登録状況の自動更新は、直前の操作結果とは別に役割の警告だけを差し替える。
let currentNotice={message:'',error:false,roles:''};
function notice(message,error=false,roles='',listWarning='') {
  // 自動更新での一覧取得の失敗は次の更新に持ち越さない。
  currentNotice={message,error,roles};
  renderNotice(listWarning);
}
// 一覧の絞り込みが外れた理由は、保存結果や登録状況の更新で消さない。
function renderNotice(listWarning='') {
  const {message,error,roles}=currentNotice;
  const node=$('#notice'),text=[message,searchWarning,listWarning,roles].filter(Boolean).join(' ');
  if(node.textContent!==text)node.textContent=text;
  node.classList.toggle('error',error||Boolean(roles||listWarning||searchWarning));node.hidden=!text;
}
const tagRoles = mountTagRoles({api,json,element,notice,onSave:()=>{renderFilters();renderList();}});
function clearDraft() { $('#report-form').reset(); uploaded.clear(); draftId=null; pending=[]; draftFiles.clear(); $('#pending-files').replaceChildren(); $('#form-error').textContent=''; }
function savedDraftUploads() {
  return [...new Map([...pending,...uploaded.values()].map(file=>[file.id,file])).values()];
}
function renderDraftFiles() {
  draftFiles.render();
  const box=$('#pending-files'),choices=new Map([...box.querySelectorAll('input')].map(input=>[input.value,input.checked]));
  const completedIds=new Set([...uploaded.values()].map(file=>file.id));
  box.replaceChildren();
  for(const file of savedDraftUploads()) {
    const label=element('label'),checkbox=element('input');checkbox.type='checkbox';checkbox.value=file.id;
    checkbox.checked=choices.has(file.id)?choices.get(file.id):completedIds.has(file.id);
    label.append(checkbox,element('span',file.name+' · '+bytes(file.size)));box.append(label);
  }
  $('#recovered').hidden=!box.childElementCount;
}
function showActor(value) {
  if(actor && actor.id!==value.id) clearDraft();
  actor=value; $('#workspace').hidden=false; $('#account').hidden=false; $('#refresh').disabled=$('#new-report').disabled=false;
  $('#person').textContent=actor.name; $('#progress-link').hidden=actor.role!=='admin'; $('#new-report').hidden=!actor.shared&&actor.role!=='tester';
  $('#list-heading').textContent='報告一覧';
  $('#policy').textContent='1報告 '+bytes(actor.policy.maxBytes)+'・'+actor.policy.maxFiles+'ファイルまで';
}
// 検索欄に語があれば、本文の検索をやり直してから一覧を描く。語がなければ、検索の絞り込みを外す。
// 検索できなかったときは、古い検索結果を残さず、絞り込みを外した一覧に理由を添える。
async function search() {
  const query=$('#search').value.trim(),seq=++searchSeq;
  const done=ids=>{searchIds=ids;renderList();if(searchWarning){searchWarning='';renderNotice();}};
  if(!query){done(null);return;}
  try {
    const {ids}=await api('reports/search',json({query}));
    if(seq===searchSeq)done(new Set(ids));
  } catch(error) {
    if(seq!==searchSeq)return;
    searchIds=null;renderList();
    searchWarning=error.status>=500?readFailure('検索結果',error.message):error.message;
    renderNotice();
  }
}
// タグの役割を読み込めないと、割り当てが前回のまま（初回は空）になり、全報告が「未分類」に見える。
const rolesNotice = message => 'タグの役割を読み込めませんでした。'+message;
const statusSaved='対応状況を更新しました。';
// GETでも保存用の汎用エラーが返る。保存の再試行を促さず、取得先と固有の理由を伝える。
function readFailure(target,message) {
  const generic=message==='保存処理を完了できませんでした。'||message==='保存処理を完了できませんでした。入力を保持して再試行してください。';
  return generic?'サーバーエラーで'+target+'を読み込めませんでした。':target+'を読み込めませんでした。'+message;
}
function classificationWarning() {
  return rolesError?readFailure('タグの役割',rolesError)+' 分類は前回のままです。「更新」で再確認してください。':'';
}
async function reload(result,{deferRolesNotice=false}={}) {
  // 保存前に取得を始めた一覧が遅れても、確認結果を古い対応状況に戻さない。
  const known=new Map(reports.map(item=>[item.id,item]));
  reports=result.reports.map(item=>known.get(item.id)?.revision>item.revision?known.get(item.id):item);
  readiness?.display();
  const failure=await tagRoles.load(); rolesError=failure?failure.message:'';
  if(!deferRolesNotice&&(failure||currentNotice.roles))notice('',false,failure?rolesNotice(failure.message):'');
  renderFilters();
  if (returnList) {
    filterPanel.restore(returnList.filters);
    renderFilters();
    filterPanel.restore(returnList.filters);
    renderFilters();
    $('#search').value = typeof returnList.query==='string' ? returnList.query : '';
    selected=reports.find(r=>r.id===returnList.selected)?.id;
    returnList=null;
  }
  await search();
}
async function refresh({afterStatusSave=false,allowDetail,restorePosition=false}={}) {
  const current=actor;
  let result;
  try { result=await api('reports'); }
  catch(error) {
    if(!afterStatusSave)throw error;
    return readFailure('報告一覧',error.message);
  }
  if(actor!==current)return;
  await reload(result,{deferRolesNotice:afterStatusSave});
  const ready=readiness?.refresh();
  if(selected && $('#detail').classList.contains('mobile-open') && reports.some(report=>report.id===selected)) {
    try { if(!allowDetail||allowDetail())await openReport(selected,false,allowDetail); }
    catch(error) {
      if(!afterStatusSave)throw error;
      scheduleStatusRefresh();
      return readFailure('報告の詳細',error.message);
    }
  } else if(deepLink) {
    const id=deepLink;
    deepLink=null;
    try {
      await openReport(id);
      if(restorePosition && selected===id && $('#detail').classList.contains('mobile-open')) {
        listPosition.y=showingRelease?positions.release:positions.inbox;
        listPosition.boardX=positions.boardX;
      }
    } catch(error) { notice(error.message,true); }
  }
  scheduleStatusRefresh();
  if(restorePosition && showingRelease)await ready;
}
function renderList() {
  const box=$('#reports'); box.replaceChildren();
  const roles=roleMap(tagRoles.tags());
  const filters={main:filterPanel.values('main'),sub:filterPanel.values('sub'),state:filterPanel.values('registration'),status:filterPanel.values('status'),kind:filterPanel.values('kind'),decision:filterPanel.values('decision'),tags:filterPanel.values('tags'),found:searchIds,roles};
  for (const button of quickFilters) {
    const status=button.dataset.status;
    const active=status ? filters.status.length===1 && filters.status[0]===status : !filters.status.length;
    button.setAttribute('aria-pressed',String(active));
  }
  if (quickFilters.length) $('#list-heading').textContent=filters.status.length===1 ? (statusNames[filters.status[0]]??'報告一覧') : '報告一覧';
  if (quickFilters.length) updateFilterButton();
  const visible=reports.filter(report=>matchesFilters(report,filters));
  $('#report-count').textContent=visible.length+' / '+reports.length+'件';
  if(reports.length&&!visible.length){box.append(element('p','条件に一致する報告はありません。','empty'));return;}
  if(!reports.length) { box.append(element('p',actor.role==='admin'?'受付した報告はありません。':'報告はまだありません。','empty')); return; }
  if(viewMode==='board'){box.append(renderBoard(visible,roles));return;}
  if(rankControls)box.append(element('div','ランク','rank-heading'));
  for(const report of visible) {
    const row=element('button',undefined,'report-row'+(report.id===selected?' active':'')),states=element('span',undefined,'row-states'),mark=registrationMark(report,actor.github.enabled);
    row.title=report.title;
    states.append(element('span',statusNames[report.status],'status workflow-'+report.status));
    if(kindOf(report)!=='bug')states.append(element('span',kindNames[kindOf(report)],'kind-mark'));
    if(['accept','defer'].includes(decisionOf(report)))states.append(element('span',decisionNames[decisionOf(report)],'kind-mark decision-'+decisionOf(report)));
    if(mark)states.append(element('span',mark,'status status-'+report.github.state));
    if(tagAcquisitionFailed(report))states.append(element('span','タグ取得失敗','status status-failed'));
    const text=element('span',undefined,'report-text'),area=areaText(report,roles);
    const head=element('span',undefined,'report-head');
    if(report.github.number)head.append(element('span','#'+report.github.number,'report-number'));
    head.append(element('span',report.title,'report-title'));
    text.append(head);
    if(area)text.append(element('span',area,'report-area'));
    row.append(text,states);
    row.addEventListener('click',()=>openReport(report.id).catch(error=>notice(error.message,true))); box.append(rankControls?rankControls.row(report,row):row);
  }
}
// かんばん。列は対応状況の流れの順。確認完了の列は、畳んで件数だけを出し、押すと開く。札は一覧の行と同じ内容（番号、題名、領域）だけにし、動かさない。
function renderBoard(visible,roles) {
  const board=element('div',undefined,'board');
  for(const column of boardColumns(visible)) {
    const foldable=column.status==='complete',collapsed=foldable&&!completeOpen,section=element('section',undefined,'board-column'+(collapsed?' collapsed':'')),title=element(foldable?'button':'h3',undefined,'board-title'+(foldable?' fold':''));
    title.append(element('span',column.name),element('span',String(column.reports.length),'board-count'));
    if(foldable){title.type='button';title.ariaExpanded=String(!collapsed);title.onclick=()=>{completeOpen=!completeOpen;renderList();$('#reports').querySelector('.fold').focus();};}
    section.append(title);
    if(!collapsed)for(const report of column.reports)section.append(boardCard(report,roles));
    board.append(section);
  }
  return board;
}
function boardCard(report,roles) {
  const card=element('button',undefined,'board-card'+(report.id===selected?' active':'')),head=element('span',undefined,'report-head'),area=areaText(report,roles);
  card.title=report.title;
  if(report.github.number)head.append(element('span','#'+report.github.number,'report-number'));
  head.append(element('span',report.title,'report-title'));
  card.append(head);
  if(area)card.append(element('span',area,'report-area'));
  if(tagAcquisitionFailed(report))card.append(element('span','タグ取得失敗','status status-failed'));
  card.addEventListener('click',()=>openReport(report.id).catch(error=>notice(error.message,true)));
  return card;
}
// 一覧とかんばんの見せ方を切り替える。どちらも詳細は単独で開く。
function setView(mode,render=true) {
  viewMode=mode;
  try{localStorage.setItem(viewKey,mode);}catch{}
  $('.layout').classList.toggle('board-mode',mode==='board');
  $('#view-list').ariaPressed=String(mode==='list');$('#view-board').ariaPressed=String(mode==='board');
  if(mode==='board')$('#detail').classList.remove('mobile-open');
  if(render)renderList();
}
function clearReportLink() {
  const url=new URL(location.href);
  url.searchParams.delete('report');
  history.replaceState({...history.state,fromPanel:null},'',url);
}
function closeReport() {
  clearConfirmationNotice();
  reportRequest++;
  $('#detail').classList.remove('mobile-open');
  if (quickFilters.length) $('.list-head').append($('#refresh'));
  clearReportLink();
  const board=$('.board');if(board)board.scrollLeft=listPosition.boardX;
  // 詳細の更新で条件に合わなくなった報告には戻れないため、一覧の見出しを次の操作の起点にする。
  const origin=listPosition.workRef;
  if(origin){
    const target=readiness.returnTo(origin);
    target.focus({preventScroll:true});
    target.scrollIntoView({block:'nearest'});
    return;
  }
  if (showingRelease) {
    $('.entry-sub [aria-controls="release-readiness"]').focus({preventScroll:true});
    globalThis.scrollTo?.(listPosition.x,listPosition.y);
    return;
  }
  const active=$('#reports').querySelector('.active'),target=active??$('#list-heading');
  // 列が変わった札だけ、元の横位置からはみ出す分を補う。ページの縦位置はこの後で戻す。
  if(board&&active&&listPosition.boardStatus&&listPosition.boardStatus!==reports.find(item=>item.id===selected)?.status) {
    active.scrollIntoView({inline:'nearest',block:'nearest'});
  }
  target.focus?.({preventScroll:true});
  if(active)globalThis.scrollTo?.(listPosition.x,listPosition.y);
  else target.scrollIntoView({block:'start'});
}
// 行を選んでから詳細が届くまでに保存された確認結果を、古い取得結果より優先する。
let openingReport=null;
async function openReport(id,move=true,allowDetail,workRef) {
  const request=allowDetail?reportRequest:++reportRequest,current=actor;
  const position=move&&!$('#detail').classList.contains('mobile-open')?{
    x:globalThis.scrollX??0,y:globalThis.scrollY??0,boardX:$('.board')?.scrollLeft??0,
    workRef,boardStatus:viewMode==='board'?reports.find(item=>item.id===id)?.status:undefined
  }:null;
  const opening=move?{id}:null;
  if(move)openingReport=opening;
  let report;
  try { report=(await api('reports/'+id)).report; }
  finally { if(openingReport===opening)openingReport=null; }
  if(actor!==current||request!==reportRequest)return;
  if(opening?.saved?.revision>report.revision)report=opening.saved;
  if(allowDetail&&!allowDetail())return;
  if(!move&&detailReport?.id===id&&detailReport.revision>report.revision)return;
  if(position)listPosition=position;
  selected=id;renderList();
  if(move){const url=new URL(location.href);url.searchParams.set('report',id);history.replaceState({...history.state,fromPanel:id},'',url);}
  renderKnownDetail(report,move);
}
const confirmationSaved='確認結果を保存しました。';
function clearConfirmationNotice() {
  if(currentNotice.message.startsWith(confirmationSaved))notice('',false,currentNotice.roles);
}
// 最新の依頼より前の結果は、同じ版を再び指定した場合も経過だけに残す。
function currentConfirmation(report) {
  const last=report?.history?.at(-1);
  return last?.kind==='confirmation'&&last.toStatus===report.status&&last.targetVersion===report.targetVersion?last:null;
}
function confirmationSummary(report) {
  const event=currentConfirmation(report);
  const summary=element('div',undefined,'confirmation-summary');
  if(report.status==='checking') {
    summary.append(element('strong','次はテスターが修正後の動作を確認し、結果を送信'));
  } else if(report.status==='fixed') {
    summary.append(element('strong','次は開発側が公開し、テスターに確認を依頼'));
  } else if(event&&report.status==='working') {
    summary.append(element('strong','次は開発側が再調査・修正'));
  }
  if(event) {
    const outcome=event.result==='resolved'?'直った':'まだ起きる';
    // 以前の確認待ちを、現在の判定規則で完了に読み替えない。
    const reason=event.toStatus==='checking'?' 当時は確認待ちのまま記録されました。':'';
    summary.append(element('p',event.version+' で「'+outcome+'」を記録しました。'+reason));
  }
  return summary;
}
// 別の画面からの更新が一覧に届いたら、それより古い確認結果や操作を現在のものとして出さない。
function renderKnownDetail(report,move) {
  const row=reports.find(item=>item.id===report.id);
  if(row?.revision>report.revision&&(report.status==='checking'||currentConfirmation(report))) {
    renderDetail({...row,history:[]},move,true);
  } else renderDetail(report,move);
}
let detailReport=null;
function renderDetail(report,move,summaryOnly=false) {
  clearConfirmationNotice();
  detailReport=summaryOnly?null:report;
  const id=report.id;
  const detail=$('#detail'); detail.replaceChildren(); if(move) detail.classList.add('mobile-open');
  if (move && quickFilters.length) {
    const actions=$('#workspace>.heading .actions');
    if ($('#refresh').parentElement!==actions) actions.append($('#refresh'));
  }
  const back=element('button',showingRelease?'← 公開判断へ':'← 報告一覧へ','quiet back');back.type='button';back.onclick=closeReport;
  const totals=element('h3');
  const state=element('span',statusNames[report.status],'status workflow-'+report.status);
  state.tabIndex=-1;
  detail.append(back,state);
  const summary=confirmationSummary(report);
  if(summary.children.length)detail.append(summary);
  detail.append(element('h2',report.title));
  if(summaryOnly) {
    detail.append(element('p','一覧の対応状況を表示しています。詳細は「更新」で確認してください。','meta'));
    if(move){detail.scrollIntoView({block:'start'});back.focus?.({preventScroll:true});}
    return;
  }
  detail.append(
    element('p',(report.reporterName===actor.name?'':report.reporterName+' · ')+time(report.createdAt),'meta'),
    ...(report.reportedVersion?[element('p','発生したバージョン：'+report.reportedVersion,'meta')]:[]),
    element('div',report.body,'report-body'),totals);
  if (report.fromTest) {
    const source=element('a','元のテスト結果');
    source.href='/testing/plans.html?report='+encodeURIComponent(report.id);
    detail.insertBefore(source,detail.querySelector('.report-body'));
  }
  detail.insertBefore(renderKind(report),detail.querySelector('.report-body'));
  if(kindOf(report)==='request')detail.insertBefore(renderDecision(report),detail.querySelector('.report-body'));
  detail.insertBefore(renderWorkflow(report),detail.querySelector('.report-body'));
  const githubBox=element('div');githubBox.id='github-status';githubBox.append(renderGitHub(report));detail.insertBefore(githubBox,detail.querySelector('.report-body'));
  const categoryBox=element('div');categoryBox.id='category-status';fillCategories(categoryBox,report);detail.insertBefore(categoryBox,detail.querySelector('.report-body'));
  detail.insertBefore(bodyActions(report),detail.querySelector('.report-body'));
  const files=element('ul',undefined,'file-list');
  function showFiles(itemReport) {
    totals.textContent='再現データ · '+itemReport.attachmentCount+'件 / '+bytes(itemReport.attachmentBytes);
    files.replaceChildren();
    for(const file of itemReport.attachments) {
      const item=element('li');
      if(file.state==='ready') { const link=element('a',file.name); link.href='/api/bugs/reports/'+id+'/attachments/'+file.id; item.append(link); }
      else item.append(element('span',file.name+'（保存ファイルを確認できません）'));
      item.append(element('span',bytes(file.size)+' · '+time(file.addedAt),'meta')); files.append(item);
    }
    files.hidden=!itemReport.attachments.length;
  }
  showFiles(report);
  detail.append(files,element('p','受付ID: '+report.id,'meta'),renderHistory(report));
  if(actor.shared || actor.role==='tester'&&report.isOwn)detail.append(attachmentForm(report,showFiles));
  if(move){detail.scrollIntoView({block:'start'});back.focus?.({preventScroll:true});}
}
function bodyActions(report) {
  const bar=element('div',undefined,'body-actions'),heading=element('strong','報告文');
  const edit=element('button','編集','quiet'),append=element('button','追記','quiet');
  edit.id='body-edit';append.id='body-append';
  edit.onclick=()=>openBodyForm(report,'edit');
  append.onclick=()=>openBodyForm(report,'append');
  bar.append(heading,edit,append);
  if(report.bodyChangeCount) {
    const history=element('button','変更履歴 '+report.bodyChangeCount,'quiet');
    history.onclick=()=>showBodyHistory(report.id);
    bar.append(history);
  }
  return bar;
}

async function showBodyHistory(id) {
  const dialog=$('#body-history'),list=element('div','読み込み中…');
  $('#body-versions').replaceChildren(list);dialog.showModal();
  try {
    const {versions}=await api('reports/'+id+'/body');
    const entries=versions.map(({mode,name,body,at},i)=>{
      const entry=element('details'),heading=element('summary');
      const label={initial:'受付時',edit:'編集',append:'追記'}[mode];
      heading.append(element('strong',label),element('span',time(at)+' · '+name+(i?'（自己申告）':''),'meta'));
      entry.append(heading);
      if(i)entry.append(element('strong','変更前'),element('div',versions[i-1].body,'body-copy'),element('strong','変更後'));
      entry.append(element('div',body,'body-copy'));
      entry.open=i===versions.length-1;
      return entry;
    });
    list.replaceChildren(...entries.reverse());
  } catch(error) {list.textContent=readFailure('変更履歴',error.message);}
}

function openBodyForm(report,mode) {
  const dialog=$('#body-dialog'),form=$('#body-form'),error=$('#body-error');
  const save=$('#body-save'),cancel=$('#body-cancel'),compare=$('#body-compare');
  const text=form.elements.text,author=form.elements.author,append=mode==='append';
  const original=$('#body-original'),copy=original.querySelector('.body-copy');
  const route='reports/'+report.id;
  let base=report,requestId=crypto.randomUUID();
  form.reset();error.textContent='';compare.hidden=true;save.hidden=false;
  $('#body-title').textContent=append?'報告文に追記':'報告文を編集';
  $('#body-label').textContent=append?'追記する内容':'報告文';
  save.textContent=append?'追記を保存':'編集を保存';
  text.value=append?'':report.body;
  original.hidden=!append;copy.textContent=append?report.body:'';
  // 作成中に送る本文はすでに決まっている。登録済みのIssueは変更しない。
  $('#body-destination').textContent=report.github.state==='registered'?'登録済みのGitHub Issueは変わりません。':
    'GitHubに新規登録するときは、登録開始時の報告文を使います。';
  const busy=value=>{for(const control of form.elements)control.disabled=value;};
  dialog.oncancel=event=>{if(cancel.disabled)event.preventDefault();};
  cancel.onclick=()=>dialog.close();
  compare.onclick=async()=>{
    busy(true);
    try {
      const {report:latest}=await api(route);
      base=latest;requestId=crypto.randomUUID();
      original.hidden=false;
      // 誤って古い全文を上書きしないよう、最新の本文から編集し直し、下書きは比較用に残す。
      copy.textContent=append?latest.body:text.value;
      original.querySelector('strong').textContent=append?'最新の報告文':'自分の下書き';
      if(!append) {
        $('#body-label').textContent='最新の報告文';
        text.value=latest.body;
      }
      compare.hidden=true;save.hidden=false;
      error.textContent=append?'最新の報告文を確認してから保存してください。':'最新の報告文に変更を反映してから保存してください。';
    } catch(failure) {error.textContent=readFailure('報告の詳細',failure.message);}
    finally {busy(false);text.focus();}
  };
  original.querySelector('strong').textContent='現在の報告文';
  form.onsubmit=async event=>{
    event.preventDefault();
    if(save.disabled||save.hidden)return;
    if(!append&&text.value===base.body.replace(/\r\n?/g,'\n')){error.textContent='報告文に変更がありません。';text.focus();return;}
    const input={mode,text:text.value,name:author.value,revision:base.revision,requestId};
    busy(true);error.textContent='保存中…';
    let updated;
    try {
      const result=await api(route+'/body',json(input));
      updated=result.report;
    } catch(failure) {
      error.textContent=failure.status?failure.message:'保存結果を確認できません。同じ内容で再送できます。';
      if(failure.status===409){save.hidden=true;compare.hidden=false;}
      busy(false);(compare.hidden?text:compare).focus();return;
    }
    dialog.close();busy(false);
    if(selected!==report.id)return;
    // 別画面の編集も含め、更新番号の増分がすべて本文の変更なら未送信の入力欄を残す。
    const changes=updated.revision-report.revision;
    if(changes===1||changes===updated.bodyChangeCount-report.bodyChangeCount) {
      updateRegistration(updated);
      Object.assign(report,updated);
      $('#detail h2').textContent=report.title;
      $('#detail .report-body').textContent=report.body;
      $('#detail .body-actions').replaceWith(bodyActions(report));
    } else renderDetail(updated,false);
    const trigger=$('#body-'+mode);
    trigger.focus();trigger.scrollIntoView({block:'center'});
    const message=append?'追記を保存しました。':'報告文を保存しました。';
    try {
      await reload(await api('reports'),{deferRolesNotice:true});
      updateRegistration(reports.find(item=>item.id===selected));
      notice(message,false,classificationWarning());
    } catch(failure) {notice(message+' '+readFailure('報告一覧',failure.message),true);}
    scheduleStatusRefresh();
  };
  dialog.showModal();
}
function renderWorkflow(report) {
  const box=element('section',undefined,'workflow-panel'),line=element('div',undefined,'workflow-line');
  // 操作する人（共通の利用者・管理者）には、案内の文を出さない。ボタンの名前が、次の操作を示す。操作できない利用者にだけ、案内を出す。
  if(!actor.shared&&actor.role!=='admin'&&report.status!=='checking'&&!currentConfirmation(report))line.append(element('p',nextAction(report,actor.role),'next-action'));
  const fixLabel='修正が含まれたバージョン：'+report.targetVersion;
  const fix=element('p',fixLabel,'meta');
  if(report.targetVersion&&(!currentConfirmation(report)||report.status==='checking'))line.append(fix);
  box.append(line);
  if(report.developerNote)box.append(element('p',report.developerNote,'developer-note'));
  const isAdmin=actor.role==='admin',canUpdate=isAdmin&&nextStatusNames[report.status],canConfirm=(actor.shared || actor.role==='tester'&&report.isOwn)&&report.status==='checking';
  if(!canUpdate&&!canConfirm){box.hidden=!line.children.length&&!report.developerNote;return box;}
  const form=element('form'),error=element('p','','error-text'),requestId=crypto.randomUUID();
  form.hidden=true;form.className='workflow-form';
  function field(labelText,name,value,{multiline=false,required=false,maxLength=200}={}) {
    const label=element('label',labelText),control=element(multiline?'textarea':'input');control.name=name;control.value=value;control.required=required;control.maxLength=maxLength;
    if(multiline)control.rows=3;
    label.append(control);form.append(label);return control;
  }
  if(canUpdate) {
    field('修正が含まれたバージョン','targetVersion',report.targetVersion,{required:report.status==='fixed'});
    field('開発側からの連絡（任意）','developerNote',report.developerNote,{multiline:true,maxLength:4000});
  } else {
    const version=field('実際に確認したバージョン','version','',{required:true});
    const target=element('strong',fixLabel,'confirmation-target');
    target.id='confirmation-target';version.setAttribute('aria-describedby',target.id);
    form.insertBefore(target,form.children[0]);
    const label=element('label','確認結果'),select=element('select');select.name='result';select.required=true;
    for(const [value,text]of [['','結果を選択'],['resolved','直った'],['unresolved','まだ起きる']]){const option=element('option',text);option.value=value;select.append(option);}
    label.append(select);form.append(label);
    field('確認内容（任意）','note','',{multiline:true,maxLength:4000});
  }
  const label=canUpdate?nextStatusNames[report.status]:'確認結果を送る';
  const submit=element('button',label),close=element('button','閉じる','quiet');close.type='button';
  form.append(submit);
  let resetWarning=()=>{};
  if(canConfirm) {
    const warning=element('div',undefined,'version-warning'),message=element('p','','error-text');
    const edit=element('button','版を訂正','quiet');
    edit.type='button';const proceed=element('button','このまま送信');
    message.setAttribute('role','alert');
    warning.append(message,edit,proceed);warning.hidden=true;
    form.append(warning);
    resetWarning=()=>{warning.hidden=true;submit.hidden=false;message.textContent='';};
    form.oninput=resetWarning;
    edit.onclick=()=>{resetWarning();form.elements.version.focus();};
    // Enter による通常の送信では警告を飛ばさない。入力し直したら新しい版で比較する。
    form.onsubmit=event=>{
      event.preventDefault();
      const {version,result,note}=form.elements;
      if(beforeFixVersion(version.value,report.targetVersion)&&
          (event.submitter!==proceed||warning.hidden||warning.dataset.version!==version.value)) {
        warning.dataset.version=version.value;
        message.textContent=version.value.trim()+' は、修正が含まれた '+report.targetVersion+' より前の版です。';
        submit.hidden=true;warning.hidden=false;edit.focus();return;
      }
      return send({version:version.value,result:result.value,note:note.value});
    };
  }
  form.append(close);
  // 入力が要らない操作（受付済み・対応中）は、ボタン1回で進める。バージョンの指定や確認結果が要る操作は、入力欄を開く。
  const needsInput=canConfirm||report.status==='fixed';
  const main=element('button',canConfirm?'確認結果を入力する':needsInput?label+'…':label),more=needsInput?null:element('button','入力して進める','quiet');
  const actions=element('div',undefined,'workflow-actions');actions.append(...[main,more].filter(Boolean));line.append(actions);
  box.append(error,form);
  // 押したボタンを隠すため、開いたときは最初の入力欄へ、閉じたときはもとのボタンへ、フォーカスを移す。
  const toggle=opened=>{resetWarning();fix.hidden=opened;form.hidden=!opened;main.hidden=opened;if(more)more.hidden=opened;(opened?form.elements[0]:main).focus();};
  const controls=()=>[...form.elements,main,...(more?[more]:[])];
  async function send(input) {
    const current=actor,payload={...input,revision:report.revision,requestId};
    if(!canUpdate)clearConfirmationNotice();
    for(const control of controls())control.disabled=true;error.textContent='';
    try {
      const result=await api('reports/'+report.id+(canUpdate?'/status':'/confirmations'),json(payload));
      if(actor!==current)return;
      // 同じ報告を「更新」しても保存結果を反映する。別の報告や新しい入力には割り込まない。
      const allowDetail=()=>{
        if(selected!==report.id||!$('#detail').classList.contains('mobile-open'))return false;
        if(detailReport?.id!==report.id||detailReport.revision>result.report.revision)return false;
        const next=$('#detail').querySelector('.workflow-form');
        return !next||next===form||next.hidden;
      };
      if(!canUpdate) {
        // 別の報告を開いたときや一覧の再取得に失敗したときも、保存済みの行を古い状態にしない。
        if(openingReport?.id===report.id&&(!openingReport.saved||openingReport.saved.revision<result.report.revision)) {
          openingReport.saved=result.report;
        }
        const row=reports.find(item=>item.id===report.id);
        if(row&&row.revision<result.report.revision) {
          reports=reports.map(item=>item===row?{...item,status:result.report.status,rank:result.report.rank,revision:result.report.revision}:item);
          renderList();
          readiness?.updateStatus(result.report);
        }
        if(!allowDetail())return;
      }
      const readError=await refresh({afterStatusSave:true,allowDetail:canUpdate?undefined:allowDetail});
      if(actor!==current)return;
      if(canUpdate) {
        const warning=classificationWarning();
        const message=readError?statusSaved+' '+readError+(warning?'':' 「更新」で再確認してください。'):statusSaved;
        notice(message,Boolean(readError),warning);
        if((warning||readError)&&selected===report.id&&$('#detail').classList.contains('mobile-open')) {
          $('#workspace').scrollIntoView({block:'start'});
        }
      } else if(allowDetail()) {
        // 保存後の再取得に失敗しても、保存応答の詳細を使い、再送を促さない。
        if(detailReport.revision<result.report.revision)renderKnownDetail(result.report,false);
        const event=currentConfirmation(detailReport);
        const saved=event?.id===result.confirmationId?event:null;
        const outcome=saved?.result==='unresolved'?' 「まだ起きる」を記録しました。':'';
        notice(confirmationSaved+outcome+(readError?' '+readError+' 「更新」で再確認してください。':''),Boolean(readError),classificationWarning());
        const state=$('#detail').querySelector('.status');
        state?.focus({preventScroll:true});
        if(readError)$('#workspace').scrollIntoView({block:'start'});
        else $('#detail').scrollIntoView({block:'start'});
      }
    } catch(failure) {
      // 別の報告の保存成功を今回の結果に見せない。更新などの通知は残す。
      if(canUpdate&&currentNotice.message.startsWith(statusSaved))notice('',false,classificationWarning());
      error.textContent=failure.message+(form.hidden?'':' 入力は保持しています。')+' 通信が途切れた場合は「更新」で保存結果を確認できます。';
      for(const control of controls())control.disabled=false;
    }
  }
  main.onclick=needsInput?()=>toggle(true):()=>send({targetVersion:report.targetVersion,developerNote:report.developerNote});
  if(more)more.onclick=()=>toggle(true);
  close.onclick=()=>toggle(false);
  if(canUpdate)form.onsubmit=event=>{
    event.preventDefault();
    return send({targetVersion:form.elements.targetVersion.value,developerNote:form.elements.developerNote.value});
  };
  return box;
}
// 本文の下に続く、これまでの経過。出来事は1行で、開発側の連絡と確認の内容は、枠に入れる。
function renderHistory(report) {
  const section=element('section',undefined,'thread'),list=element('ol',undefined,'thread-list');
  for(const event of threadEvents(report.history,time)) {
    const item=element('li',undefined,'thread-event is-'+event.kind),line=element('p',undefined,'thread-line');
    line.append(element('strong',event.lead),element('span',' · '+event.meta,'meta'));
    item.append(line);
    if(event.note)item.append(element('div',event.note,'thread-note'));
    list.append(item);
  }
  if(report.history.length)section.append(list);else section.hidden=true;
  return section;
}
// 手元で選んだファイルと、サーバーが保存済みの添付を分ける。
function fileSelection(input,target,list) {
  const files=[];
  function render() {
    list.replaceChildren(...files.map((file,index)=>{
      const row=element('div',undefined,'file-choice'),remove=element('button','外す','quiet');
      remove.type='button';remove.setAttribute('aria-label',file.name+' を外す');
      remove.onclick=()=>{
        if(input.disabled)return;
        files.splice(index,1);render();
        const buttons=list.querySelectorAll('.quiet');
        (buttons[Math.min(index,files.length-1)]??input).focus();
      };
      row.append(element('span',file.name),element('span',bytes(file.size),'muted'),remove);
      return row;
    }));
  }
  function add(items) {
    if(input.disabled||!items.length)return;
    const first=files.length;
    for(const file of items)files.push(file);
    input.value='';render();
    // 欄が画面の下端にあっても、今回選んだファイルをその場で確かめられるようにする。
    list.children[first].scrollIntoView({block:'nearest'});
  }
  input.onchange=()=>add(input.files);
  target.ondragover=event=>{
    if(!event.dataTransfer.types.includes('Files'))return;
    event.preventDefault();
    event.dataTransfer.dropEffect=input.disabled?'none':'copy';
    target.classList.toggle('is-dragging',!input.disabled);
  };
  target.ondragleave=()=>target.classList.remove('is-dragging');
  target.ondrop=event=>{
    event.preventDefault();target.classList.remove('is-dragging');
    add(event.dataTransfer.files);
  };
  return {files,render,clear(){files.length=0;render();}};
}

// 保存済みのIDが増えたときは、名前や容量で今回の送信と決めつけない。
// 応答がないときも、保存処理と照合が前後し得るので自動的に再送しない。
async function recoverFile(error,files,known,readSaved,where) {
  let latest;
  try {latest=await readSaved();} catch { /* 保存先を確認できないときも選び直す */ }
  if(error.status&&latest&&latest.every(item=>known.has(item.id)))return error.message;
  const file=files.shift();
  return '「'+file.name+'」の保存結果が不明です。'+(latest?'':'更新して')+where+'を確認し、未保存なら選び直してください。';
}

function attachmentForm(report,showFiles) {
  const form=element('form'),label=element('label','再現データを追加'),input=element('input');
  input.type='file';input.multiple=true;
  const target=element('span',undefined,'file-target'),list=element('div');
  target.append(element('strong','ファイルを選択'),element('span','またはここにドロップ'),input);
  label.append(target);
  const choice=fileSelection(input,target,list);
  form.hasFiles=()=>choice.files.length>0;
  const status=element('p','','file-status muted'),button=element('button','データを追加');
  status.setAttribute('role','status');form.append(label,list,status,button);
  const route='reports/'+report.id;
  let current=report;
  form.onsubmit=async event=>{
    event.preventDefault();
    if(input.disabled)return;
    const files=choice.files,count=files.length;
    if(!count){status.textContent='追加するファイルを選んでください。';input.focus();return;}
    try {validateFiles(current.attachmentCount,current.attachmentBytes,files);}
    catch(error){status.textContent=error.message;return;}
    for(const control of form.elements)control.disabled=true;
    const known=new Set(current.attachments.map(file=>file.id));
    try {
      while(files.length) {
        const file=files[0];
        status.textContent='保存中 '+(count-files.length+1)+' / '+count+' · '+file.name;
        let saved;
        try {saved=await upload(route+'/attachments',file);}
        catch(error) {
          const completed=count-files.length;
          const reason=await recoverFile(error,files,known,async()=>{
            current=(await api(route)).report;
            showFiles(current);
            return current.attachments;
          },'上の再現データ');
          choice.render();
          status.classList.add('error');
          status.textContent=(completed?completed+'件は保存済みです。':'')+reason;
          return;
        }
        files.shift();known.add(saved.id);
        current={...current,attachments:[...current.attachments,saved],attachmentCount:current.attachmentCount+1,attachmentBytes:current.attachmentBytes+saved.size};
      }
      choice.render();
      const message='再現データを '+count+'件追加しました。';
      status.textContent=message;status.classList.remove('error');
      try {
        if(selected===report.id)await refresh();
        notice(message);
      } catch(error){notice(message+' '+readFailure('報告',error.message),true);}
    } finally {
      // 再取得で詳細を描き直すまで、次の選択を受け付けない。
      for(const control of form.elements)control.disabled=false;
    }
  };
  return form;
}

function validateFiles(count,total,files) {
  if(count+files.length>actor.policy.maxFiles || total+files.reduce((sum,file)=>sum+file.size,0)>actor.policy.maxBytes) throw new Error('再現データが容量または件数の上限を超えています。');
}
async function upload(route,file) {
  const result=await api(route,{method:'POST',headers:{'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(file.name),'X-File-Type':file.type},body:file});
  return result.attachment;
}
function tagNodes(tags) {
  const box=element('div',undefined,'tags');
  for(const label of tags.labels) {
    const chip=element('span',label.name,'tag');
    if(/^[0-9a-f]{6}$/i.test(label.color)) {chip.style.setProperty('--tag-color','#'+label.color);}
    box.append(chip);
  }
  if(tags.state==='unfetched')box.append(element('span','タグ未取得','muted'));
  else if(tags.state==='ok'&&!tags.labels.length)box.append(element('span','タグなし','muted'));
  else if(tags.state==='error')box.append(element('span',tags.fetchedAt?'タグ取得失敗 · 前回の取得結果':'タグ取得失敗','error-text'));
  return box;
}
// 選択肢の「すべて」は、チェックボックスにはない（何も選ばないことが、すべて）。
const checkChoices=choices=>choices.filter(choice=>choice.value!=='all');
// メインを描いてから、選んだメインの報告に付いているサブを描く。選んでいたものがなくなったときは、その選びを外す。
function renderFilters() {
  const tags=tagRoles.tags(),kind=filterPanel.values('kind');
  filterPanel.setChoices('main',checkChoices(mainChoices(reports,tags,kind)));
  filterPanel.setChoices('sub',checkChoices(subChoices(reports,tags,filterPanel.values('main'),kind)));
}
// 報告にカテゴリを選ぶ欄。メインとサブを、役割ごとに並べる。選べるタグがなければ、nullを返す。
function categoryBoxes(selected) {
  const groups=selectableCategories(tagRoles.tags()),box=element('div',undefined,'category-choice');let count=0;
  for(const [role,title] of [['main','メイン'],['sub','サブ']]) {
    if(!groups[role].length)continue;
    const row=element('div',undefined,'category-row');row.append(element('span',title,'category-role'));
    for(const tag of groups[role]) {
      const label=element('label',undefined,'category-option'),input=element('input');input.type='checkbox';input.value=String(tag.id);input.checked=selected.has(tag.id);
      label.append(input,element('span',tag.name));row.append(label);count++;
    }
    box.append(row);
  }
  return count?box:null;
}
const checkedCategories=holder=>[...holder.querySelectorAll('input:checked')].map(input=>Number(input.value));
// 報告フォームを開くたびに、選べるカテゴリを描き直す。選んでいたものは残す。選べるタグがなければ、欄ごと隠す。
function renderFormCategories() {
  const holder=$('#category-choices'),boxes=categoryBoxes(new Set(checkedCategories(holder)));
  holder.replaceChildren(...(boxes?[boxes]:[]));
  $('#report-categories').hidden=!boxes;
}
// 照合から5分間だけ、同じ結果への確認を次の自動取得に引き継ぐ。
function recentCheck(github) {
  return github.checkedAt&&Date.now()-github.checkedAt<=300000;
}
function updateRegistration(summary) {
  if(!summary||summary.id!==selected||detailReport?.id!==summary.id)return;
  const github=summary.github,changed=detailReport.github.state!==github.state;
  // 読み取り専用のカテゴリは一覧に合わせる。保存に使う詳細の更新番号は進めない。
  if(!categoriesEditable(summary))fillCategories($('#category-status'),summary);
  // 登録情報が同じでも、照合の期限や再照合できる時刻を過ぎたら表示を更新する。
  const keep=github.state!=='unknown'||(recentCheck(github)&&(!github.holdUntil||github.checkedAt>=github.holdUntil));
  if(keep&&JSON.stringify(detailReport.github)===JSON.stringify(github))return;
  detailReport.github=github;
  $('#github-status').replaceChildren(renderGitHub(detailReport));
  if(changed&&categoriesEditable(summary))fillCategories($('#category-status'),detailReport);
}

// 登録前の報告のカテゴリ。登録待ちと登録失敗は選び直せる。作成中と結果未確認は、選んだカテゴリだけを示す。登録後はGitHubのタグが元なので、欄を出さない。
function fillCategories(holder,report) {
  holder.replaceChildren();
  if(report.github.state==='registered')return;
  if(!categoriesEditable(report)) {
    const area=areaText(report,roleMap(tagRoles.tags()));
    if(area)holder.append(element('p','選んだカテゴリ：'+area,'meta'));
    return;
  }
  const boxes=categoryBoxes(new Set(report.categories));
  if(!boxes)return;
  const section=element('section',undefined,'category-panel'),error=element('p','','error-text'),save=element('button','カテゴリを保存','quiet');save.type='button';
  save.onclick=async()=>{
    save.disabled=true;error.textContent='';
    try {
      await api('reports/'+report.id+'/categories',json({categories:checkedCategories(boxes),revision:report.revision}));
      await refresh();notice('カテゴリを保存しました。');
    } catch(failure) {error.textContent=failure.message;save.disabled=false;}
  };
  section.append(element('h3','カテゴリ'),boxes,error,save);holder.append(section);
}
// 詳細の種別。ツールの中だけで持つため、登録後も、いつでも変えられる。
function renderKind(report) {
  const label=element('label',undefined,'kind-edit'),select=element('select');
  for(const [value,text] of Object.entries(kindNames)){const option=element('option',text);option.value=value;select.append(option);}
  select.value=kindOf(report);
  select.onchange=async()=>{
    select.disabled=true;
    try {
      await api('reports/'+report.id+'/kind',json({kind:select.value,revision:report.revision}));
      await refresh();
    } catch(failure) {notice(failure.message,true);select.value=kindOf(report);select.disabled=false;}
  };
  label.append(element('span','種別'),select);
  return label;
}
// 要望の判定。判定（未判定、対応する、保留）と理由を、ツールの中だけで持つ。判定した日付は、保存のあとに出す。変えたときだけ、保存を出す。
function renderDecision(report) {
  const form=element('form',undefined,'decision-edit'),label=element('label',undefined,'decision-label'),select=element('select'),note=element('input'),save=element('button','保存'),current=decisionOf(report),decision=report.decision??{value:'undecided',note:'',at:null};
  for(const [value,text] of Object.entries(decisionNames)){const option=element('option',text);option.value=value;select.append(option);}
  select.value=current;note.value=decision.note;note.maxLength=500;note.placeholder='理由';
  const sync=()=>{note.hidden=select.value==='undecided';save.hidden=select.value===current&&note.value===decision.note;};
  select.onchange=note.oninput=sync;sync();
  form.onsubmit=async event=>{
    event.preventDefault();select.disabled=note.disabled=save.disabled=true;
    try {
      await api('reports/'+report.id+'/decision',json({decision:select.value,note:note.value,revision:report.revision}));
      await refresh();
    } catch(failure) {notice(failure.message,true);select.disabled=note.disabled=save.disabled=false;}
  };
  label.append(element('span','判定'),select);
  form.append(label,note,save);
  if(decision.at)form.append(element('span',new Date(decision.at).toLocaleDateString('ja-JP'),'meta'));
  return form;
}
function renderGitHub(report) {
  const box=element('section',undefined,'github-panel'),github=report.github,tags=github.tags;
  box.append(element('h3','GitHub登録'),element('span',registrationName(report),'status status-'+github.state));
  if(github.number) {
    if(actor.role==='admin') {const link=element('a','#'+github.number+' · GitHubで開く');link.href=github.url;link.target='_blank';link.rel='noreferrer';box.append(link);}
    else box.append(element('span','Issue #'+github.number,'meta'));
  }
  if(github.error)box.append(element('p',github.error,'error-text'));
  if(github.retryAt)box.append(element('p','再試行予定：'+time(github.retryAt),'muted'));
  box.append(element('h4','タグ'),tagNodes(tags));
  if(tags.fetchedAt)box.append(element('p','取得：'+time(tags.fetchedAt)+(tags.state==='error'?'（前回成功時）':''),'meta'));
  if(tags.error)box.append(element('p',tags.error,'error-text'));
  if(tags.missing?.length)box.append(element('p','選んだカテゴリが付いていません：'+tags.missing.map(tag=>tag.name??'不明なタグ').join('、'),'error-text'));
  if(actor.role!=='admin')return box;
  box.append(element('p',registrationTarget(github,actor.github.repository),'meta'));
  if(!actor.github.enabled)return box;
  const controls=element('div',undefined,'actions'),actionError=element('p','','error-text');
  function action(text,route,input={},enabled=true) {
    const button=element('button',text,'quiet');button.type='button';button.disabled=!enabled;
    button.onclick=async()=>{
      const disabled=[...box.querySelectorAll('button,input')].map(control=>[control,control.disabled]);
      for(const [control] of disabled)control.disabled=true;
      actionError.textContent='';
      try {
        const {report:updated}=await api('reports/'+report.id+'/github/'+route,json(input));
        if(!actor)return;
        await refresh();
        notice(route==='register'||route==='retry'?'GitHub登録を受け付けました。':updated.github.state==='registered'?'既存のIssueと関連付けました。':'照合結果を表示しました。');
      } catch(error) {
        actionError.textContent=error.message;
        for(const [control,wasDisabled] of disabled)control.disabled=wasDisabled;
      }
    };
    controls.append(button);return button;
  }
  if(github.state==='failed')action('GitHub登録を再試行','register');
  else if(github.state==='pending'&&github.repository!==actor.github.repository)action('GitHubに登録','register');
  else if(github.state==='unknown') {
    if(github.repository&&github.repository!==actor.github.repository) {
      box.append(element('p','接続先を'+github.repository+'へ戻して照合してください。','muted'));
      return box;
    }
    box.append(element('p','作成された可能性があります。照合してください。','muted'));
    action('既存のIssueと照合','reconcile');
    if(github.checkedAt)box.append(element('p','照合：'+time(github.checkedAt),'meta'));
    if(github.candidates?.length) {
      box.append(element('p','該当するIssueが複数あります。GitHubで内容を確認してください。','error-text'));
      for(const candidate of github.candidates){const link=element('a','#'+candidate.number);link.href=candidate.url;link.target='_blank';link.rel='noreferrer';box.append(link);}
    } else if(github.candidates && github.checkedAt && github.holdUntil && github.checkedAt<github.holdUntil) {
      box.append(element('p','作成の直後です。'+(github.holdUntil>Date.now()?time(github.holdUntil)+'以降に':'')+'再照合してください。','muted'));
    } else if(github.candidates && recentCheck(github)) {
      box.append(element('p','該当するIssueはありません。GitHubでも確認してください。','muted'));
      const label=element('label',undefined,'confirmation'),checkbox=element('input');checkbox.type='checkbox';
      label.append(checkbox,element('span','GitHubに該当するIssueがないことを確認した'));box.append(label);
      const retry=action('確認して登録を再試行','retry',{confirmNoIssue:true,revision:github.revision},false);
      checkbox.onchange=()=>{retry.disabled=!checkbox.checked;};
    }
  }
  box.append(controls,actionError);return box;
}
function scheduleStatusRefresh() {
  clearTimeout(statusTimer);
  if(!actor||!reports.some(report=>report.github.state==='creating'||report.github.state==='pending'&&report.github.repository))return;
  statusTimer=setTimeout(async()=>{
    const current=actor;
    let result;
    try { result=await api('reports'); }
    catch(error) {
      if(actor!==current)return;
      // 役割を取り直す前に止まったので、直前の操作結果と分類の警告をそのまま残す。
      notice(currentNotice.message,currentNotice.error,currentNotice.roles,readFailure('報告一覧',error.message));
      scheduleStatusRefresh();
      return;
    }
    if(actor!==current)return;
    try {
      await reload(result,{deferRolesNotice:true});
      notice(currentNotice.message,currentNotice.error,classificationWarning());
      updateRegistration(reports.find(item=>item.id===selected));
    } catch(error) {notice(error.message,true);}
    scheduleStatusRefresh();
  },5000);
}

// 条件の値を選ぶと、その場で一覧を絞り込む。メインと種別は、サブの選択肢と件数にも関わるため、選択肢も描き直す。
const filterPanel=mountFilterPanel({root:$('#filter-groups'),onChange:id=>{if(id==='main'||id==='kind')renderFilters();renderList();}});
$('#view-list').onclick=()=>setView('list');$('#view-board').onclick=()=>setView('board');
setView(viewMode,false);
// 日本語の変換中は検索せず、確定してから検索する。
const queueSearch=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(search,300);};
$('#search').oninput=event=>{if(!event.isComposing)queueSearch();};
$('#search').addEventListener('compositionend',queueSearch);
// 「更新」は、GitHubに登録済みの全報告のタグをまとめて取り直してから、一覧を読み直す。タグを取れなくても、一覧は読み直す。
$('#refresh').onclick=async()=>{
  const button=$('#refresh');
  const focused=document.activeElement===button;
  button.disabled=true;
  try {
    let tagError='';
    if(actor.github.enabled)try {await api('github/tags',json({}));} catch(error) {tagError=error.message;}
    await refresh();
    const failed=reports.filter(tagAcquisitionFailed);
    let message='最新の受付情報を読み込みました。';
    if(tagError)message+='GitHubのタグは取得できませんでした。'+tagError+'前回の結果を保持しています。';
    else if(failed.length) {
      message='タグ取得失敗：'+failed.length+'件。';
      // 一括取得が200でも個々の報告には失敗が残る。役割の読込失敗と重なったら、その理由も区別して示す。
      if(rolesError) {
        const reasons=new Set(failed.map(report=>report.github.tags.error).filter(Boolean));
        message+=[...reasons].join(' ');
      }
    }
    notice(message,Boolean(tagError||failed.length),rolesError?rolesNotice(rolesError):'');
  } catch(error) {notice(error.message,true);}
  finally {
    button.disabled=false;
    if(focused && document.activeElement===document.body)button.focus({preventScroll:true});
  }
};
$('#new-report').onclick=async()=>{
  try {
    pending=(await api('uploads')).attachments;
    renderDraftFiles();renderFormCategories();
    draftId ||= crypto.randomUUID(); $('#report-dialog').showModal();
  } catch(error) { notice(error.message,true); }
};
$('#close-form').onclick=()=>$('#report-dialog').close();
const draftFiles=fileSelection($('#report-form').elements.files,$('#file-target'),$('#selected-files'));
$('#report-dialog').addEventListener('cancel',event=>{ if($('#submit-report').disabled) event.preventDefault(); });
$('#report-form').onsubmit=async event=>{
  event.preventDefault(); const form=event.currentTarget;
  if(form.elements.files.disabled)return;
  const files=draftFiles.files;
  const saved=new Map(savedDraftUploads().map(file=>[file.id,file]));
  const confirmed=[...$('#pending-files').querySelectorAll('input:checked')].map(input=>saved.get(input.value));
  const completed=[];
  try {
    validateFiles(confirmed.length,confirmed.reduce((sum,file)=>sum+file.size,0),files);
    $('#form-error').textContent=''; for(const control of form.elements) control.disabled=true; $('#close-form').disabled=true;
    const count=files.length;
    while(files.length) {
      const file=files[0];
      $('#upload-progress').textContent='再現データを保存中 '+(completed.length+1)+' / '+count+' · '+file.name;
      try {
        const attachment=await upload('uploads',file);
        uploaded.set(file,attachment);completed.push(attachment.id);files.shift();
      } catch(error) {
        const known=new Set(savedDraftUploads().map(item=>item.id));
        $('#form-error').textContent=await recoverFile(error,files,known,async()=>{
          pending=(await api('uploads')).attachments;
          return pending;
        },'未登録のデータ');
        return;
      }
    }
    const uploadIds=[...new Set([...confirmed.map(file=>file.id),...completed])];
    $('#upload-progress').textContent='報告を保存しています…';
    const {report}=await api('reports',json({body:form.elements.body.value,reportedVersion:form.elements.reportedVersion.value,requestId:draftId,uploadIds,categories:checkedCategories($('#category-choices')),kind:form.elements.kind.value}));
    form.reset(); uploaded.clear(); pending=[]; draftId=null; $('#report-dialog').close();
    $('#search').value='';
    await refresh(); await openReport(report.id); notice('報告を受け付けました。受付ID: '+report.id);
  } catch(error) { $('#form-error').textContent=error.message+' 入力と保存済みデータは保持しています。'; }
  finally { renderDraftFiles(); for(const control of form.elements) control.disabled=false; $('#close-form').disabled=false; $('#upload-progress').textContent=''; }
};
// 選択欄の外にファイルを落としても入力中の画面を置き換えない。
document.ondragover=document.ondrop=event=>{
  if(event.dataTransfer.types.includes('Files'))event.preventDefault();
};
// 領域を離れる時は編集中の報告や未送信の添付を確認する。入力値は保存しない。
let returnList=null, quickFilters=[];
let showingRelease=false, restoringViews=false;
// 非表示の一覧から横位置を読むと0になるため、切り替える前に控える。
const positions={inbox:0, release:0, boardX:0};
function recordPosition() {
  const detail=$('#detail').classList.contains('mobile-open');
  positions[showingRelease?'release':'inbox']=detail?listPosition.y:scrollY;
  if (!showingRelease) positions.boardX=detail?listPosition.boardX:$('.board')?.scrollLeft??0;
}
function restorePosition() {
  if (!showingRelease && $('.board')) $('.board').scrollLeft=positions.boardX;
  scrollTo(0,positions[showingRelease?'release':'inbox']);
}
function updateFilterButton() {
  const count=Object.entries(filterPanel.snapshot()).filter(([key,values])=>
    values.length && !(key==='status' && values.length===1 && ['checking','received'].includes(values[0]))).length;
  const hidden=$('#filter-groups').hidden;
  const more=$('#more');
  more.setAttribute('aria-expanded',String(!hidden));
  more.textContent='検索条件'+(count?' ('+count+')':'')+(hidden?' ▾':' ▴');
}

function connectViews() {
  const inbox=$('#inbox'), release=$('#release-readiness');
  const listTab=$('.entry-sub [aria-controls="inbox"]');
  const releaseTab=$('.entry-sub [aria-controls="release-readiness"]');
  function switchPanel(next,initial=false) {
    if ($('#detail').classList.contains('mobile-open')) closeReport();
    if (showingRelease===next) return;
    // 切替前に開いた報告の遅い応答で、移動先を覆わない。
    reportRequest++;
    // 初期取得が終わるまでは、まだ空の画面の位置で前回値を上書きしない。
    if (!initial) {
      if (!restoringViews) recordPosition();
      if (location.search && new URLSearchParams(location.search).has('report')) clearReportLink();
      deepLink=null;
    }
    showingRelease=next;
    inbox.hidden=next;
    release.hidden=!next;
    (next?listTab:releaseTab).removeAttribute('aria-current');
    (next?releaseTab:listTab).setAttribute('aria-current','page');
    history.replaceState({...history.state,releaseView:next},'');
    if (!initial) {
      (next?releaseTab:listTab).focus({preventScroll:true});
      restorePosition();
    }
  }
  listTab.onclick=()=>switchPanel(false);
  releaseTab.onclick=()=>switchPanel(true);
  listTab.disabled=releaseTab.disabled=false;
  $('#filter-groups').hidden=!returnList?.expanded;
  positions.inbox=Number(returnList?.y)||0;
  positions.boardX=Number(returnList?.x)||0;
  positions.release=Number(returnList?.releaseY)||0;
  if (history.state?.releaseView) switchPanel(true,true);
  $('.list-head').append($('#refresh'));
  $('#more').onclick=()=>{
    const groups=$('#filter-groups');
    groups.hidden=!groups.hidden;
    updateFilterButton();
  };
}

function connectEntry() {
  // 他の入口から指定された報告には以前の検索を適用しない。
  returnList=deepLink && history.state?.fromPanel!==deepLink ? null : recall('reports');
const initialValues=new WeakMap();
const inputValue=control=>['checkbox','radio'].includes(control.type)?control.checked:control.value;
$('#detail').addEventListener('focusin',e=>{
  if (e.target.form && !initialValues.has(e.target)) initialValues.set(e.target,inputValue(e.target));
});
$('#detail').addEventListener('input',e=>{
  if (e.target.form && e.target.type!=='file') e.target.dataset.edited='true';
});
function unfinished() {
  const draft=$('#report-form').elements;
  return !!(draft.body.value || draft.reportedVersion.value || draft.kind.value!=='bug' ||
    checkedCategories($('#category-choices')).length || $('#body-dialog').open || draftFiles.files.length ||
    [...document.querySelectorAll('#detail form')].some(form=>form.hasFiles?.() ||
      [...form.elements].some(el=>el.dataset.edited && initialValues.get(el)!==inputValue(el))));
}
window.addEventListener('beforeunload',e=>{ if(unfinished()){e.preventDefault();e.returnValue='';} });
window.addEventListener('pagehide',()=>{
  // 初回の一覧取得が失敗したとき、未復元の検索条件と位置を空の画面で上書きしない。
  if (!actor || restoringViews || returnList) return;
  recordPosition();
  remember('reports',{
    selected, filters:filterPanel.snapshot(), query:$('#search').value,
    expanded:!$('#filter-groups').hidden,
    y:positions.inbox, x:positions.boardX, releaseY:positions.release,
  });
});
connectViews();
quickFilters=document.querySelectorAll('#shortcuts [data-status]');
for (const button of quickFilters) {
  button.onclick=()=>{
    if (!actor) return;
    if ($('#detail').classList.contains('mobile-open')) closeReport();
    filterPanel.restore({...filterPanel.snapshot(),status:button.dataset.status?[button.dataset.status]:[]});
    renderFilters();
    void search();
  };
}
}
try { showActor(await api('me'));
  rankControls=mountReportRanks({api,json,actor,onSave:(saved,revision)=>{
    const current=reports.find(item=>item.id===saved.id);
    if(!current||current.revision>saved.revision)return;
    // 自分がランクだけを更新した場合は、開いたままの詳細の入力も残す。
    if(detailReport?.id===saved.id&&detailReport.revision===revision&&saved.revision===revision+1) {
      detailReport.revision=saved.revision;
      detailReport.rank=saved.rank;
    }
    if(openingReport?.id===saved.id&&(!openingReport.saved||openingReport.saved.revision<saved.revision))openingReport.saved=saved;
    if(saved.revision===revision+1)Object.assign(current,{rank:saved.rank,revision:saved.revision,updatedAt:saved.updatedAt});
    else Object.assign(current,saved);
    renderList();
    readiness?.display();
  }});
  connectEntry();
  readiness=mountReadiness($('#release-readiness'),{
    getReports:()=>reports,rankControls,
    refreshReports:async active=>{
      const current=actor;
      const result=await api('reports');
      if(current===actor && active())await reload(result);
    },
    openReport:(id,ref)=>openReport(id,true,undefined,ref).catch(error=>notice(error.message,true))
  });
  restoringViews=!!returnList;
  const restore=new AbortController();
  const cancel=()=>restore.abort();
  if(restoringViews)for(const type of ['pointerdown','keydown','wheel'])window.addEventListener(type,cancel,{signal:restore.signal});
  try {
    await refresh({restorePosition:restoringViews});
    if (restoringViews && !restore.signal.aborted && !$('#detail').classList.contains('mobile-open')) restorePosition();
  } finally {
    restoringViews=false;
    cancel();
  }
} catch(error) { notice(error.message,true); }
