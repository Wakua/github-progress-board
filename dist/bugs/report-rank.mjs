const options=[
  ['A','公開を止める'],
  ['B','対処するか持ち越すかを判断'],
  ['C','持ち越し候補'],
  ['','未設定']
];

function node(tag,text,style) {
  const el=document.createElement(tag);
  if(text)el.textContent=text;
  if(style)el.className=style;
  return el;
}

export function mountReportRanks({api,json,actor,onSave}) {
  function row(report,open,ref='') {
    const group=node('div',null,'ranked-row');
    const button=node('button',null,'report-rank');
    button.type='button';
    button.dataset.rankFor=report.id;
    button.dataset.origin=ref;
    bind(button,report);
    group.append(button,open);
    return group;
  }

  function bind(button,report) {
    const editable=actor.role==='admin'||report.isOwn;
    button.textContent=button.dataset.rank=report.rank??'';
    button.title='ランク '+(report.rank??'未設定')+'・'+(editable?'変更と履歴':'履歴');
    button.setAttribute('aria-label',report.title+' '+button.title);
    button.setAttribute('aria-haspopup','dialog');
    button.onclick=()=>show(report,button,editable);
  }

  // 保存応答が届いたら、フォーカスを動かさず表示と次の編集元を一緒に更新する。
  function refresh(root,report) {
    for(const button of root.querySelectorAll('.report-rank')){
      if(button.dataset.rankFor===report.id)bind(button,report);
    }
  }

  async function show({id,title,rank,revision},origin,editable) {
    const route='reports/'+id+'/rank';
    const dialog=node('dialog',null,'rank-dialog');
    const heading=node('h2','ランク · '+title);
    heading.id='rank-title';
    dialog.setAttribute('aria-labelledby',heading.id);
    const form=node('form'),choice=node('select'),name=node('input');
    const message=node('p','履歴を取得中…','rank-message');
    message.setAttribute('role','alert');
    const history=node('ol'),actions=node('div',null,'rank-actions');
    const save=node('button','保存'),cancel=node('button',editable?'キャンセル':'閉じる','quiet');
    cancel.type='button';
    save.type='submit';
    let pending=false,stale=false,request;
    const changed=()=>{
      save.disabled=pending||stale||choice.value===(rank??'')||!name.value.trim();
    };
    if(editable) {
      const rankLabel=node('label','ランク'),nameLabel=node('label','名前（自己申告）');
      for(const [value,label] of options)choice.add(new Option(value?value+'　'+label:label,value));
      choice.value=rank??'';
      name.required=true;
      name.maxLength=100;
      name.autocomplete='off';
      rankLabel.append(choice);
      nameLabel.append(name);
      form.append(rankLabel,nameLabel);
      form.oninput=changed;
      actions.append(save);
      changed();
    }
    actions.append(cancel);
    form.append(actions);
    dialog.append(heading,form,message,node('h3','変更履歴（名前は自己申告）'),history);
    document.body.append(dialog);
    cancel.onclick=()=>dialog.close();
    dialog.oncancel=event=>{if(pending)event.preventDefault();};
    dialog.onclose=()=>{
      dialog.remove();
      const target=Array.from(document.querySelectorAll('.report-rank')).find(b=>
        b.dataset.rankFor===id&&b.dataset.origin===origin.dataset.origin);
      (target??document.querySelector('#list-heading')).focus();
    };
    function conflict() {
      stale=true;
      changed();
      message.textContent='報告が変わりました。閉じて「更新」し、内容を確認してください。';
    }
    form.onsubmit=async event=>{
      event.preventDefault();
      if(!editable||save.disabled)return;
      const value=choice.value||null;
      if(!request||request.rank!==value||request.name!==name.value)
        request={rank:value,name:name.value,revision,requestId:crypto.randomUUID()};
      pending=true;
      choice.disabled=name.disabled=cancel.disabled=true;
      changed();
      message.textContent='保存中…';
      try {
        const {report}=await api(route,json(request));
        onSave(report,revision);
        dialog.close();
      } catch(error) {
        if(error.status===409)conflict();
        else message.textContent='ランクを保存できませんでした。'+error.message;
      } finally {
        pending=false;
        choice.disabled=name.disabled=cancel.disabled=false;
        changed();
      }
    };
    dialog.showModal();
    try {
      const data=await api(route);
      if(!dialog.open)return;
      if(!pending&&!request) {
        if(data.revision!==revision||data.rank!==rank)conflict();
        else message.textContent='';
      }
      if(!data.history.length)history.append(node('li','変更なし'));
      for(const change of data.history) {
        const entry=node('li');
        entry.append(node('b',(change.previousRank??'未設定')+' → '+(change.rank??'未設定')),
          node('span',change.name),node('time',new Date(change.at).toLocaleString('ja-JP')));
        history.append(entry);
      }
    } catch(error) {
      history.append(node('li','履歴を取得できませんでした。'+error.message));
      if(!pending&&!request)message.textContent='';
    }
  }
  return {row,refresh};
}
