#!/usr/bin/env bun
/**
 * M5-14 legacy scan.
 *
 * Fails when the active V2 code still imports the removed root `src/` or
 * `client/` trees, registers removed product/tool names, or references the old
 * SQLite/D1 runtime. Markdown is excluded: deployment docs intentionally
 * mention the untouched old service as a boundary.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '../..');
const ROOTS = ['apps', 'packages', 'adapters', 'deploy'];
const EXTENSIONS = new Set(['.ts', '.tsx', '.mjs', '.js', '.cjs', '.json', '.yaml', '.yml', '.sql']);
const SKIP = new Set(['node_modules', 'dist', '.git', 'coverage']);

const CHECKS = [
  {
    id: 'legacy-import',
    pattern: /\b(?:from|require|import)\s*\(?\s*['"](?:\.\.\/)*(?:src|client)\//,
  },
  {
    id: 'removed-tool',
    pattern:
      /network_(?:memory|focus)_|network_agent_memory|network_client_guide|network_message_send|network_agent_create|room_board|focus-secretary|secretary|旧秘书|群卡/i,
  },
  {
    id: 'old-runtime',
    pattern:
      /\bD1Database\b|\bsqlite\b|\bdrizzle\b|\b(?:Focus|Memory)(?:Service|Store)\b|agentnet:\/\//i,
  },
] as const;

interface Hit {
  readonly check: string;
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

function collect(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP.has(entry.name)) collect(join(dir, entry.name), out);
      continue;
    }
    if (entry.isFile() && EXTENSIONS.has(extname(entry.name))) out.push(join(dir, entry.name));
  }
}

const files: string[] = [];
for (const root of ROOTS) collect(join(ROOT, root), files);
files.sort();

const hits: Hit[] = [];
for (const file of files) {
  const lines = readFileSync(file, 'utf8').split('\n');
  for (const [index, text] of lines.entries()) {
    for (const check of CHECKS) {
      if (check.pattern.test(text)) {
        hits.push({ check: check.id, file: relative(ROOT, file), line: index + 1, text: text.trim() });
      }
    }
  }
}

if (hits.length === 0) {
  console.log(`legacy scan: PASS (${files.length} code files, 0 hits)`);
  process.exit(0);
}

console.error(`legacy scan: FAIL (${hits.length} hits in ${files.length} code files)`);
for (const hit of hits) console.error(`${hit.file}:${hit.line} [${hit.check}] ${hit.text}`);
process.exit(1);
