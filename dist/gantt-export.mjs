import { exportData } from './gantt-export-data.mjs';

function buildGanttHtml(data, css, runtime) {
  const json = JSON.stringify(data).replaceAll('<', '\\u003c');
  const title = data.milestone.title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${title} | ガントチャート</title>
<style>${css}
:root{color-scheme:dark;font-family:'Yu Gothic UI',Meiryo,sans-serif;background:#171a20;color:#eef2f8}
body{margin:0;line-height:1.6}
main{max-width:1100px;margin:auto;padding:clamp(12px,4vw,28px)}
h1{margin:0;font-size:1.35rem;overflow-wrap:anywhere}
.export-meta{margin:4px 0 12px;color:#bbc7d8;font-size:.85rem}
.export-filters{display:flex;gap:8px 12px;flex-wrap:wrap;align-items:end}
.export-filters label{display:grid;gap:3px;max-width:100%;font-size:.9rem}
.export-filters input,.export-filters select{box-sizing:border-box;max-width:100%;min-height:38px;border:1px solid #829abb;border-radius:5px;padding:4px 8px;color:#eef2f8;background:#1d2533;font:inherit}
.export-filters :focus-visible{outline:3px solid #8dccff;outline-offset:2px}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
</style>
</head>
<body>
<main>
<h1>${title}</h1>
<p class="export-meta" id="export-date"></p>
<div class="export-filters">
<label>作業名<input id="task-search" type="search"></label>
<label>担当<select id="owner-filter"><option value="">すべて</option></select></label>
</div>
<p id="empty-filter" role="status" hidden>該当する作業はありません</p>
<section class="gantt" id="export-chart" aria-label="ガントチャート"></section>
</main>
<script id="gantt-data" type="application/json">${json}</script>
<script>${runtime.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>
`;
}

export function addGanttExport(card, input, result, milestone, options) {
  card.insertAdjacentHTML('afterbegin', '<div class="gantt-export"><button type="button">HTMLを保存</button><details hidden><summary>HTMLをコピー</summary><textarea readonly aria-label="書き出したHTML"></textarea></details><p role="status" hidden></p></div>');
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
