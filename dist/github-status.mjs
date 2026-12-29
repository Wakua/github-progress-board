// GitHub Project の Status の比較専用。表示・保存には取得した原文を使う。
export function statusKey(value) {
  return typeof value === 'string' ? value.replace(/[A-Z]/g, letter => letter.toLowerCase()) : value;
}
