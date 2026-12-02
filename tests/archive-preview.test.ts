import { describe, expect, test } from 'bun:test';
import { gzipSync, strToU8, zipSync } from 'fflate';

import { LIMITS } from '../src/contracts/limits';
import {
  ARCHIVE_GUNZIP_TOO_LARGE_MESSAGE,
  ARCHIVE_TOO_LARGE_MESSAGE,
  archiveEntryDownloadName,
  archiveEntryKind,
  archiveEntryMime,
  archiveFormatOf,
  archiveSizeError,
  extractArchiveEntry,
  gunzipWithLimit,
  listTarEntries,
  listZipEntries,
  loadArchive,
  type ArchiveEntry,
  type ArchiveSource,
} from '../src/web/lib/archive-preview';
import { archiveFormatFromItem, filePreviewKind } from '../src/web/lib/files-ui';

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

function writeAscii(target: Uint8Array, offset: number, length: number, value: string): void {
  const bytes = strToU8(value);
  target.set(bytes.subarray(0, length), offset);
}

function tarHeader(name: string, size: number, type = '0', prefix = ''): Uint8Array {
  const header = new Uint8Array(512);
  writeAscii(header, 0, 100, name);
  writeAscii(header, 100, 8, '0000644\0');
  writeAscii(header, 108, 8, '0000000\0');
  writeAscii(header, 116, 8, '0000000\0');
  writeAscii(header, 124, 12, `${size.toString(8).padStart(11, '0')}\0`);
  writeAscii(header, 136, 12, '00000000000\0');
  for (let index = 148; index < 156; index += 1) header[index] = 0x20;
  header[156] = type.charCodeAt(0);
  writeAscii(header, 257, 6, 'ustar\0');
  writeAscii(header, 263, 2, '00');
  writeAscii(header, 345, 155, prefix);
  let checksum = 0;
  for (const byte of header) checksum += byte;
  writeAscii(header, 148, 8, `${checksum.toString(8).padStart(6, '0')}\0 `);
  return header;
}

function tarFile(name: string, data: Uint8Array, type = '0', prefix = ''): Uint8Array {
  const padding = new Uint8Array((512 - (data.byteLength % 512)) % 512);
  return concat([tarHeader(name, data.byteLength, type, prefix), data, padding]);
}

function entry(name: string): ArchiveEntry {
  return {
    name,
    size: 1,
    compressedSize: 1,
    compression: 0,
    encrypted: false,
    offset: 0,
  };
}

function zipSource(bytes: Uint8Array): ArchiveSource {
  return { format: 'zip', bytes };
}

describe('archive recognition', () => {
  test('recognizes listed MIME types and extension fallbacks', () => {
    expect(filePreviewKind({ file_id: 'zip', mime_type: 'application/zip' })).toBe('archive');
    expect(filePreviewKind({ file_id: 'zip2', mime_type: 'application/x-zip-compressed' })).toBe('archive');
    expect(filePreviewKind({ file_id: 'tar', mime_type: 'application/x-tar' })).toBe('archive');
    expect(filePreviewKind({ file_id: 'gz', mime_type: 'application/gzip' })).toBe('archive');
    expect(filePreviewKind({ file_id: 'gz2', mime_type: 'application/x-gzip' })).toBe('archive');
    expect(
      filePreviewKind({ file_id: 'tgz', name: 'bundle.TGZ', mime_type: 'application/octet-stream' }),
    ).toBe('archive');
    expect(filePreviewKind({ file_id: 'tar.gz', name: 'bundle.tar.gz' })).toBe('archive');
    expect(filePreviewKind({ file_id: 'zip-ext', name: 'bundle.zip', mime_type: 'text/plain' })).toBe('text');
    expect(archiveFormatFromItem({ file_id: 'a', name: 'a.tar.gz', mime_type: '' })).toBe('tar.gz');
    expect(archiveFormatFromItem({ file_id: 'b', name: 'b.zip', mime_type: 'application/x-tar' })).toBe('tar');
  });

  test('detects format from magic when MIME and extension are absent', () => {
    const zip = zipSync({ 'a.txt': strToU8('a') });
    const gz = gzipSync(tarFile('a.txt', strToU8('a')));
    const tar = tarFile('a.txt', strToU8('a'));
    const item = { file_id: 'x', name: 'blob', mime_type: 'application/octet-stream' };
    expect(archiveFormatOf(item, zip)).toBe('zip');
    expect(archiveFormatOf(item, gz)).toBe('tar.gz');
    expect(archiveFormatOf(item, tar)).toBe('tar');
  });
});

describe('zip listing and extraction', () => {
  const zip = zipSync({
    'docs/readme.md': strToU8('# hello'),
    'image.png': new Uint8Array([1, 2, 3]),
    '报告.pdf': strToU8('%PDF-1.4'),
  });

  test('lists names, sizes and compression without extracting', () => {
    const listing = listZipEntries(zip);
    expect(listing.format).toBe('zip');
    expect(listing.truncated).toBe(false);
    expect(listing.entries.map((item) => item.name).sort()).toEqual([
      'docs/readme.md',
      'image.png',
      '报告.pdf',
    ].sort());
    const markdown = listing.entries.find((item) => item.name === 'docs/readme.md')!;
    expect(markdown.size).toBe(7);
    expect(markdown.compressedSize).toBeGreaterThan(0);
    expect(markdown.compression).toBe(8);
    expect(markdown.encrypted).toBe(false);
  });

  test('extracts a selected entry by name', () => {
    const listing = listZipEntries(zip);
    const markdown = listing.entries.find((item) => item.name === 'docs/readme.md')!;
    const data = extractArchiveEntry(zipSource(zip), markdown);
    expect(new TextDecoder().decode(data)).toBe('# hello');
  });

  test('truncates after the entry limit and rejects oversized entries', () => {
    const files: Record<string, Uint8Array> = {};
    for (let index = 0; index <= LIMITS.fileArchiveEntriesMax; index += 1) {
      files[`file-${index}.txt`] = strToU8('x');
    }
    const many = zipSync(files);
    const listing = listZipEntries(many);
    expect(listing.entries).toHaveLength(LIMITS.fileArchiveEntriesMax);
    expect(listing.truncated).toBe(true);

    const large = new Uint8Array(LIMITS.fileArchiveEntryMaxBytes + 1);
    const largeZip = zipSync({ 'large.bin': large });
    const largeEntry = listZipEntries(largeZip).entries[0]!;
    expect(largeEntry.size).toBe(LIMITS.fileArchiveEntryMaxBytes + 1);
    expect(() => extractArchiveEntry(zipSource(largeZip), largeEntry))
      .toThrow('条目超过 20 MB');
  });

  test('marks encrypted entries and refuses to extract them', () => {
    const encrypted = zipSync({ 'secret.txt': strToU8('secret') }).slice();
    const view = new DataView(encrypted.buffer, encrypted.byteOffset, encrypted.byteLength);
    for (let offset = 0; offset + 4 <= encrypted.length; offset += 1) {
      const signature = view.getUint32(offset, true);
      if (signature === 0x04034b50) {
        view.setUint16(offset + 6, view.getUint16(offset + 6, true) | 1, true);
      } else if (signature === 0x02014b50) {
        view.setUint16(offset + 8, view.getUint16(offset + 8, true) | 1, true);
      }
    }
    const listed = listZipEntries(encrypted).entries[0]!;
    expect(listed.encrypted).toBe(true);
    expect(() => extractArchiveEntry(zipSource(encrypted), listed))
      .toThrow('该条目已加密');
  });
});

describe('tar listing and extraction', () => {
  const tar = concat([
    tarFile('hello.txt', strToU8('hello tar')),
    tarFile('docs/nested.json', strToU8('{"a":1}')),
    new Uint8Array(1024),
  ]);

  test('parses ustar headers and offsets', () => {
    const listing = listTarEntries(tar);
    expect(listing.format).toBe('tar');
    expect(listing.entries.map((item) => item.name)).toEqual(['hello.txt', 'docs/nested.json']);
    const hello = listing.entries[0]!;
    expect(hello.size).toBe(9);
    expect(new TextDecoder().decode(extractArchiveEntry({ format: 'tar', bytes: tar }, hello)))
      .toBe('hello tar');
  });

  test('supports ustar prefix and GNU longname', () => {
    const prefixed = concat([
      tarFile('note.txt', strToU8('prefix'), '0', 'deep/dir'),
      new Uint8Array(1024),
    ]);
    expect(listTarEntries(prefixed).entries[0]!.name).toBe('deep/dir/note.txt');

    const longName = `${'nested/'.repeat(20)}long-name.txt`;
    const long = concat([
      tarFile('././@LongLink', strToU8(`${longName}\0`), 'L'),
      tarFile('short-name.txt', strToU8('long')),
      new Uint8Array(1024),
    ]);
    expect(listTarEntries(long).entries[0]!.name).toBe(longName);
  });

  test('honors the entry cap and rejects invalid headers', () => {
    expect(listTarEntries(tar, 1).truncated).toBe(true);
    expect(() => listTarEntries(new Uint8Array(512).fill(1))).toThrow('不是有效的 TAR 压缩包');
  });

  test('loads tar.gz and enforces the gunzip output cap', async () => {
    const compressed = gzipSync(tar);
    const loaded = await loadArchive(compressed, {
      file_id: 'gz',
      name: 'bundle.tar.gz',
      mime_type: 'application/gzip',
    });
    expect(loaded.source.format).toBe('tar');
    expect(loaded.listing.entries.map((item) => item.name)).toEqual([
      'hello.txt',
      'docs/nested.json',
    ]);
    await expect(gunzipWithLimit(compressed, tar.byteLength - 1))
      .rejects.toThrow(ARCHIVE_GUNZIP_TOO_LARGE_MESSAGE);
    const full = await gunzipWithLimit(compressed, tar.byteLength);
    expect(full.byteLength).toBe(tar.byteLength);
  });
});

describe('archive limits and entry preview matrix', () => {
  test('prechecks the archive byte limit', () => {
    expect(archiveSizeError(LIMITS.fileArchiveMaxBytes + 1)).toBe(ARCHIVE_TOO_LARGE_MESSAGE);
    expect(archiveSizeError(LIMITS.fileArchiveMaxBytes)).toBeNull();
    expect(archiveSizeError(undefined)).toBeNull();
  });

  test('classifies entries by extension and maps MIME types', () => {
    expect(archiveEntryKind(entry('photo.PNG'))).toBe('image');
    expect(archiveEntryKind(entry('report.pdf'))).toBe('pdf');
    expect(archiveEntryKind(entry('notes.md'))).toBe('markdown');
    expect(archiveEntryKind(entry('page.html'))).toBe('html');
    expect(archiveEntryKind(entry('song.mp3'))).toBe('audio');
    expect(archiveEntryKind(entry('clip.mp4'))).toBe('video');
    expect(archiveEntryKind(entry('data.json'))).toBe('text');
    expect(archiveEntryKind(entry('app.exe'))).toBe('download');
    expect(archiveEntryKind(entry('nested.zip'))).toBe('download');
    expect(archiveEntryKind(entry('vector.svg'))).toBe('download');
    expect(archiveEntryMime(entry('photo.jpg'))).toBe('image/jpeg');
    expect(archiveEntryMime(entry('report.pdf'))).toBe('application/pdf');
    expect(archiveEntryMime(entry('app.exe'))).toBe('application/octet-stream');
  });

  test('sanitizes entry download names', () => {
    expect(archiveEntryDownloadName(entry('../../etc/passwd'))).toBe('passwd');
    expect(archiveEntryDownloadName(entry('..'))).toBe('download');
    expect(archiveEntryDownloadName(entry('a\\b:c.txt'))).toBe('b_c.txt');
  });
});
