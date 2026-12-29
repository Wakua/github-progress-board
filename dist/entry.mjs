import { recall, remember } from './entry-state.mjs';
const $ = selector => document.querySelector(selector);
const area = location.pathname.startsWith('/testing') ? 'testing'
  : location.pathname.startsWith('/bugs') ? 'bugs' : 'progress';
const tabs = [
  ['/testing/plans.html', 'テスト計画', '計画'],
  ['/testing/', 'テストケース', 'ケース'],
  ['/testing/coverage.html', '要求とテストの点検', '点検'],
  ['/testing/decision-tables.html', 'デシジョンテーブル', 'DT'],
];
const paths = {
  progress:'M4 3v17h17M8 6h6M11 11h9M8 16h8',
  testing:'M9 4H5v17h14V4h-4M9 2h6v4H9zM8 13l3 3 5-6',
  bugs:'M3 4h18v13H9l-6 4zM12 7v4m0 2v1',
  project:'M4 6l1 1 2-3m3 2h10M4 12l1 1 2-3m3 2h10M4 18l1 1 2-3m3 2h10',
};
function icon(key) {
  return '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+paths[key]+'"/></svg>';
}
function compact(node, name, short) {
  node.setAttribute('aria-label',name);
  const full = document.createElement('span'), small = document.createElement('span');
  full.className='entry-long'; full.textContent=name;
  small.className='entry-short'; small.textContent=short;
  node.replaceChildren(full, small);
}

function mountEntry() {
  const top=document.createElement('div');
  top.className='entry-top';
  top.innerHTML='<div class="entry-project">'+icon('project')+'</div><div role="navigation" aria-label="領域"></div>';
  const project=top.firstElementChild, destinations=top.lastElementChild;
  const pages = [...tabs.map(([path])=>path), '/testing/import.html'];
  const last = recall('testing');
  const target = new URL(pages.includes(last?.path) ? last.path : tabs[0][0],location.origin);
  const fields = target.pathname===tabs[2][0] ? ['requirement','combination'] : target.pathname===tabs[3][0] ? ['table'] : [];
  for (const key of fields) if (typeof last?.[key]==='string') target.searchParams.set(key,last[key]);
  if (fields.length && typeof last?.hash==='string') target.hash=last.hash;
  const resume=target.pathname+target.search+target.hash;
  for (const [key,title,path,id] of [
    ['progress','今日の進捗','/','progress-link'],
    ['testing','テスト管理',resume,'test-management-link'],
    ['bugs','バグ管理','/bugs/','bug-reporting-link'],
  ]) {
    const localOnly = key!=='progress' && document.documentElement.dataset.storageMode==='cloud';
    const link=$('#'+id) ?? document.createElement('a');
    if (localOnly) link.hidden=true;
    link.className=''; link.id=id; link.href=path; link.innerHTML=icon(key)+title;
    if (area===key) {
      link.setAttribute('aria-current','page');
      if (key==='testing') link.href=tabs[0][0];
    }
    destinations.append(link);
  }
  if (area==='progress') {
    const select=$('#project-switch');
    select.setAttribute('aria-label','表示するプロジェクト');
    const label=select.parentElement;
    project.append(select);
    label.remove();
    top.append($('#storage-label'));
    const tools=document.createElement('details');
    tools.className='entry-tools';
    tools.innerHTML='<summary aria-label="プロジェクトの操作">•••</summary><div><div id="entry-fetched"></div></div>';
    tools.lastElementChild.append($('.workspace-toolbar'),$('#open-overview'));
    top.append(tools);
    document.addEventListener('click',e=>{ if(!tools.contains(e.target)||e.target.closest('button')) tools.open=false; });
    top.onkeydown=e=>{ if(e.key==='Escape'&&tools.open){tools.open=false;tools.firstElementChild.focus();} };
    $('.topbar').replaceWith(top);
    const tabs=$('.view-tabs');
    const row=document.createElement('div');
    row.className='entry-sub';
    tabs.before(row); row.append(tabs);
    tabs.insertBefore($('#tab-release'),$('#tab-attention'));
    for (const [key,short] of [['gantt','全作業'],['my-work','自分'],['iterations','週'],['release','リリース'],['attention','要対応']]) {
      const tab=$('#tab-'+key);
      compact(tab,tab.textContent,short);
    }
    const toggle=document.createElement('button');
    toggle.className='entry-full'; toggle.type='button';
    row.append(toggle);
    function expand(full) {
      const chart=$('.gantt-wide');
      const offset=chart?.getBoundingClientRect().top;
      document.body.classList.toggle('entry-expanded',full);
      toggle.textContent=full?'通常表示':'全画面';
      toggle.setAttribute('aria-pressed',String(full));
      if (chart && offset<0) window.scrollBy(0,chart.getBoundingClientRect().top-offset);
      window.dispatchEvent(new Event('resize'));
    }
    toggle.setAttribute('aria-pressed','false');
    toggle.textContent='全画面';
    toggle.onclick=()=>expand(!document.body.classList.contains('entry-expanded'));
    document.addEventListener('keydown', e=>{
      if(e.key==='Escape' && document.body.classList.contains('entry-expanded') &&
        !$('dialog[open]') && !e.defaultPrevented && e.target===toggle) expand(false);
    });
    return;
  }
  document.body.prepend(top);
  if (area==='testing') {
    const nav=$('nav[aria-label="管理画面"]');
    nav.classList.add('entry-sub');
    const here=location.pathname.replace(/index\.html$/, '').replace(/^\/testing$/, '/testing/');
    nav.replaceChildren();
    for (const [path,name,short] of tabs) {
      const link=document.createElement('a');
      link.href=path; compact(link,name,short);
      if (path===here || (path==='/testing/' && here==='/testing/import.html')) link.setAttribute('aria-current','page');
      nav.append(link);
    }
    const add=document.createElement('a');
    add.href='/testing/?new=1'; add.className='entry-add';
    compact(add,'＋ ケース追加','＋ ケース');
    nav.append(add);
    window.addEventListener('pagehide',()=>{
      const params=new URLSearchParams(location.search);
      remember('testing',{path:here,requirement:params.get('requirement'),combination:params.get('combination'),
        table:params.get('table'),hash:location.hash});
    });
  } else {
    top.append($('#account'));
    $('.topbar').remove();
    const nav=document.createElement('div');
    nav.className='entry-sub';
    nav.innerHTML='<button disabled aria-controls="inbox" aria-current="page">報告一覧</button><button disabled aria-controls="release-readiness">公開判断</button>';
    const add=$('#new-report');
    add.className='entry-add'; add.hidden=true; nav.append(add);
    top.after(nav);
  }
}
mountEntry();
