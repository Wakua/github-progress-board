import { buildGanttHtml } from './gantt-file.mjs';
import { exportData } from './gantt-export-data.mjs';

export function addGanttExport(card, input, result, milestone, options) {
  card.insertAdjacentHTML('afterbegin', '<div class="gantt-export"><button type="button" aria-label="HTMLを保存">HTML保存</button><details hidden><summary>HTMLをコピー</summary><textarea readonly aria-label="書き出したHTML"></textarea></details><p role="status" hidden></p></div>');
  const controls = card.firstElementChild;
  const button = controls.querySelector('button');
  const copy = controls.querySelector('details');
  const status = controls.querySelector('[role="status"]');
  button.onclick = async () => {
    button.disabled = true;
    copy.hidden = true;
    copy.open = false;
    status.hidden = true;
    try {
      const data = exportData(input, result, milestone, options);
      const assets = await Promise.all(['gantt.css', 'gantt-export-view.bundle.mjs'].map(async name => {
        const response = await fetch(new URL(name, import.meta.url));
        if (!response.ok) throw new Error('Missing export asset: ' + name);
        return response.text();
      }));
      const html = buildGanttHtml(data, ...assets);
      copy.querySelector('textarea').value = html;
      copy.hidden = false;
      const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
      try {
        const download = document.createElement('a');
        download.href = url;
        const name = data.milestone.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 80);
        download.download = 'ガント-' + name + '.html';
        download.click();
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch {
      status.textContent = 'HTMLを保存できませんでした。もう一度お試しください。';
      status.hidden = false;
    } finally {
      button.disabled = false;
    }
  };
}
