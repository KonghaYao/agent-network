/**
 * Clipboard access differs between secure contexts, embedded browsers and
 * jsdom. Prefer the async API; fall back to a transient textarea so copying a
 * message never silently does nothing.
 */
export async function copyText(text: string): Promise<void> {
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
  if (clipboard !== undefined && typeof clipboard.writeText === 'function') {
    await clipboard.writeText(text);
    return;
  }

  if (typeof document === 'undefined') throw new Error('当前环境不支持复制');
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-1000px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    if (!document.execCommand('copy')) throw new Error('复制失败，请手动选择文字复制');
  } finally {
    textarea.remove();
  }
}
