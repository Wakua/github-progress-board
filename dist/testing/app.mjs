import { recall, remember } from '../entry-state.mjs';
import { mountCaseEditor } from './case-view.mjs';
import { createCaseRepository } from './repository.mjs';
const { editor, ready } = mountCaseEditor(document.querySelector('main'), { repository: createCaseRepository() });
const params = new URLSearchParams(location.search);
const caseId = params.get('case');
const requirement = params.get('requirement');
if (requirement) {
  const link = document.querySelector('nav a[href="/testing/coverage.html"]');
  link.href = '/testing/coverage.html?requirement=' + encodeURIComponent(requirement) + '#cases';
  link.removeAttribute('aria-label');
  link.textContent = '点検していた要求に戻る';
}
if (params.get('new') === '1') {
  params.delete('new');
  const query = params.toString();
  history.replaceState(null, '', location.pathname + (query ? '?' + query : '') + location.hash);
  void ready.then(() => editor.create());
}
else if (caseId) void ready.then(() => {
  if (editor.snapshot().cases.some(item => item.id === caseId)) editor.select(caseId);
});

window.addEventListener('pagehide',()=>{
  const { selected,category,status,scrollTop,phase }=editor.snapshot();
  if (phase==='ready') remember('cases',{selected,category,status,scrollTop,y:scrollY});
});
const saved=!location.search && recall('cases');
if (saved) void ready.then(()=>{
  const {cases,categories}=editor.snapshot();
  if (categories.includes(saved.category) || !saved.category) editor.filter(saved);
  if (cases.some(item=>item.id===saved.selected)) editor.select(saved.selected);
  editor.setScroll(saved.scrollTop);
  requestAnimationFrame(()=>window.scrollTo(0,Number(saved.y)||0));
});
