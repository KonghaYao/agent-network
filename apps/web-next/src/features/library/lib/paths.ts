/**
 * The server only enforces absolute paths, but the product keeps project files
 * inside the three template roots. These helpers are the single client-side
 * source of truth for that narrower rule.
 */
export const LIBRARY_TEMPLATE = ['/Research', '/Decisions', '/Deliverables'] as const;
export const LIBRARY_PATH_MAX_BYTES = 1_800;

export function normalizeLibraryPath(value: string | null | undefined): string {
  const raw = (value ?? '').trim();
  if (raw === '' || raw === '/') return '/';
  const withLeading = raw.startsWith('/') ? raw : `/${raw}`;
  const segments = withLeading.split('/').filter((segment) => segment !== '' && segment !== '.');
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
  if (normalized === '/') return '资料库';
  return normalized.slice(normalized.lastIndexOf('/') + 1);
}

export interface BreadcrumbSegment {
  readonly name: string;
  readonly path: string;
}

export function breadcrumbSegments(path: string): readonly BreadcrumbSegment[] {
  const normalized = normalizeLibraryPath(path);
  if (normalized === '/') return [];
  const segments = normalized.split('/').filter((segment) => segment !== '');
  return segments.map((segment, index) => ({
    name: segment,
    path: `/${segments.slice(0, index + 1).join('/')}`,
  }));
}

export function isCanonicalLibraryPath(path: string): boolean {
  if (!path.startsWith('/')) return false;
  if (path === '/') return true;
  if (path.endsWith('/') || path.includes('//')) return false;
  return path
    .split('/')
    .slice(1)
    .every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

/** Returns a user-facing error, or null when the path may be written. */
export function validateLibraryPath(path: string): string | null {
  if (!isCanonicalLibraryPath(path)) return '路径必须是规范化的绝对路径，不能包含 . 或 ..';
  if (hasControlCharacters(path)) return '路径包含不可见控制字符';
  if (new TextEncoder().encode(path).byteLength > LIBRARY_PATH_MAX_BYTES) {
    return `路径不能超过 ${String(LIBRARY_PATH_MAX_BYTES)} 字节`;
  }
  if (path === '/') return '不能写入资料库根目录';
  if (!isTemplatePath(path)) {
    return '固定模板只允许 Research、Decisions、Deliverables 目录';
  }
  return null;
}

export function validateFileName(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed === '') return '文件名不能为空';
  if (trimmed === '.' || trimmed === '..') return '文件名不能是 . 或 ..';
  if (/[/\\]/.test(trimmed)) return '文件名不能包含 / 或 \\';
  if (hasControlCharacters(trimmed)) return '文件名包含不可见控制字符';
  return null;
}

export function makeFileName(name: string, format: 'markdown' | 'text'): string {
  const trimmed = name.trim();
  if (trimmed === '') return '';
  if (/\.[^.]+$/.test(trimmed)) return trimmed;
  return `${trimmed}.${format === 'markdown' ? 'md' : 'txt'}`;
}
