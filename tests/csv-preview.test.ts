import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';

import { LIMITS } from '../src/contracts/limits';
import { parseCsvPreview } from '../src/web/lib/csv-preview';

const ROW_LIMIT = LIMITS.csvPreviewMaxRows;
const COL_LIMIT = LIMITS.csvPreviewMaxCols;
const CELL_LIMIT = LIMITS.csvPreviewMaxCellChars;

describe('parseCsvPreview', () => {
  test('strips UTF-8 BOM and parses simple rows', () => {
    const result = parseCsvPreview('\uFEFFa,b\n1,2');
    expect(result.rows).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(result.totalRows).toBe(2);
    expect(result.totalCols).toBe(2);
    expect(result.truncated).toBe(false);
    expect(result.rowLimited).toBe(false);
    expect(result.colLimited).toBe(false);
    expect(result.cellLimited).toBe(false);
  });

  test('handles quoted fields, commas, escaped quotes and embedded newlines', () => {
    const source = [
      'name,note',
      '"Ada, Lovelace","says ""hi"""',
      '"multi\nline","crlf\r\ninside"',
    ].join('\r\n');
    const result = parseCsvPreview(source);
    expect(result.rows).toEqual([
      ['name', 'note'],
      ['Ada, Lovelace', 'says "hi"'],
      ['multi\nline', 'crlf\r\ninside'],
    ]);
    expect(result.totalRows).toBe(3);
    expect(result.totalCols).toBe(2);
  });

  test('supports CR and LF record terminators and trailing empty fields', () => {
    expect(parseCsvPreview('a,b\r1,2\r').rows).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(parseCsvPreview('a,b,\n1,2,').rows).toEqual([
      ['a', 'b', ''],
      ['1', '2', ''],
    ]);
    expect(parseCsvPreview('a,b\n1,2').totalRows).toBe(2);
  });

  test('pads ragged rows to the widest row', () => {
    const result = parseCsvPreview('a,b\n1\n2,3,4');
    expect(result.rows).toEqual([
      ['a', 'b', ''],
      ['1', '', ''],
      ['2', '3', '4'],
    ]);
    expect(result.totalCols).toBe(3);
  });

  test('drops blank lines but keeps rows with empty cells', () => {
    const result = parseCsvPreview('\n\na,b\n\n,\n1,2\n\n');
    expect(result.rows).toEqual([
      ['a', 'b'],
      ['', ''],
      ['1', '2'],
    ]);
    expect(result.totalRows).toBe(3);
  });

  test('caps rows, columns and cell length', () => {
    const wideRow = Array.from({ length: COL_LIMIT + 1 }, (_, index) => `c${index}`).join(',');
    const longCell = 'x'.repeat(CELL_LIMIT + 1);
    const lines = ['header'];
    for (let index = 0; index < ROW_LIMIT; index += 1) lines.push(`row${index}`);
    lines.push(longCell);
    const rowsResult = parseCsvPreview(lines.join('\n'));
    expect(rowsResult.totalRows).toBe(ROW_LIMIT + 2);
    expect(rowsResult.rows.length).toBe(ROW_LIMIT);
    expect(rowsResult.rowLimited).toBe(true);

    const colsResult = parseCsvPreview(`${wideRow}\n${wideRow}`);
    expect(colsResult.totalCols).toBe(COL_LIMIT + 1);
    expect(colsResult.rows[0]?.length).toBe(COL_LIMIT);
    expect(colsResult.colLimited).toBe(true);
    expect(colsResult.rows[0]?.[COL_LIMIT - 1]).toBe(`c${COL_LIMIT - 1}`);

    const cellResult = parseCsvPreview(`h\n${longCell}`);
    expect(cellResult.cellLimited).toBe(true);
    expect(cellResult.rows[1]?.[0]).toBe(`${'x'.repeat(CELL_LIMIT)}…`);
    expect(parseCsvPreview(`h\n${'x'.repeat(CELL_LIMIT)}`).cellLimited).toBe(false);
  });

  test('drops an incomplete quoted last row without throwing', () => {
    const result = parseCsvPreview('a,b\n1,"unterminated');
    expect(result.rows).toEqual([['a', 'b']]);
    expect(result.totalRows).toBe(1);
    expect(result.totalCols).toBe(2);
    expect(result.truncated).toBe(true);
  });

  test('drops an unterminated last row when the source was range-truncated', () => {
    const midRow = parseCsvPreview('a,b\n1,2', { sourceTruncated: true });
    expect(midRow.rows).toEqual([['a', 'b']]);
    expect(midRow.totalRows).toBe(1);
    expect(midRow.truncated).toBe(true);

    const completeRows = parseCsvPreview('a,b\n1,2\n', { sourceTruncated: true });
    expect(completeRows.rows).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(completeRows.totalRows).toBe(2);
    expect(completeRows.truncated).toBe(true);

    const onlyPartial = parseCsvPreview('a,b', { sourceTruncated: true });
    expect(onlyPartial.rows).toEqual([]);
    expect(onlyPartial.totalRows).toBe(0);
    expect(onlyPartial.totalCols).toBe(0);
  });

  test('handles empty input and header-only input', () => {
    expect(parseCsvPreview('')).toEqual({
      rows: [],
      totalRows: 0,
      totalCols: 0,
      truncated: false,
      rowLimited: false,
      colLimited: false,
      cellLimited: false,
      rowLimit: ROW_LIMIT,
      colLimit: COL_LIMIT,
      maxCellChars: CELL_LIMIT,
    });
    expect(parseCsvPreview('\uFEFF').rows).toEqual([]);
    const headerOnly = parseCsvPreview('a,b\n');
    expect(headerOnly.rows).toEqual([['a', 'b']]);
    expect(headerOnly.totalRows).toBe(1);
  });
});

const SAMPLE_PATH = '/tmp/v1-report.csv';

describe('CSV preview sample', () => {
  test.skipIf(!existsSync(SAMPLE_PATH))('parses the 826 KB v1 report sample within limits', () => {
    const bytes = readFileSync(SAMPLE_PATH);
    const limit = LIMITS.filePreviewTextBytes;
    const text = new TextDecoder().decode(bytes.subarray(0, limit));
    const result = parseCsvPreview(text, { sourceTruncated: bytes.byteLength > limit });
    expect(result.totalCols).toBe(20);
    expect(result.rows[0]?.[0]).toBe('arm');
    expect(result.rows.length).toBe(ROW_LIMIT);
    expect(result.rowLimited).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.rows.every((row) => row.length === 20)).toBe(true);
  });
});
