import { adjustmentState, adjustmentView } from './gantt-adjust-view.mjs';
import { editConditions } from './gantt-adjust-conditions.mjs';
import { adjustTask, historyView, simulationDetails } from './gantt-adjust-dialog.mjs';

import { testStage } from './gantt-filter-model.mjs';
import { proposalPanel } from './gantt-proposal-panel.mjs';

export function mountAdjustment(mount,chart,input,result,milestone,options,ui) {
  const card=chart.closest('.gantt');
  const scenario=options.scenario;
  const names=new Map(input.issues.map(t=>[t.key,t.title]));
  const systems=input.issues.filter(t=>testStage(t)==='システムテスト').map(t=>t.key);
  const stop=options.listen?.();
  let controller;
  const deck={goal:'launch',focus:''};
  // The undo button is above the chart. Returning from it must also restore the row
  // in the scrolling document, not only the horizontal position of the time axis.
  const anchors=new WeakMap();
  const taskRow=key=>[...chart.querySelectorAll('[data-task]')].find(el=>el.dataset.task===key);
  function render(key,position,reopen=false) {
    const previous=controller?.capture();
    const scroll=ui.host.scrollLeft;
    const y=chart.querySelector('.timeline-scroll')?.scrollTop;
    if (controller) {
      controller.destroy();
      card.querySelector('.gantt-filter-empty')?.remove();
    }
    const state=adjustmentState(scenario);
    const [data,calc,release,view]=adjustmentView(input,result,milestone,options,state);
    const compare=state ? proposalPanel(card,state,names,deck,adjust,undo,systems) : null;
    function undo(reopen=false){
      const anchor=anchors.get(scenario.history.pop());
      deck.recent=null;
      render(anchor?.key,anchor?.top,reopen);
    }
    function apply(changes,key,choice) {
      const anchor=key ? {key,top:taskRow(key)?.getBoundingClientRect().top}
        : anchors.get(scenario.history.at(-1));
      if(anchor) anchors.set(changes,anchor);
      scenario.history.push(changes);
      deck.recent=choice?names.get(key):null;
      render(anchor?.key,anchor?.top,Boolean(choice));
    }
    const setup=()=>editConditions(card,scenario,names,async (settings,dialog)=>{
      await options.saveConditions(settings,dialog);
      scenario.settings=settings;
      scenario.history=[];
      deck.recent=null;
      render();
    },options.warning);
    function adjust(key,choice,back) {
      if(!state || !state.original.tasks.some(t=>t.key===key&&!t.done)) return false;
      adjustTask(card,state,key,names,(changes,key)=>apply(changes,key,back && choice),choice,back);
      return true;
    }
    function header(root) {
      const title=root.querySelector('.title-row');
      const tools=document.createElement('div');
      tools.className='sim-tools';
      title.querySelector('.wide-theme').after(tools);
      function control(label,action,name) {
        const button=document.createElement('button');
        button.textContent=label;
        button.type='button';
        button.className='sim-'+name;
        button.onclick=action;
        tools.append(button);
      }
      if(options.saveConditions) control(options.warning?.reason?'試算条件 要確認':state?'試算中':'試算条件',setup,'setup');
      if(!state) return;
      compare.column(root);
      const overlap=root.querySelector('.wide-overlap');
      if(overlap) overlap.textContent='試算前の重複';
      if(!options.saveConditions) {
        const tag=document.createElement('span');
        tag.className='sim-status';tag.textContent='試算中';
        tools.append(tag);
      }
      control('対策を比べる ›',()=>compare.open(),'compare');
      const legend=root.querySelector('.legend [data-gantt="release-details"]');
      legend?.insertAdjacentHTML('beforebegin','<span class="key sim-wait-key">前提待ち</span><span class="key sim-interval-key">空き待ち</span>');
      const density=root.querySelector('.timeline-toolbar .density');
      const button=document.createElement('button');
      button.type='button';
      button.className='sim-undo';
      button.textContent='元に戻す';
      button.title=button.ariaLabel='一手取消';
      button.onclick=()=>undo();
      button.disabled=!scenario.history.length;
      density?.before(button);
      control(state.changes.size?'変更 '+state.changes.size+'件':'変更一覧',()=>historyView(card,state,names,()=>apply([])),'history');
      for(const owner of root.querySelectorAll('.wide-owner')) {
        const button=owner.closest('[data-task]');
        const item=state.current.rows.get(button.dataset.task);
        if (!item) continue;
        owner.title='日程・担当を調整（Alt + Enter）';
        if(state.changes.has(item.key)) button.classList.add('sim-changed');
        if(item.ownerWait.length || state.current.schedule.handoffs.some(t=>t.target===item.key&&t.ownerWait.length)) {
          const marker=document.createElement('span');
          marker.className='sim-held';
          marker.textContent='空き待ち';
          owner.append(marker);
        }
      }
    }
    const sim={state,header,adjust,compare,details:key=>simulationDetails(state,key,names),
      editable:key=>state?.original.tasks.some(t=>t.key===key&&!t.done)};
    card.classList.toggle('sim-on',Boolean(state));
    controller=mount(chart,data,calc,release,{...view,sim,onScale:value=>{
      options.scale=value;
      options.onScale?.(value);
    }},ui);
    if (!previous) return;
    previous.chart.history=[];
    controller.restore(previous);
    const timeline=chart.querySelector('.timeline-scroll');
    ui.host.scrollLeft=scroll;
    if(timeline && y!==undefined) timeline.scrollTop=y;
    if(reopen) {
      chart.querySelector('.sim-compare')?.focus({preventScroll:true});
      compare.open();
      return;
    }
    const row=taskRow(key);
    if(!row?.getClientRects().length) {
      chart.querySelector('.sim-history, .sim-setup')?.focus({preventScroll:true});
      return;
    }
    row.focus({preventScroll:true});
    // The ruler can be far below the viewport top before it becomes sticky.
    const top=chart.querySelector('.timeline-ruler').offsetHeight;
    const bottom=innerHeight-chart.querySelector('.wide-readout').offsetHeight-chart.querySelector('.legend').offsetHeight;
    const target=position>=top && position+row.offsetHeight<=bottom ? position : (top+bottom-row.offsetHeight)/2;
    for(let node=row.parentElement;node;node=node.parentElement) {
      if(node===document.scrollingElement || /auto|scroll/.test(getComputedStyle(node).overflowY)) {
        node.scrollTop+=row.getBoundingClientRect().top-target;
      }
    }
  }
  render();
  return {
    capture:()=>controller.capture(), restore:state=>controller.restore(state),
    redraw:()=>controller.redraw(),destroy:()=>{stop?.();controller.destroy();},
  };
}
