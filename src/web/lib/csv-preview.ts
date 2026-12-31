/**
 * CSV 预览解析器（RFC 4180 容错子集，纯函数、无依赖）。
 *
 * 输入通常来自 `Range` 截断后的前 256 KB 文本：末尾可能停在引号内或半行。
 * 解析器必须收敛且不抛异常，只保留完整记录；不完整的末行在 `truncated` 为真时
 * 丢弃，避免把截断片段当成错误数据渲染。
 */

import { LIMITS } from '../../contracts/limits';

export interface CsvPreviewOptions {
  /** 调用方已知输入来自 Range 截断（文件大于预览上限）。 */
  sourceTruncated?: boolean;
}

export interface CsvPreviewResult {
  /** 展示用行（含首行表头），已应用行/列/单元格上限。 */
  rows: string[][];
  /** 解析到的完整非空记录数（含表头，应用上限前）。 */
  totalRows: number;
  /** 解析到的最大列数（应用上限前）。 */
  totalCols: number;
  /** 输入被截断或末尾引号未闭合；不完整末行已丢弃。 */
  truncated: boolean;
  /** 是否因行上限裁剪。 */
  rowLimited: boolean;
  /** 是否因列上限裁剪。 */
  colLimited: boolean;
  /** 是否有展示单元格因字符上限被截断。 */
  cellLimited: boolean;
  rowLimit: number;
  colLimit: number;
  maxCellChars: number;
}

interface ParsedRecords {
  records: string[][];
  totalRows: number;
  maxCols: number;
  maxColsBeforeLast: number;
  unclosedQuote: boolean;
  lastRecordTerminated: boolean;
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function parseRecords(source: string, maxStoredRows: number): ParsedRecords {
  const records: string[][] = [];
  let totalRows = 0;
  let maxCols = 0;
  let maxColsBeforeLast = 0;
  let unclosedQuote = false;
  let lastRecordTerminated = false;
  let fields: string[] = [];
  let field = '';
  let fieldQuoted = false;
  let recordStarted = false;
  let inQuotes = false;

  const emit = (terminated: boolean): void => {
    fields.push(field);
    const columns = fields.length;
    if (totalRows < maxStoredRows) records.push(fields);
    totalRows += 1;
    maxColsBeforeLast = maxCols;
    if (columns > maxCols) maxCols = columns;
    lastRecordTerminated = terminated;
    fields = [];
    field = '';
    fieldQuoted = false;
    recordStarted = false;
  };

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    if (inQuotes) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"' && field.length === 0 && !fieldQuoted) {
      inQuotes = true;
      fieldQuoted = true;
      recordStarted = true;
      continue;
    }
    if (char === ',') {
      fields.push(field);
      field = '';
      fieldQuoted = false;
      recordStarted = true;
      continue;
    }
    if (char === '\r' || char === '\n') {
      if (recordStarted) {
        emit(true);
      } else {
        fields = [];
        field = '';
        fieldQuoted = false;
      }
      if (char === '\r' && source[index + 1] === '\n') index += 1;
      continue;
    }
    field += char;
    recordStarted = true;
  }

  if (inQuotes) unclosedQuote = true;
  if (recordStarted) emit(false);

  return {
    records,
    totalRows,
    maxCols,
    maxColsBeforeLast,
    unclosedQuote,
    lastRecordTerminated,
  };
}

function truncateCell(value: string, limit: number): { text: string; truncated: boolean } {
  if (value.length <= limit) return { text: value, truncated: false };
  const chars = Array.from(value);
  if (chars.length <= limit) return { text: value, truncated: false };
  return { text: `${chars.slice(0, limit).join('')}…`, truncated: true };
}

export function parseCsvPreview(
  text: string,
  options: CsvPreviewOptions = {},
): CsvPreviewResult {
  const rowLimit = LIMITS.csvPreviewMaxRows;
  const colLimit = LIMITS.csvPreviewMaxCols;
  const maxCellChars = LIMITS.csvPreviewMaxCellChars;
  const sourceTruncated = Boolean(options.sourceTruncated);
  const source = stripBom(text ?? '');
  const parsed = parseRecords(source, rowLimit + 1);

  // 截断/未闭合引号下的最后一条记录可能只是半行；丢弃它，只保留完整记录。
  const incomplete = (sourceTruncated || parsed.unclosedQuote) &&
    parsed.totalRows > 0 && !parsed.lastRecordTerminated;
  let totalRows = parsed.totalRows;
  let records = parsed.records;
  let maxCols = parsed.maxCols;
  if (incomplete) {
    totalRows -= 1;
    if (records.length === parsed.totalRows) records = records.slice(0, -1);
    maxCols = parsed.maxColsBeforeLast;
  }

  const rowLimited = totalRows > rowLimit;
  const colLimited = maxCols > colLimit;
  const columns = Math.min(maxCols, colLimit);
  let cellLimited = false;
  const rows = records.slice(0, rowLimit).map((record) => {
    const cells: string[] = [];
    for (let index = 0; index < columns; index += 1) {
      const raw = record[index] ?? '';
      const truncated = truncateCell(raw, maxCellChars);
      if (truncated.truncated) cellLimited = true;
      cells.push(truncated.text);
    }
    return cells;
  });

  return {
    rows,
    totalRows,
    totalCols: maxCols,
    truncated: sourceTruncated || parsed.unclosedQuote,
    rowLimited,
    colLimited,
    cellLimited,
    rowLimit,
    colLimit,
    maxCellChars,
  };
}
