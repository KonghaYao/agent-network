import { describe, expect, it } from 'vitest';
import {
  breadcrumbSegments,
  isCanonicalLibraryPath,
  isTemplatePath,
  joinLibraryPath,
  makeFileName,
  normalizeLibraryPath,
  parentLibraryPath,
  validateFileName,
  validateLibraryPath,
} from './paths';

describe('library paths', () => {
  it('normalizes absolute paths and rejects traversal segments', () => {
    expect(normalizeLibraryPath('Research/Notes.md')).toBe('/Research/Notes.md');
    expect(normalizeLibraryPath('/Research//Notes.md')).toBe('/Research/Notes.md');
    expect(normalizeLibraryPath('/Research/../etc')).toBe('/');
    expect(isCanonicalLibraryPath('/Research/Notes.md')).toBe(true);
    expect(isCanonicalLibraryPath('/Research//Notes.md')).toBe(false);
    expect(isCanonicalLibraryPath('Research/Notes.md')).toBe(false);
  });

  it('restricts writes to the three template roots', () => {
    expect(isTemplatePath('/')).toBe(true);
    expect(isTemplatePath('/Research/Archive')).toBe(true);
    expect(isTemplatePath('/Other')).toBe(false);
    expect(validateLibraryPath('/Research/new.md')).toBeNull();
    expect(validateLibraryPath('/')).toBe('不能写入资料库根目录');
    expect(validateLibraryPath('/Other/new.md')).toContain('固定模板');
    expect(validateLibraryPath('Research/new.md')).toContain('绝对路径');
  });

  it('joins, splits and validates names', () => {
    expect(joinLibraryPath('/', 'Research')).toBe('/Research');
    expect(joinLibraryPath('/Research', 'a.md')).toBe('/Research/a.md');
    expect(parentLibraryPath('/Research/Archive/a.md')).toBe('/Research/Archive');
    expect(parentLibraryPath('/Research')).toBe('/');
    expect(breadcrumbSegments('/Research/Archive')).toEqual([
      { name: 'Research', path: '/Research' },
      { name: 'Archive', path: '/Research/Archive' },
    ]);
    expect(validateFileName('a.md')).toBeNull();
    expect(validateFileName('a/b.md')).toContain('/');
    expect(validateFileName('..')).toContain('..');
    expect(makeFileName('notes', 'markdown')).toBe('notes.md');
    expect(makeFileName('notes.txt', 'markdown')).toBe('notes.txt');
  });
});
