import type { FileEntryView, FileSpaceStatus } from '@/lib/api/types';

export const LIBRARY_UPLOAD_MAX_BYTES = 16 * 1024 * 1024;

export function isMarkdownFile(name: string, mediaType: string | null): boolean {
  const lower = name.toLowerCase();
  return (
    lower.endsWith('.md') ||
    lower.endsWith('.markdown') ||
    mediaType === 'text/markdown' ||
    mediaType === 'text/x-markdown'
  );
}

export function isTextualFile(name: string, mediaType: string | null): boolean {
  if (mediaType !== null && mediaType.startsWith('text/')) return true;
  if (
    mediaType !== null &&
    [
      'application/json',
      'application/xml',
      'application/yaml',
      'application/x-yaml',
      'application/javascript',
      'application/typescript',
      'application/sql',
    ].includes(mediaType)
  ) {
    return true;
  }
  return /\.(md|markdown|txt|json|ya?ml|csv|ts|tsx|js|jsx|go|rs|py|sql|html|css|sh|toml|ini|log)$/i.test(
    name,
  );
}

export type FileKindLabel = '文件夹' | 'Markdown' | '文本' | '代码' | '图片' | 'PDF' | '文件';

export function fileKindLabel(
  entry: Pick<FileEntryView, 'kind' | 'name' | 'mediaType'>,
): FileKindLabel {
  if (entry.kind === 'folder') return '文件夹';
  const lower = entry.name.toLowerCase();
  if (isMarkdownFile(entry.name, entry.mediaType)) return 'Markdown';
  if (/\.(png|jpe?g|gif|webp|svg|avif)$/.test(lower)) return '图片';
  if (lower.endsWith('.pdf') || entry.mediaType === 'application/pdf') return 'PDF';
  if (/\.(ts|tsx|js|jsx|go|rs|py|sql|html|css|sh|json|ya?ml|toml)$/.test(lower)) return '代码';
  if (isTextualFile(entry.name, entry.mediaType)) return '文本';
  return '文件';
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

export function formatLibraryTime(value: string | null): string {
  if (value === null || value.length === 0) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatExpiry(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '即将过期';
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
}

export function authorLabel(input: {
  readonly authorName: string | null;
  readonly authorUserId: string | null;
  readonly authorActorId: string | null;
}): string {
  if (input.authorName !== null && input.authorName.trim() !== '') return input.authorName;
  if (input.authorUserId !== null) return `用户 ${input.authorUserId.slice(0, 8)}`;
  if (input.authorActorId !== null) return `外部作者 ${input.authorActorId.slice(0, 8)}`;
  return '未知作者';
}

export function spaceStatusLabel(status: FileSpaceStatus): string {
  switch (status) {
    case 'ready':
      return '已就绪';
    case 'provisioning':
      return '初始化中';
    case 'error':
      return '初始化失败';
  }
}

export function fileExtension(name: string): string {
  const index = name.lastIndexOf('.');
  return index <= 0 ? '' : name.slice(index + 1).toLowerCase();
}

export function downloadTextFile(name: string, text: string, mediaType: string): void {
  const blob = new Blob([text], {
    type: mediaType.length === 0 ? 'text/plain;charset=utf-8' : mediaType,
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
