/**
 * M5-08 · PWA icons.
 *
 * Generates deterministic local PNG/SVG/ICO assets for the Web App Manifest.
 * No external image API or network request is used.
 *
 * Run: bun scripts/m5/m5-08/generate-icons.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const OUT_DIR = join(import.meta.dir, '../../../apps/web/public');
const ICON_DIR = join(OUT_DIR, 'icons');

const BACKGROUND: Rgba = [11, 18, 32, 255];
const STROKE: Rgba = [103, 232, 249, 255];
const DOT: Rgba = [34, 211, 238, 255];

type Rgba = readonly [number, number, number, number];

interface Canvas {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

function createCanvas(width: number, height: number): Canvas {
  return { width, height, data: new Uint8Array(width * height * 4) };
}

function blend(canvas: Canvas, x: number, y: number, color: Rgba): void {
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return;
  const offset = (y * canvas.width + x) * 4;
  const alpha = color[3] / 255;
  const inverse = 1 - alpha;
  const data = canvas.data;
  data[offset] = Math.round(color[0] * alpha + (data[offset] ?? 0) * inverse);
  data[offset + 1] = Math.round(color[1] * alpha + (data[offset + 1] ?? 0) * inverse);
  data[offset + 2] = Math.round(color[2] * alpha + (data[offset + 2] ?? 0) * inverse);
  data[offset + 3] = Math.max(data[offset + 3] ?? 0, color[3]);
}

function fillRoundedRect(
  canvas: Canvas,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  color: Rgba,
): void {
  const left = x + radius;
  const right = x + width - radius;
  const top = y + radius;
  const bottom = y + height - radius;
  for (let py = Math.floor(y); py < Math.ceil(y + height); py += 1) {
    for (let px = Math.floor(x); px < Math.ceil(x + width); px += 1) {
      const qx = px < left ? left - px : px > right ? px - right : 0;
      const qy = py < top ? top - py : py > bottom ? py - bottom : 0;
      if (qx * qx + qy * qy <= radius * radius) blend(canvas, px, py, color);
    }
  }
}

function fillCircle(canvas: Canvas, cx: number, cy: number, radius: number, color: Rgba): void {
  for (let py = Math.floor(cy - radius); py <= Math.ceil(cy + radius); py += 1) {
    for (let px = Math.floor(cx - radius); px <= Math.ceil(cx + radius); px += 1) {
      const dx = px + 0.5 - cx;
      const dy = py + 0.5 - cy;
      if (dx * dx + dy * dy <= radius * radius) blend(canvas, px, py, color);
    }
  }
}

function strokeSegment(
  canvas: Canvas,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  width: number,
  color: Rgba,
): void {
  const radius = width / 2;
  const minX = Math.floor(Math.min(x1, x2) - radius);
  const maxX = Math.ceil(Math.max(x1, x2) + radius);
  const minY = Math.floor(Math.min(y1, y2) - radius);
  const maxY = Math.ceil(Math.max(y1, y2) + radius);
  const vx = x2 - x1;
  const vy = y2 - y1;
  const lengthSquared = vx * vx + vy * vy;

  for (let py = minY; py <= maxY; py += 1) {
    for (let px = minX; px <= maxX; px += 1) {
      const wx = px + 0.5 - x1;
      const wy = py + 0.5 - y1;
      const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, (wx * vx + wy * vy) / lengthSquared));
      const dx = wx - vx * t;
      const dy = wy - vy * t;
      if (dx * dx + dy * dy <= radius * radius) blend(canvas, px, py, color);
    }
  }
}

function drawMark(canvas: Canvas, options: { fullBleed: boolean }): Canvas {
  const size = canvas.width;
  const scale = size / 512;
  const corner = options.fullBleed ? 0 : Math.round(112 * scale);

  if (options.fullBleed) {
    fillRoundedRect(canvas, 0, 0, size, size, 0, BACKGROUND);
  } else {
    fillRoundedRect(canvas, 0, 0, size, size, corner, BACKGROUND);
  }

  // Inner ring for depth; kept inside the maskable safe zone.
  const ringWidth = Math.max(1, Math.round(3 * scale));
  const ringRadius = Math.round(210 * scale);
  const ringColor: Rgba = [103, 232, 249, 38];
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      const dx = px + 0.5 - size / 2;
      const dy = py + 0.5 - size / 2;
      const distance = Math.sqrt(dx * dx + dy * dy);
      if (distance <= ringRadius && distance >= ringRadius - ringWidth) {
        blend(canvas, px, py, ringColor);
      }
    }
  }

  const points: readonly (readonly [number, number])[] = [
    [128, 168],
    [196, 344],
    [256, 232],
    [316, 344],
    [384, 168],
  ];
  const stroke = Math.round(52 * scale);
  for (let index = 0; index < points.length - 1; index += 1) {
    const from = points[index];
    const to = points[index + 1];
    if (from === undefined || to === undefined) continue;
    strokeSegment(
      canvas,
      from[0] * scale,
      from[1] * scale,
      to[0] * scale,
      to[1] * scale,
      stroke,
      STROKE,
    );
  }
  fillCircle(canvas, 256 * scale, 112 * scale, 18 * scale, DOT);
  return canvas;
}

function crc32(buffer: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, 'ascii');
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  typeBytes.copy(chunk, 4);
  Buffer.from(data).copy(chunk, 8);
  const crcInput = Buffer.concat([typeBytes, Buffer.from(data)]);
  chunk.writeUInt32BE(crc32(crcInput), 8 + data.length);
  return chunk;
}

function encodePng(canvas: Canvas): Buffer {
  const raw = Buffer.alloc((canvas.width * 4 + 1) * canvas.height);
  for (let y = 0; y < canvas.height; y += 1) {
    const rowStart = y * (canvas.width * 4 + 1);
    raw[rowStart] = 0;
    Buffer.from(canvas.data.buffer, y * canvas.width * 4, canvas.width * 4).copy(raw, rowStart + 1);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(canvas.width, 0);
  header.writeUInt32BE(canvas.height, 4);
  header[8] = 8;
  header[9] = 6;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
}

function render(size: number, fullBleed: boolean): Buffer {
  return encodePng(drawMark(createCanvas(size, size), { fullBleed }));
}

function icoFromPng(png: Buffer): Buffer {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header[6] = 64;
  header[7] = 64;
  header[8] = 0;
  header[9] = 0;
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(22, 18);
  return Buffer.concat([header, png]);
}

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="WeBots">
  <rect width="512" height="512" rx="112" fill="#0b1220"/>
  <rect x="34" y="34" width="444" height="444" rx="86" fill="none" stroke="#67e8f9" stroke-opacity="0.16" stroke-width="3"/>
  <path d="M128 168L196 344L256 232L316 344L384 168" fill="none" stroke="#67e8f9" stroke-width="52" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="256" cy="112" r="18" fill="#22d3ee"/>
</svg>
`;

mkdirSync(ICON_DIR, { recursive: true });
writeFileSync(join(ICON_DIR, 'icon-192.png'), render(192, false));
writeFileSync(join(ICON_DIR, 'icon-512.png'), render(512, false));
writeFileSync(join(ICON_DIR, 'maskable-512.png'), render(512, true));
writeFileSync(join(ICON_DIR, 'apple-touch-icon-180.png'), render(180, true));
writeFileSync(join(OUT_DIR, 'favicon.ico'), icoFromPng(render(64, false)));
writeFileSync(join(OUT_DIR, 'favicon.svg'), SVG.replace('aria-label="WeBots"', 'aria-label="WeBots"'));
writeFileSync(join(ICON_DIR, 'icon.svg'), SVG);

process.stdout.write(
  `generated PWA icons in ${ICON_DIR} (192/512/maskable/apple-touch/favicon)\n`,
);
