// 同じタブで領域を往復する間だけ、表示位置と選択を記憶する。
export function recall(key) {
  try { return JSON.parse(sessionStorage.getItem('board.entry.' + key)); }
  catch { return null; }
}
export function remember(key, value) {
  try { sessionStorage.setItem('board.entry.' + key, JSON.stringify(value)); }
  catch { /* 保存が制限されていても移動できる */ }
}
