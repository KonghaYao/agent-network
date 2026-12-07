import { describe, expect, it } from 'vitest';
import type { ContactAnnotationView } from '@/lib/api/types';
import {
  chunkAnnotationUserIds,
  mergeAnnotationBatches,
  primaryDisplayName,
  validateRemark,
  validateTagName,
} from './annotations';

describe('contact annotation helpers', () => {
  it('deduplicates and splits ids into 50-user batches', () => {
    const ids = Array.from({ length: 120 }, (_, index) => `user-${String(index)}`);
    ids.push('user-0', ' ');
    const chunks = chunkAnnotationUserIds(ids);
    expect(chunks.map((chunk) => chunk.length)).toEqual([50, 50, 20]);
    expect(chunks.flat()).toHaveLength(120);
    expect(new Set(chunks.flat()).size).toBe(120);
    expect(chunks.flat()).toEqual([...chunks.flat()].sort());
  });

  it('merges annotations from multiple batches by user id', () => {
    const first: readonly ContactAnnotationView[] = [
      { userId: 'u1', remark: '负责人', tags: [{ id: 't1', name: '重点' }] },
    ];
    const second: readonly ContactAnnotationView[] = [
      { userId: 'u2', remark: null, tags: [] },
      { userId: 'u1', remark: '新备注', tags: [] },
    ];
    const merged = mergeAnnotationBatches([first, second]);
    expect(merged.get('u1')).toMatchObject({ remark: '新备注', tags: [] });
    expect(merged.get('u2')).toMatchObject({ remark: null });
    expect(merged.size).toBe(2);
  });

  it('prefers the remark over the real name and falls back on empty values', () => {
    expect(primaryDisplayName('林可', '设计负责人')).toBe('设计负责人');
    expect(primaryDisplayName('林可', null)).toBe('林可');
    expect(primaryDisplayName('林可', '')).toBe('林可');
  });

  it('validates remark and tag-name length in Chinese', () => {
    expect(validateRemark('   ')).toBeNull();
    expect(validateRemark('a'.repeat(64))).toBeNull();
    expect(validateRemark('a'.repeat(65))).toContain('64');
    expect(validateTagName('')).toContain('请输入');
    expect(validateTagName('a'.repeat(33))).toContain('32');
  });
});
