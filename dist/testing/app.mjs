import { mountCaseEditor } from './case-view.mjs';
import { createCaseRepository } from './repository.mjs';
const { editor, ready } = mountCaseEditor(document.querySelector('main'), { repository: createCaseRepository() });
const params = new URLSearchParams(location.search);
const caseId = params.get('case');
const requirement = params.get('requirement');
if (requirement) {
  const link = document.querySelector('nav a[href="/testing/coverage.html"]');
  link.href = '/testing/coverage.html?requirement=' + encodeURIComponent(requirement) + '#cases';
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
