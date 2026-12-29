const storageKey = 'progress-tool.gantt-name-width.v1';
const maxNameWidth = 720;

function savedWidth() {
  try {
    const width = Number(localStorage.getItem(storageKey));
    if (Number.isInteger(width) && width >= 108 && width <= maxNameWidth) return width;
  } catch { /* Storage may be unavailable in a local HTML file. */ }
  return null;
}

export function mountNameWidth(frame, selection, redraw) {
  const header = frame.querySelector('.name-header');
  const timeline = frame.querySelector('.timeline-scroll');
  const grip = document.createElement('span');
  grip.className = 'name-grip';
  grip.tabIndex = 0;
  grip.setAttribute('role', 'separator');
  grip.setAttribute('aria-orientation', 'vertical');
  grip.setAttribute('aria-label', '作業名の列幅');
  grip.title = 'ドラッグか左右キーで幅を変更。ダブルクリックかEnterで元に戻す';
  grip.setAttribute('aria-description', grip.title);
  header.append(grip);

  if (selection.nameWidth === undefined) selection.nameWidth = savedWidth();
  let drag = null;
  let min, max;
  const constrain = width => Math.max(min, Math.min(max, Math.round(width)));

  function sync() {
    if (!timeline.clientWidth) return;
    const style = getComputedStyle(frame);
    const available = timeline.clientWidth - parseFloat(style.getPropertyValue('--column-gap'));
    const reserve = Math.min(240, Math.max(96, Math.ceil(available * 0.3)));
    max = Math.min(maxNameWidth, Math.max(144, available - reserve));
    min = Math.min(max, parseFloat(style.getPropertyValue('--min-name-width')));
    // Constrain only the displayed width. Resizing a window must not overwrite the preference.
    const width = drag?.preview ?? selection.nameWidth;
    if (width === null) frame.style.removeProperty('--name-width');
    else frame.style.setProperty('--name-width', constrain(width) + 'px');
    grip.setAttribute('aria-valuemin', min);
    grip.setAttribute('aria-valuemax', max);
    const displayed = header.offsetWidth;
    grip.setAttribute('aria-valuenow', displayed);
    grip.setAttribute('aria-valuetext', displayed + 'ピクセル');
  }

  function commit(width) {
    selection.nameWidth = width;
    redraw();
    try {
      if (width === null) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, String(width));
    } catch { /* Keep this chart usable even if the browser blocks storage. */ }
  }
  grip.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary || drag) return;
    event.preventDefault();
    grip.focus({ preventScroll: true });
    grip.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, start: header.offsetWidth };
  };
  grip.onpointermove = event => {
    if (event.pointerId !== drag?.id) return;
    const width = constrain(drag.start + event.clientX - drag.x);
    if (width === header.offsetWidth) return;
    drag.preview = width;
    redraw();
  };
  grip.onpointerup = event => {
    if (event.pointerId !== drag?.id) return;
    const width = constrain(drag.start + event.clientX - drag.x);
    const changed = width !== drag.start;
    drag = null;
    if (changed) commit(width);
    else redraw();
  };
  function cancel() {
    drag = null;
    redraw();
  }
  grip.onlostpointercapture = event => {
    if (event.pointerId === drag?.id) cancel();
  };
  grip.ondblclick = () => commit(null);
  grip.onkeydown = event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (drag) {
      if (event.key === 'Escape') {
        grip.releasePointerCapture(drag.id);
        cancel();
      }
      return;
    }
    if (!['ArrowLeft', 'ArrowRight', 'Enter'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Enter') return commit(null);
    const width = constrain(header.offsetWidth + (event.key === 'ArrowRight' ? 8 : -8));
    if (width !== header.offsetWidth) commit(width);
  };
  return sync;
}
