// ガントからは計画の「関連Issue」が一致する場合だけつなぐ。
export function matchingPlans(plans, key) {
  if (!/^https:\/\/github\.com\/[^/?#]+\/[^/?#]+\/issues\/\d+$/i.test(key)) return [];
  return plans.filter(plan=>typeof plan.issue==='string' &&
    plan.issue.trim().replace(/\/$/,'').toLowerCase()===key.toLowerCase());
}

export function bindTestLinks(card,selectedTask) {
  let request;
  const observer=new MutationObserver(changes=>{
    const body=card.querySelector('[data-gantt="details-body"]');
    if (!body || body.querySelector('.entry-plans') || !changes.some(c=>c.target===body)) return;
    request?.abort();
    const key=selectedTask();
    const issue=[...body.querySelectorAll('a[target="_blank"]')].find(a=>a.href===key && a.pathname.includes('/issues/'));
    if (!issue || !card.querySelector('dialog[open]')) return;
    const slot=document.createElement('div');
    slot.className='entry-plans';
    const button=document.createElement('button');
    button.type='button'; button.textContent='関連するテスト計画';
    const message=document.createElement('span');
    message.setAttribute('role','status');
    slot.append(button,message); issue.parentElement.before(slot);
    button.onclick=async()=>{
      request=new AbortController();
      button.disabled=true;
      message.textContent='';
      try {
        const response=await fetch('/api/testing/plans',{headers:{'X-Test-Client':'1'},signal:request.signal});
        if (!response.ok) {
          message.textContent='テスト計画を取得できません（HTTP '+response.status+'）';
          return;
        }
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
      } catch (error) {
        if (error.name!=='AbortError') message.textContent='テスト計画の通信または応答に問題があります。';
      } finally {
        button.disabled=false;
        if (message.textContent) button.textContent='テスト計画を再取得';
      }
    };
  });
  observer.observe(card,{subtree:true,childList:true});
  return ()=>{observer.disconnect();request?.abort();};
}
