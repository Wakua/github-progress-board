document.addEventListener('DOMContentLoaded', () => {
  const panel = document.getElementById('qa-clock');
  const status = document.createElement('p');
  status.setAttribute('role','status');
  panel.append(status);

  async function refresh(changePhase) {
    const response = await fetch('/qa-phase-response', { method:'POST', body:JSON.stringify(changePhase) });
    if (!response.ok) {
      status.textContent = '架空の応答を設定できませんでした';
      return;
    }
    const button = document.querySelector('#release-panel [data-action="refresh-local-github"]');
    if (button && !button.disabled) {
      status.textContent = '架空のデータを再取得します';
      button.click();
    }
  }
  for (const [label, changePhase] of [['同じデータで再取得（Alt+Shift+U）',false], ['工程だけを変えて再取得（Alt+Shift+I）',true]]) {
    const button = document.createElement('button');
    button.textContent = label;
    button.onclick = () => refresh(changePhase);
    panel.append(button);
  }
  document.addEventListener('keydown', event => {
    if (!event.altKey || !event.shiftKey || event.repeat || !['KeyU','KeyI'].includes(event.code)) return;
    event.preventDefault();
    refresh(event.code === 'KeyI');
  });
});
