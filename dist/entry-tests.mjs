// ガントからは計画の「関連Issue」が一致する場合だけつなぐ。
export function matchingPlans(plans, key) {
  if (!/^https:\/\/github\.com\/[^/?#]+\/[^/?#]+\/issues\/\d+$/i.test(key)) return [];
  return plans.filter(plan=>typeof plan.issue==='string' &&
    plan.issue.trim().replace(/\/$/,'').toLowerCase()===key.toLowerCase());
}

export function bindTestLinks(card) {
  let request;
  const observer=new MutationObserver(changes=>{
    const body=card.querySelector('[data-gantt="details-body"]');
    if (!body || body.querySelector('.entry-plans') || !changes.some(c=>c.target===body)) return;
    request?.abort();
    const issue=body.querySelector('a[href*="/issues/"][target="_blank"]');
    if (!issue || !card.querySelector('dialog[open]')) return;
    const slot=document.createElement('div');
    slot.className='entry-plans';
    const button=document.createElement('button');
    button.type='button'; button.textContent='関連するテスト計画';
    slot.append(button); issue.parentElement.before(slot);
    button.onclick=async()=>{
      request=new AbortController();
      button.disabled=true;
      try {
        const response=await fetch('/api/testing/plans',{headers:{'X-Test-Client':'1'},signal:request.signal});
        if (!response.ok) throw new Error();
        const matches=matchingPlans((await response.json()).plans,issue.href);
        slot.replaceChildren();
        for (const plan of matches) {
          const link=document.createElement('a');
          link.href='/testing/plans.html?plan='+encodeURIComponent(plan.id);
          link.textContent=plan.id+' '+plan.name+' · '+(plan.version||'版未設定');
          slot.append(link);
        }
        if (!matches.length) slot.textContent='関連するテスト計画なし';
        slot.querySelector('a')?.focus();
      } catch {
        button.disabled=false;
        button.textContent='テスト計画を再取得';
      }
    };
  });
  observer.observe(card,{subtree:true,childList:true});
  return ()=>{observer.disconnect();request?.abort();};
}
