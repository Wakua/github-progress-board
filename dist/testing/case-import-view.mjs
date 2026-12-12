import { IMPORT_FIELDS, caseImportRequestTooLarge, caseImportTooLargeMessage, prepareImportRows, readTable, suggestMapping } from './case-import-model.mjs';
import { openCaseWorkbook } from './case-import-workbook.mjs';
import { createCaseRepository } from './repository.mjs';

const repository = createCaseRepository();
const content = document.querySelector('#content');
const notice = document.querySelector('#notice');
const error = document.querySelector('#error');
const toggle = document.querySelector('#view-toggle');
const dialog = document.querySelector('#action-dialog');

let view='source', pasted='', pasteSource='PICT', workbook=null, sheetIndex=0, source='PICT', table, mapping, rows;
let shared={steps:'',expected:''}, planId='', plans=[], imports=[], busy=false, pending=null;
let allRows=false;

function element(tag,text,attributes={}) {
  const node=document.createElement(tag);
  if (text!==undefined) node.textContent=text;
  for (const [key,value] of Object.entries(attributes)) node.setAttribute(key,value);
  return node;
}

function button(text,action,primary=false) {
  const node=element('button',text,{type:'button',...(primary?{class:'primary'}:{})});
  node.addEventListener('click',action);
  return node;
}

function field(label,control) {
  const node=element('label',label);
  node.append(control);
  return node;
}

function select(options,value) {
  const node=element('select');
  for (const [key,text] of options) node.append(element('option',text,{value:key}));
  node.value=value;
  return node;
}

function actions(...nodes) {
  const node=element('div',undefined,{class:'import-actions'});
  node.append(...nodes);
  return node;
}

function message(node,text='') {
  node.textContent=text;
  node.hidden=!text;
}

function showError(cause,node=error) {
  message(node,cause.message);
  node.focus();
}

function render() {
  toggle.textContent=view==='history'?'一括取込':'取込履歴';
  const card=element('div',undefined,{class:'import-card import-form'});
  if (view==='source') sourceView(card);
  else if (view==='mapping') mappingView(card);
  else if (view==='preview') previewView(card);
  else historyView(card);
  content.replaceChildren(card);
}

async function loadPlans() {
  plans=(await repository.loadPlans()).plans.filter(plan=>['Draft','In Progress'].includes(plan.state));
}

function planSelect(selected='',locked=null) {
  const options=locked ? [[locked.id,locked.name]] : [['','追加しない'],...plans.map(plan=>[plan.id,plan.name + ' · ' + plan.id])];
  const node=select(options,locked?.id||selected);
  return node;
}

function openMapping(value,from) {
  table=value; source=from;
  mapping=suggestMapping(table.headers,source);
  message(error); view='mapping'; render();
  content.querySelector('select')?.focus();
}

function sourceView(card) {
  const inputSource=select([['PICT','PICT'],['Excel','Excel']],pasteSource);
  inputSource.addEventListener('change',()=>{pasteSource=inputSource.value;});
  const paste=element('textarea',pasted,{placeholder:'列名のある表を貼り付け',rows:'5'});
  paste.addEventListener('input',()=>{pasted=paste.value;});
  const review=button('列を選ぶ',()=>{
    try { openMapping(readTable(pasted),pasteSource); } catch (cause) { showError(cause); }
  },true);
  card.append(field('貼り付け元',inputSource),field('PICTやExcelの表',paste),actions(review));
  const files=element('input',undefined,{type:'file',accept:'.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
  const fileArea=element('div',undefined,{class:'import-sheet import-form'});
  fileArea.append(field(workbook?'別のExcelファイルを選ぶ':'Excelファイル（.xlsx）',files));
  files.addEventListener('change',async()=>{
    const file=files.files[0];
    if (!file || busy) return;
    busy=true; files.disabled=true; review.disabled=true; toggle.disabled=true;
    try { workbook=await openCaseWorkbook(file); sheetIndex=0; message(error); render(); }
    catch (cause) {
      workbook=null; sheetIndex=0; render(); showError(cause);
    }
    finally { busy=false; files.disabled=false; review.disabled=false; toggle.disabled=false; }
  });
  if (workbook) {
    const sheets=select(workbook.sheets.map((name,index)=>[String(index),name]),String(sheetIndex));
    sheets.addEventListener('change',()=>{sheetIndex=Number(sheets.value);});
    const next=button('Excelの列を選ぶ',async()=>{
      if (busy) return;
      busy=true; next.disabled=true; toggle.disabled=true; files.disabled=true; review.disabled=true;
      try { openMapping(await workbook.read(sheetIndex),'Excel'); }
      catch (cause) { showError(cause); }
      finally { busy=false; next.disabled=false; toggle.disabled=false; files.disabled=false; review.disabled=false; }
    },true);
    fileArea.append(field('ワークシート',sheets),actions(next));
  }
  card.append(fileArea);
}

function mappingView(card) {
  card.append(element('h2','列の対応'));
  const controls=element('div',undefined,{class:'import-mapping'});
  const options=[['','取り込まない'],...IMPORT_FIELDS];
  table.headers.forEach((name,index)=>{
    const control=select(options,mapping[index]);
    control.setAttribute('aria-label',name);
    control.addEventListener('change',()=>{mapping[index]=control.value;});
    controls.append(field(name,control));
  });
  card.append(controls);
  const defaults=element('details');
  defaults.open=!!(shared.steps||shared.expected);
  defaults.append(element('summary','共通の手順・期待結果'));
  for (const [key,label] of [['steps','共通の手順'],['expected','共通の期待結果']]) {
    const control=element('textarea',shared[key]);
    control.addEventListener('input',()=>{shared[key]=control.value;});
    defaults.append(field(label,control));
  }
  const preview=button('プレビュー',async()=>{
    if (busy) return;
    try {
      rows=prepareImportRows(table,mapping,shared);
      const request={action:'import',source,cases:rows,planId:planId||null,requestId:'0'.repeat(36)};
      if (caseImportRequestTooLarge(request)) throw new Error(caseImportTooLargeMessage);
    } catch (cause) { showError(cause); return; }
    busy=true; preview.disabled=true; back.disabled=true; toggle.disabled=true;
    message(error);
    try { await loadPlans(); }
    catch (cause) { plans=[];planId='';showError(new Error('計画を取得できませんでした。ケースの登録だけ行えます。')); }
    finally { busy=false; toggle.disabled=false; }
    allRows=false; view='preview'; render(); content.querySelector('h2').focus();
  },true);
  const back=button('戻る',()=>{view='source';message(error);render();content.querySelector('textarea').focus();});
  card.append(defaults,actions(back,preview));
}

function previewItem(row) {
  const item=element('li',undefined,{class:'import-entry'});
  const detail=element('details');
  detail.append(element('summary',row.title + ' · ' + row.status));
  const list=element('dl');
  for (const [key,caption] of IMPORT_FIELDS) if (row[key] && !['title','status'].includes(key)) {
    list.append(element('dt',caption),element('dd',row[key]));
  }
  if (list.childElementCount) detail.append(list);
  item.append(detail);
  return item;
}

function previewView(card) {
  const active=rows.filter(row=>row.status==='Active').length;
  const drafts=rows.filter(row=>row.status==='Draft').length;
  const summary=[[active,'Active'],[drafts,'Draft'],[rows.length-active-drafts,'Deprecated']]
    .filter(([count])=>count).map(([count,status])=>count+'件 '+status);
  const list=element('ol',undefined,{class:'import-list'});
  list.append(...(allRows?rows:rows.slice(0,10)).map(previewItem));
  card.append(element('h2','プレビュー',{tabindex:'-1'}),element('p',summary.join(' · '),{class:'import-summary'}),list);
  if (!allRows && rows.length>10) card.append(button('全' + rows.length + '件を表示',()=>{
    allRows=true; render(); content.querySelectorAll('summary')[10]?.focus();
  }));
  if (active && plans.length) {
    const target=planSelect(planId);
    target.addEventListener('change',()=>{planId=target.value;});
    card.append(field('Activeの追加先',target));
  }
  card.append(actions(button('キャンセル',()=>location.assign('/testing/')),
    button('列の対応に戻る',()=>{view='mapping';message(error);render();content.querySelector('select').focus();}),
    button(rows.length + '件を登録',async()=>{
      const result=await change({action:'import',source,cases:rows,planId:active&&plans.some(plan=>plan.id===planId)?planId:null});
      if (!result) return;
      pasted='';workbook=null;sheetIndex=0;planId='';shared={steps:'',expected:''};
      message(notice,result.count+'件を登録しました' + (result.added?' · 計画に'+result.added+'件追加':''));
      await showHistory(result.id);
    },true)));
}

async function showHistory(focusId) {
  if (busy) return;
  view='history'; toggle.textContent='一括取込';
  const wait=element('p','読込中…',{role:'status'}); content.replaceChildren(wait);
  busy=true; toggle.disabled=true;
  try {
    imports=(await repository.loadImports()).imports; render();
    if (focusId) document.querySelector('#import-heading-'+focusId)?.focus();
  } catch (cause) { showError(cause); content.replaceChildren(button('再読み込み',()=>showHistory(focusId))); }
  finally { busy=false; toggle.disabled=false; }
}

function historyView(card) {
  card.append(element('h2','取込履歴'));
  if (!imports.length) { card.append(element('p','取込はまだありません。')); return; }
  const list=element('ul',undefined,{class:'import-list'});
  for (const item of imports) {
    const entry=element('li',undefined,{class:'import-entry'});
    const title=item.source+'の取込 · '+new Date(item.createdAt).toLocaleString('ja-JP');
    entry.append(element('h3',title,{id:'import-heading-'+item.id,tabindex:'-1'}),element('p',item.total+'件'+(item.hidden?' · 取り消し '+item.hidden+'件':'')
      +(item.plan?' · '+item.plan.name:''),{class:'import-summary'}));
    const available=[];
    if (item.available) available.push(button('計画へ追加',()=>choosePlan(item)));
    if (item.hidden<item.total) available.push(button('この取込を取り消す',()=>confirmUndo(item)));
    if (item.hidden) available.push(button('取り消したケースを戻す',()=>restore(item)));
    entry.append(actions(...available));
    list.append(entry);
  }
  card.append(list);
}

async function change(input,localError=error) {
  if (busy) return null;
  busy=true; message(localError);
  const lock=[...document.querySelectorAll('button:not([disabled]), select:not([disabled]), textarea:not([disabled])')];
  lock.forEach(node=>{node.disabled=true;});
  const fingerprint=JSON.stringify(input);
  if (pending?.fingerprint!==fingerprint) pending={fingerprint,requestId:crypto.randomUUID()};
  try {
    const result=await repository.saveImport({...input,requestId:pending.requestId});
    pending=null;
    return result;
  } catch (cause) { showError(cause,localError); return null; }
  finally { lock.forEach(node=>{node.disabled=false;}); busy=false; }
}

function actionDialog(title) {
  const heading=element('h2',title,{id:'action-title'});
  const form=element('div',undefined,{class:'import-form'});
  const feedback=element('p',undefined,{class:'case-error',role:'alert',tabindex:'-1',hidden:''});
  dialog.replaceChildren(heading,form,feedback);
  if (!dialog.open) dialog.showModal();
  return {form,feedback,cancel:button('キャンセル',()=>dialog.close())};
}
dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});

async function choosePlan(item) {
  const {form,feedback,cancel}=actionDialog('Activeのケースを計画へ追加');
  form.append(actions(cancel));
  cancel.focus();
  const locked=item.plan?.available ? item.plan : null;
  if (!locked) {
    try { await loadPlans(); } catch (cause) { showError(cause,feedback); return; }
  }
  if (!dialog.open || !feedback.isConnected) return;
  const control=planSelect('',locked);
  if (!locked) control.options[0].text='計画を選ぶ';
  const add=button(item.available+'件を追加',async()=>{
    if (!control.value) return;
    const result=await change({action:'add',id:item.id,planId:control.value},feedback);
    if (!result) return;
    dialog.close();message(notice,'計画に'+result.added+'件追加しました');await showHistory(item.id);
  },true);
  add.disabled=!control.value;
  control.addEventListener('change',()=>{add.disabled=!control.value;});
  form.replaceChildren(field('追加先',control),actions(cancel,add));
  cancel.focus();
}

async function confirmUndo(item) {
  const {form,feedback,cancel}=actionDialog('この取込を取り消す');
  form.append(element('p','対象を確認中…'),actions(cancel));
  cancel.focus();
  let preview;
  try { preview=await repository.previewUndo(item.id); } catch(cause) { showError(cause,feedback);return; }
  if (!dialog.open || !feedback.isConnected) return;
  const counts=element('p','一覧から隠す '+preview.count+'件 · 計画から外す '+preview.planCount+'件 · 残す '+preview.kept+'件');
  counts.setAttribute('aria-live','polite');
  const apply=button('取り消す',async()=>{
    const result=await change({action:'undo',id:item.id,token:preview.token},feedback);
    if (!result) {
      try {
        preview=await repository.previewUndo(item.id);
        counts.textContent='一覧から隠す '+preview.count+'件 · 計画から外す '+preview.planCount+'件 · 残す '+preview.kept+'件';
        apply.disabled=preview.count===0;
      } catch {}
      return;
    }
    dialog.close();
    message(notice,result.count+'件を取り消しました' + (result.kept?' · '+result.kept+'件を保持':''));
    await showHistory(item.id);
  },true);
  apply.disabled=preview.count===0;
  form.replaceChildren(counts,actions(cancel,apply));
  cancel.focus();
}

async function restore(item) {
  const {form,feedback,cancel}=actionDialog('取り消したケースを戻す');
  form.append(element('p',item.hidden+'件をケース一覧へ戻します。'),
    actions(cancel,button('ケースを戻す',async()=>{
      const result=await change({action:'restore',id:item.id},feedback);
      if (!result) return;
      dialog.close();message(notice,result.count+'件を一覧に戻しました');await showHistory(item.id);
    },true)));
  cancel.focus();
}

toggle.addEventListener('click',async()=>{
  message(error);
  if (view==='history') {view='source';message(notice);render();content.querySelector('textarea').focus();} else await showHistory();
});

const params = new URLSearchParams(location.search);
const requirement = params.get('requirement');
const importId = params.get('import');
if (requirement) {
  document.querySelector('.case-navigation').prepend(element('a', '点検していた要求に戻る', {
    href: '/testing/coverage.html?requirement=' + encodeURIComponent(requirement) + '#cases',
  }));
}
render();
if (importId && /^[1-9][0-9]{0,14}$/.test(importId)) void showHistory(importId);
else toggle.disabled = false;
