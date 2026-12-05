import type { ProjectDetail } from '../lib/project-api.ts';

export const LIBRARY_TEMPLATE = ['/Research', '/Decisions', '/Deliverables'] as const;

export function normalizeLibraryPath(value: string | null | undefined): string {
  const raw = (value ?? '').trim();
  if (raw === '' || raw === '/') return '/';
  const withLeading = raw.startsWith('/') ? raw : `/${raw}`;
  const segments = withLeading
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.');
  if (segments.some((segment) => segment === '..')) return '/';
  return segments.length === 0 ? '/' : `/${segments.join('/')}`;
}

export function isTemplatePath(path: string): boolean {
  const normalized = normalizeLibraryPath(path);
  if (normalized === '/') return true;
  return LIBRARY_TEMPLATE.some(
    (template) => normalized === template || normalized.startsWith(`${template}/`),
  );
}

export function joinLibraryPath(directory: string, name: string): string {
  const parent = normalizeLibraryPath(directory);
  const cleanName = name.trim().replace(/^\/+/, '');
  return parent === '/' ? `/${cleanName}` : `${parent}/${cleanName}`;
}

export function parentLibraryPath(path: string): string {
  const normalized = normalizeLibraryPath(path);
  if (normalized === '/') return '/';
  const index = normalized.lastIndexOf('/');
  return index <= 0 ? '/' : normalized.slice(0, index);
}

export function libraryPathName(path: string): string {
  const normalized = normalizeLibraryPath(path);
  if (normalized === '/') return 'Library';
  return normalized.slice(normalized.lastIndexOf('/') + 1);
}

export function breadcrumbSegments(path: string): readonly { readonly name: string; readonly path: string }[] {
  const normalized = normalizeLibraryPath(path);
  if (normalized === '/') return [];
  const segments = normalized.split('/').filter((segment) => segment !== '');
  return segments.map((segment, index) => ({
    name: segment,
    path: `/${segments.slice(0, index + 1).join('/')}`,
  }));
}

export function makeFileName(name: string, format: 'markdown' | 'text'): string {
  const trimmed = name.trim();
  if (trimmed === '') return '';
  if (/\.[^.]+$/.test(trimmed)) return trimmed;
  return `${trimmed}.${format === 'markdown' ? 'md' : 'txt'}`;
}

export function validateLibraryPath(path: string): string | null {
  if (normalizeLibraryPath(path) !== path) return '路径必须是规范化的绝对路径';
  if (path === '/') return '不能写入 Library 根目录';
  if (/[\u0000-\u001f\u007f]/.test(path)) return '路径包含不可见控制字符';
  if (!isTemplatePath(path)) return '固定模板只允许 Research、Decisions、Deliverables 目录';
  return null;
}

export function isMarkdownFile(name: string, mediaType: string | null): boolean {
  const lower = name.toLowerCase();
  return (
    lower.endsWith('.md') ||
    lower.endsWith('.markdown') ||
    mediaType === 'text/markdown' ||
    mediaType === 'text/x-markdown'
  );
}

export function fileGlyph(name: string, kind: 'folder' | 'file'): string {
  if (kind === 'folder') return '⌑';
  const lower = name.toLowerCase();
  if (isMarkdownFile(name, null)) return 'M↓';
  if (/\.(png|jpe?g|gif|webp|svg|avif)$/.test(lower)) return 'IMG';
  if (lower.endsWith('.pdf')) return 'PDF';
  if (/\.(txt|log|csv|tsv)$/.test(lower)) return 'TXT';
  if (/\.(json|ya?ml|toml)$/.test(lower)) return '{}';
  if (/\.(ts|tsx|js|jsx|css|html)$/.test(lower)) return '</>';
  return '▤';
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

export function formatLibraryTime(value: string | null): string {
  if (value === null) return '—';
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

export function canWriteFiles(project: ProjectDetail): boolean {
  return project.project.role !== 'viewer';
}

export function describeLibraryError(error: unknown): {
  readonly title: string;
  readonly message: string;
  readonly status: number;
  readonly code: string;
} {
  if (error instanceof Error && 'status' in error && 'code' in error) {
    const status = Number((error as { status: unknown }).status);
    const code = String((error as { code: unknown }).code);
    if (status === 404) {
      return {
        title: '文件或 Library 不存在',
        message: '它可能已被移动，或你已经没有当前项目的访问权限。',
        status,
        code,
      };
    }
    if (status === 403) {
      return {
        title: '没有文件权限',
        message: '当前项目角色不允许这个操作。文件权限由服务端复核，链接本身不会授权。',
        status,
        code,
      };
    }
    if (code === 'UNAVAILABLE') {
      return {
        title: 'Library 暂时不可用',
        message: '文件服务正在初始化，或暂时不可用。可以稍后重试，不会创建第二个空间。',
        status,
        code,
      };
    }
    if (code === 'STALE_REVISION') {
      return {
        title: '文件已被更新',
        message: '你看到的版本不是最新版本，请重读后再保存。',
        status,
        code,
      };
    }
    return { title: '文件操作失败', message: error.message, status, code };
  }
  return {
    title: '文件操作失败',
    message: '网络请求失败，请检查连接后重试。',
    status: 0,
    code: 'UNKNOWN',
  };
}

export function downloadTextFile(name: string, text: string, mediaType: string): void {
  const blob = new Blob([text], { type: mediaType === '' ? 'text/plain;charset=utf-8' : mediaType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
