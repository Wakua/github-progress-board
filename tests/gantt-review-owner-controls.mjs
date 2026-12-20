// Only the explicit refresh control advances this fictional dataset.
let changeOwners = false;
document.addEventListener('click', event => {
  if (event.target.closest('[data-action="refresh-local-github"]')) changeOwners = true;
}, true);
const fetchNormally = window.fetch.bind(window);
window.fetch = (input, options) => {
  if (!changeOwners || input !== '/api/github/refresh') return fetchNormally(input, options);
  const headers = new Headers(options?.headers);
  headers.set('X-Gantt-QA-Owner-Refresh', '1');
  return fetchNormally(input, { ...options, headers });
};
