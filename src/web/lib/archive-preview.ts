/**
 * 压缩包只读解析：ZIP 用 fflate，TAR / TAR.GZ 自行解析 512 字节头。
 *
 * 这里只处理字节与条目元数据，不接触 DOM、不执行条目内容。列表阶段不解压
 * ZIP 条目；选中条目时才按名字解压，并受单条 20 MB 上限约束。TAR.GZ 的
 * gunzip 有总输出上限，避免压缩炸弹把内存打满。
 */

import { Gunzip, unzipSync } from 'fflate';

import { LIMITS } from '../../contracts/limits';
import { archiveFormatFromItem, type ArchiveFormat, type RoomFileItem } from './files-ui';

export const ARCHIVE_TOO_LARGE_MESSAGE = '压缩包过大，请下载后查看。';
export const ARCHIVE_GUNZIP_TOO_LARGE_MESSAGE = '压缩包解压后过大，请下载后查看。';

export type ArchiveErrorCode =
  | 'size'
  | 'format'
  | 'entry-size'
  | 'encrypted'
  | 'gunzip'
  | 'extract';

export class ArchivePreviewError extends Error {
  readonly code: ArchiveErrorCode;

  constructor(message: string, code: ArchiveErrorCode) {
    super(message);
    this.name = 'ArchivePreviewError';
    this.code = code;
  }
}

export interface ArchiveEntry {
  name: string;
  /** 解压后的原始字节数。 */
  size: number;
  /** ZIP 压缩后大小；TAR 与原始大小相同。 */
  compressedSize: number;
  /** ZIP 压缩方法；TAR 为 0。 */
  compression: number;
  encrypted: boolean;
  /** TAR 条目数据在 source.bytes 中的偏移；ZIP 为 -1。 */
  offset: number;
}

export interface ArchiveListing {
  format: 'zip' | 'tar';
  entries: ArchiveEntry[];
  /** 条目超过上限，列表已截断。 */
  truncated: boolean;
}

export interface ArchiveSource {
  format: 'zip' | 'tar';
  bytes: Uint8Array;
}

export interface LoadedArchive {
  source: ArchiveSource;
  listing: ArchiveListing;
}

export type ArchiveEntryPreviewKind =
  | 'image'
  | 'pdf'
  | 'markdown'
  | 'html'
  | 'text'
  | 'audio'
  | 'video'
  | 'download';

const ENTRY_LIMIT = LIMITS.fileArchiveEntryMaxBytes;
const ENTRY_LIMIT_MB = Math.floor(ENTRY_LIMIT / (1024 * 1024));

const IMAGE_MIMES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
};

const AUDIO_MIMES: Readonly<Record<string, string>> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  opus: 'audio/opus',
};

const VIDEO_MIMES: Readonly<Record<string, string>> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
};

const TEXT_EXTENSIONS = new Set([
  'txt', 'log', 'text', 'json', 'xml', 'csv', 'tsv', 'yaml', 'yml', 'toml', 'ini',
  'conf', 'cfg', 'css', 'scss', 'less', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx',
  'py', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'c', 'h', 'cc', 'cpp', 'cxx',
  'hpp', 'cs', 'php', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'sql', 'graphql', 'gql',
  'vue', 'svelte', 'astro', 'rst', 'tex', 'srt', 'vtt', 'lrc', 'properties',
]);

/** 压缩包大小预检；未知或非正数交给实际读取结果判断。 */
export function archiveSizeError(size: unknown): string | null {
  const bytes = Number(size);
  if (!Number.isFinite(bytes) || bytes <= 0) return null;
  return bytes > LIMITS.fileArchiveMaxBytes ? ARCHIVE_TOO_LARGE_MESSAGE : null;
}

function hasZipMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 3 &&
    bytes[0] === 0x50 && bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07);
}

function hasGzipMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

function hasUstarMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 262) return false;
  return bytes[257] === 0x75 && bytes[258] === 0x73 && bytes[259] === 0x74 &&
    bytes[260] === 0x61 && bytes[261] === 0x72;
}

/** MIME/扩展名优先；文件头只在两者都无法判断时兜底。 */
export function archiveFormatOf(item: RoomFileItem, bytes: Uint8Array): ArchiveFormat | null {
  const fromItem = archiveFormatFromItem(item);
  if (fromItem) return fromItem;
  if (hasZipMagic(bytes)) return 'zip';
  if (hasGzipMagic(bytes)) return 'tar.gz';
  if (hasUstarMagic(bytes)) return 'tar';
  return null;
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

function cstring(bytes: Uint8Array, offset: number, length: number): string {
  const end = Math.min(bytes.length, offset + length);
  let stop = offset;
  while (stop < end && bytes[stop] !== 0) stop += 1;
  return decodeUtf8(bytes.subarray(offset, stop));
}

function parseTarNumber(bytes: Uint8Array, offset: number, length: number): number {
  const first = bytes[offset] ?? 0;
  if ((first & 0x80) !== 0) {
    let value = first & 0x7f;
    for (let index = 1; index < length; index += 1) {
      value = value * 256 + (bytes[offset + index] ?? 0);
    }
    return value;
  }
  const text = decodeUtf8(bytes.subarray(offset, Math.min(bytes.length, offset + length)))
    .replace(/\0.*$/u, '')
    .trim();
  if (text === '') return 0;
  const value = Number.parseInt(text, 8);
  return Number.isFinite(value) ? value : 0;
}

function tarChecksumValid(block: Uint8Array): boolean {
  const stored = parseTarNumber(block, 148, 8);
  let unsigned = 0;
  let signed = 0;
  for (let index = 0; index < 512; index += 1) {
    const byte = index >= 148 && index < 156 ? 32 : (block[index] ?? 0);
    unsigned += byte;
    signed += byte > 127 ? byte - 256 : byte;
  }
  return stored === unsigned || stored === signed;
}

function isZeroBlock(block: Uint8Array): boolean {
  for (let index = 0; index < 512; index += 1) {
    if (block[index] !== 0) return false;
  }
  return true;
}

interface PaxFields {
  path?: string;
  size?: number;
}

function parsePaxFields(data: Uint8Array): PaxFields {
  const fields: PaxFields = {};
  let position = 0;
  while (position < data.length) {
    let space = position;
    while (space < data.length && data[space] !== 0x20) space += 1;
    if (space >= data.length) break;
    const length = Number.parseInt(decodeUtf8(data.subarray(position, space)), 10);
    if (!Number.isFinite(length) || length <= 0 || position + length > data.length) break;
    const record = data.subarray(space + 1, position + length - 1);
    const equals = record.indexOf(0x3d);
    if (equals > 0) {
      const key = decodeUtf8(record.subarray(0, equals));
      const value = decodeUtf8(record.subarray(equals + 1));
      if (key === 'path') fields.path = value;
      else if (key === 'size') {
        const parsed = Number.parseInt(value, 10);
        if (Number.isFinite(parsed) && parsed >= 0) fields.size = parsed;
      }
    }
    position += length;
  }
  return fields;
}

function zipEncryptionFlags(bytes: Uint8Array): boolean[] {
  if (bytes.length < 22) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  const earliest = Math.max(0, bytes.length - 22 - 0xffff);
  for (let offset = bytes.length - 22; offset >= earliest; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) return [];
  const total = view.getUint16(eocd + 10, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (total === 0xffff || centralOffset === 0xffffffff) return [];
  const flags: boolean[] = [];
  let position = centralOffset;
  for (let index = 0; index < total; index += 1) {
    if (position + 46 > bytes.length) break;
    if (view.getUint32(position, true) !== 0x02014b50) break;
    const bits = view.getUint16(position + 8, true);
    flags.push((bits & 1) === 1);
    const nameLength = view.getUint16(position + 28, true);
    const extraLength = view.getUint16(position + 30, true);
    const commentLength = view.getUint16(position + 32, true);
    position += 46 + nameLength + extraLength + commentLength;
  }
  return flags;
}

/** 只用 filter 收集中央目录信息，不解压任何条目。 */
export function listZipEntries(
  bytes: Uint8Array,
  maxEntries: number = LIMITS.fileArchiveEntriesMax,
): ArchiveListing {
  const entries: ArchiveEntry[] = [];
  let truncated = false;
  let seen = 0;
  const encryption = zipEncryptionFlags(bytes);
  unzipSync(bytes, {
    filter: (file) => {
      const encrypted = encryption[seen] === true;
      seen += 1;
      if (!file.name.endsWith('/')) {
        if (entries.length >= maxEntries) {
          truncated = true;
        } else {
          entries.push({
            name: file.name,
            size: file.originalSize,
            compressedSize: file.size,
            compression: file.compression,
            encrypted,
            offset: -1,
          });
        }
      }
      return false;
    },
  });
  return { format: 'zip', entries, truncated };
}

function tarEntryName(
  block: Uint8Array,
  longName: string | null,
  pax: PaxFields | null,
): string {
  if (longName) return longName;
  if (pax?.path) return pax.path;
  const name = cstring(block, 0, 100);
  const prefix = cstring(block, 345, 155);
  return prefix ? `${prefix}/${name}` : name;
}

export function listTarEntries(
  bytes: Uint8Array,
  maxEntries: number = LIMITS.fileArchiveEntriesMax,
): ArchiveListing {
  const entries: ArchiveEntry[] = [];
  let truncated = false;
  let position = 0;
  let longName: string | null = null;
  let pax: PaxFields | null = null;

  while (position + 512 <= bytes.length) {
    const block = bytes.subarray(position, position + 512);
    if (isZeroBlock(block)) break;
    if (!tarChecksumValid(block)) {
      throw new ArchivePreviewError('不是有效的 TAR 压缩包，请下载后查看。', 'format');
    }
    const headerSize = parseTarNumber(block, 124, 12);
    const type = block[156] === 0 ? '0' : String.fromCharCode(block[156] ?? 0x30);
    const dataStart = position + 512;
    const effectiveSize = (type === '0' || type === '7' || type === ' ') && pax?.size !== undefined
      ? pax.size
      : headerSize;
    const dataEnd = dataStart + effectiveSize;
    if (dataEnd > bytes.length) {
      throw new ArchivePreviewError('TAR 条目数据不完整，请下载后查看。', 'format');
    }
    const next = dataStart + Math.ceil(effectiveSize / 512) * 512;

    if (type === 'L') {
      longName = cstring(bytes, dataStart, headerSize).replace(/\0+$/u, '');
      position = next;
      continue;
    }
    if (type === 'x') {
      pax = parsePaxFields(bytes.subarray(dataStart, dataEnd));
      position = next;
      continue;
    }
    if (type === 'g' || type === 'K') {
      position = next;
      continue;
    }

    if (type === '0' || type === '7' || type === ' ') {
      if (entries.length >= maxEntries) {
        truncated = true;
        break;
      }
      entries.push({
        name: tarEntryName(block, longName, pax),
        size: effectiveSize,
        compressedSize: effectiveSize,
        compression: 0,
        encrypted: false,
        offset: dataStart,
      });
    }

    longName = null;
    pax = null;
    position = next;
  }

  return { format: 'tar', entries, truncated };
}

function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function gunzipWithFflate(bytes: Uint8Array, maxBytes: number): Uint8Array {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let overflow = false;
  const stream = new Gunzip((chunk) => {
    if (overflow) return;
    total += chunk.byteLength;
    if (total > maxBytes) {
      overflow = true;
      return;
    }
    chunks.push(chunk);
  });
  try {
    stream.push(bytes, true);
  } catch {
    throw new ArchivePreviewError('压缩包解压失败，请下载后查看。', 'gunzip');
  }
  if (overflow) throw new ArchivePreviewError(ARCHIVE_GUNZIP_TOO_LARGE_MESSAGE, 'gunzip');
  return concatChunks(chunks, total);
}

/** gzip 解压带总输出上限；优先原生流式实现，超限时立即取消。 */
export async function gunzipWithLimit(bytes: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') return gunzipWithFflate(bytes, maxBytes);
  const reader = new Blob([bytes as BlobPart]).stream()
    .pipeThrough(new DecompressionStream('gzip'))
    .getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value as Uint8Array;
      total += chunk.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ArchivePreviewError(ARCHIVE_GUNZIP_TOO_LARGE_MESSAGE, 'gunzip');
      }
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof ArchivePreviewError) throw error;
    throw new ArchivePreviewError('压缩包解压失败，请下载后查看。', 'gunzip');
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // cancel 后 release 可能抛错，不影响已经确定的结果。
    }
  }
  return concatChunks(chunks, total);
}

export async function loadArchive(bytes: Uint8Array, item: RoomFileItem): Promise<LoadedArchive> {
  const format = archiveFormatOf(item, bytes);
  if (!format) {
    throw new ArchivePreviewError('无法识别该压缩包格式，请下载后查看。', 'format');
  }
  if (format === 'zip') {
    return { source: { format: 'zip', bytes }, listing: listZipEntries(bytes) };
  }
  if (format === 'tar') {
    return { source: { format: 'tar', bytes }, listing: listTarEntries(bytes) };
  }
  const tarBytes = await gunzipWithLimit(bytes, LIMITS.fileArchiveGunzipMaxBytes);
  return {
    source: { format: 'tar', bytes: tarBytes },
    listing: listTarEntries(tarBytes),
  };
}

function assertEntryReadable(entry: ArchiveEntry): void {
  if (entry.encrypted) {
    throw new ArchivePreviewError(
      '该条目已加密，暂不支持在线预览，请下载整个压缩包。',
      'encrypted',
    );
  }
  if (entry.size > ENTRY_LIMIT) {
    throw new ArchivePreviewError(
      `条目超过 ${ENTRY_LIMIT_MB} MB，请下载整个压缩包。`,
      'entry-size',
    );
  }
}

export function extractArchiveEntry(source: ArchiveSource, entry: ArchiveEntry): Uint8Array {
  assertEntryReadable(entry);
  let data: Uint8Array | undefined;
  if (source.format === 'zip') {
    try {
      const files = unzipSync(source.bytes, { filter: (file) => file.name === entry.name });
      data = Object.prototype.hasOwnProperty.call(files, entry.name) ? files[entry.name] : undefined;
    } catch {
      throw new ArchivePreviewError('该条目无法解压，请下载整个压缩包。', 'extract');
    }
  } else {
    const end = entry.offset + entry.size;
    if (entry.offset < 0 || end > source.bytes.length) {
      throw new ArchivePreviewError('该条目数据不完整，请下载整个压缩包。', 'extract');
    }
    data = source.bytes.subarray(entry.offset, end);
  }
  if (!data) {
    throw new ArchivePreviewError('该条目无法解压，请下载整个压缩包。', 'extract');
  }
  if (data.byteLength > ENTRY_LIMIT) {
    throw new ArchivePreviewError(
      `条目超过 ${ENTRY_LIMIT_MB} MB，请下载整个压缩包。`,
      'entry-size',
    );
  }
  return data;
}

function entryExtension(name: string): string {
  const base = name.split(/[\\/]/u).pop() ?? name;
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : '';
}

export function archiveEntryKind(entry: ArchiveEntry): ArchiveEntryPreviewKind {
  const extension = entryExtension(entry.name);
  if (IMAGE_MIMES[extension]) return 'image';
  if (extension === 'pdf') return 'pdf';
  if (extension === 'md' || extension === 'markdown') return 'markdown';
  if (extension === 'html' || extension === 'htm') return 'html';
  if (AUDIO_MIMES[extension]) return 'audio';
  if (VIDEO_MIMES[extension]) return 'video';
  if (TEXT_EXTENSIONS.has(extension)) return 'text';
  return 'download';
}

export function archiveEntryMime(entry: ArchiveEntry): string {
  const extension = entryExtension(entry.name);
  return IMAGE_MIMES[extension] ?? AUDIO_MIMES[extension] ?? VIDEO_MIMES[extension] ??
    (extension === 'pdf' ? 'application/pdf'
      : extension === 'md' || extension === 'markdown' ? 'text/markdown'
        : extension === 'html' || extension === 'htm' ? 'text/html'
          : TEXT_EXTENSIONS.has(extension) ? 'text/plain' : 'application/octet-stream');
}

export function archiveEntryDownloadName(entry: ArchiveEntry): string {
  const base = (entry.name.split(/[\\/]/u).pop() ?? '').trim();
  const safe = (base || 'download').replace(/[\\/:*?"<>|\u0000-\u001f]/gu, '_');
  return safe === '.' || safe === '..' ? 'download' : safe;
}

export function archiveEntryTypeLabel(entry: ArchiveEntry): string {
  const kind = archiveEntryKind(entry);
  if (kind === 'image') return '图片';
  if (kind === 'pdf') return 'PDF';
  if (kind === 'markdown') return 'Markdown';
  if (kind === 'html') return 'HTML 原文';
  if (kind === 'text') return '文本';
  if (kind === 'audio') return '音频';
  if (kind === 'video') return '视频';
  return '文件';
}
