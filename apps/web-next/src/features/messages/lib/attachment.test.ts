import { describe, expect, it } from 'vitest';
import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_MAX_COUNT,
  attachmentPreviewKind,
  formatAttachmentBytes,
  validateAttachmentSelection,
} from './attachment';

function makeFile(name: string, size: number, type = 'application/octet-stream'): File {
  const file = new File(['x'], name, { type });
  Object.defineProperty(file, 'size', { value: size, configurable: true });
  return file;
}

describe('attachment validation', () => {
  it('accepts files within the size and count limits', () => {
    const result = validateAttachmentSelection(
      [makeFile('a.txt', 10), makeFile('b.png', ATTACHMENT_MAX_BYTES, 'image/png')],
      0,
    );
    expect(result.accepted).toHaveLength(2);
    expect(result.errors).toEqual([]);
  });

  it('rejects a batch that would exceed five attachments', () => {
    const files = Array.from({ length: ATTACHMENT_MAX_COUNT }, (_, index) =>
      makeFile(`${String(index)}.txt`, 1),
    );
    const result = validateAttachmentSelection(files, 2);
    expect(result.accepted).toEqual([]);
    expect(result.errors.join(' ')).toContain('还能添加 3 个');
  });

  it('skips oversized files and keeps the rest', () => {
    const result = validateAttachmentSelection(
      [makeFile('huge.bin', ATTACHMENT_MAX_BYTES + 1), makeFile('ok.txt', 1)],
      0,
    );
    expect(result.accepted.map((file) => file.name)).toEqual(['ok.txt']);
    expect(result.errors.join(' ')).toContain('超过 16 MiB');
  });

  it('classifies preview kinds and formats sizes', () => {
    expect(attachmentPreviewKind({ mimeType: 'image/png', name: 'a.png' })).toBe('image');
    expect(attachmentPreviewKind({ mimeType: 'text/plain', name: 'a.txt' })).toBe('text');
    expect(attachmentPreviewKind({ mimeType: 'application/json', name: 'a' })).toBe('text');
    expect(attachmentPreviewKind({ mimeType: 'application/octet-stream', name: 'a.bin' })).toBe(
      'none',
    );
    expect(formatAttachmentBytes(512)).toBe('512 B');
    expect(formatAttachmentBytes(2048)).toBe('2.0 KiB');
    expect(formatAttachmentBytes(2 * 1024 * 1024)).toBe('2.0 MiB');
  });
});
