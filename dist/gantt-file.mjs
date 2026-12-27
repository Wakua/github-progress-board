export function buildGanttHtml(data, css, runtime) {
  const json = JSON.stringify(data).replaceAll('<', '\\u003c');
  const title = data.milestone.title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${title} | ガントチャート</title>
<style id="gantt-css">${css}</style>
<style>
:root{color-scheme:dark;font-family:'Yu Gothic UI',Meiryo,sans-serif;background:#171a20;color:#eef2f8}
body{margin:0;line-height:1.6}
main{max-width:1100px;margin:auto;padding:clamp(12px,4vw,28px)}
h1{margin:0;font-size:1.35rem;overflow-wrap:anywhere}
main:has(.gantt-wide){max-width:none;padding:0}
main:has(.gantt-wide) h1{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
main:has(.gantt-wide) .gantt-wide{margin:0}
main:has(.gantt-wide) .export-meta{background:#e9eff6;color:#153451;font-size:11px;line-height:16px;padding:0 6px;margin:0}

  main:has(.gantt-wide){display:flex;flex-direction:column}
  main:has(.gantt-wide) .export-meta{order:1}
main:has(.wide-dark) .export-meta{background:#24384e;color:#e2edf8}
.export-meta{margin:4px 0 12px;color:#bbc7d8;font-size:.85rem}

.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
</style>
</head>
<body>
<main>
<h1>${title}</h1>
<p class="export-meta" id="export-date"></p>

<section class="gantt" aria-label="ガントチャート"><div class="gantt-filters"></div><div class="gantt-chart-view" id="export-chart"></div></section>
</main>
<script id="gantt-data" type="application/json">${json}</script>
<script>${runtime.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>
`;
}
