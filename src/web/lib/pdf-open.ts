/**
 * PDF 预览入口：优先交给浏览器原生阅读器。
 *
 * `window.open(url, '_blank', 'noopener,noreferrer')` 在带 `noopener` 时
 * 即使成功也返回 null，无法区分“已打开新标签”和“被弹窗拦截”。这里先打开
 * 一个空白标签探测拦截，再用子文档里的 `noreferrer` 链接导航：既保留
 * 可检测的返回值，也不向 `/f/` 发送 Referer，并在导航后断开 opener。
 */

import { fileSafeUrl, type RoomFileItem } from './files-ui';

/** 返回 false 表示浏览器拦截了弹窗；调用方应打开带兜底链接的预览弹窗。 */
export function openPdfFileInNewTab(item: RoomFileItem): boolean {
  const url = fileSafeUrl(item.preview_url || item.download_url || item.public_url);
  return url ? openUrlInNewTab(url) : false;
}

export function openUrlInNewTab(url: string): boolean {
  let opened: Window | null = null;
  try {
    opened = window.open('', '_blank');
  } catch {
    return false;
  }
  if (!opened) return false;

  try {
    opened.opener = null;
    const doc = opened.document;
    const anchor = doc.createElement('a');
    anchor.href = url;
    anchor.rel = 'noreferrer';
    anchor.referrerPolicy = 'no-referrer';
    anchor.style.display = 'none';
    (doc.body ?? doc.documentElement).appendChild(anchor);
    anchor.click();
    return true;
  } catch {
    try {
      opened.location.replace(url);
      return true;
    } catch {
      opened.close();
      return false;
    }
  }
}
