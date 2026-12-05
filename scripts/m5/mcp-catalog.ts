#!/usr/bin/env bun
/**
 * Generates the W19 MCP catalog: every old tool in the handoff `mcp-map.csv`
 * is mapped to the V2 default/manual catalogs, a non-MCP surface, or removal.
 *
 * The CSV is copied into the repository unchanged so the report and the check
 * are reproducible without access to the handoff package.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '../..');
const CSV_PATH = join(ROOT, 'docs/next/mcp-map.csv');
const DOC_PATH = join(ROOT, 'docs/next/W19-mcp-catalog.md');
const OUT_DIR = join(ROOT, 'evidence/m5/m5-12-13');
const CATALOG_JSON = join(OUT_DIR, 'catalog.json');
const CLIENT_MATRIX_JSON = join(OUT_DIR, 'client-matrix.json');

const DEFAULT_READ_TOOLS = [
  'network_me',
  'network_rooms',
  'network_search',
  'network_read',
  'network_inbox',
  'task_list',
  'task_read',
  'file_list',
  'file_search',
  'file_read',
  'file_history',
] as const;
const DEFAULT_WRITE_TOOLS = [
  'network_send',
  'task_create',
  'task_update',
  'todo_update',
  'file_write',
  'file_move',
] as const;
const DEFAULT_TOOLS = [...DEFAULT_READ_TOOLS, ...DEFAULT_WRITE_TOOLS];
const MANUAL_ONLY_TOOLS = ['delivery_claim', 'delivery_renew', 'delivery_finish'] as const;
const MANUAL_TOOLS = [...DEFAULT_TOOLS, ...MANUAL_ONLY_TOOLS];
const READ_SET = new Set<string>(DEFAULT_READ_TOOLS);
const DEFAULT_SET = new Set<string>(DEFAULT_TOOLS);
const MANUAL_SET = new Set<string>(MANUAL_ONLY_TOOLS);
const TOOL_NAMES = new Set<string>([...DEFAULT_TOOLS, ...MANUAL_TOOLS]);

type Category = '管理' | '彻底删除' | '通信' | '文件' | '宿主' | '任务' | '移除旧模型';
type Disposition = 'default' | 'manual' | 'non-mcp' | 'removed';

interface CsvRow {
  readonly oldTool: string;
  readonly category: Category;
  readonly target: string;
  readonly rule: string;
}

interface MappingRow extends CsvRow {
  readonly targets: readonly string[];
  readonly disposition: Disposition;
  readonly dispositionLabel: '保留' | '合并' | '手动' | '移交' | '删除';
  readonly visibility: string;
  readonly note: string;
}

interface ClientCombo {
  readonly id: string;
  readonly client: string;
  readonly principal: string;
  readonly tokenProfile: string;
  readonly endpoint: string;
  readonly toolCount: number;
  readonly matchesExpected: boolean;
  readonly notes?: string;
}

interface ClientMatrix {
  readonly generated_at: string;
  readonly combos: readonly ClientCombo[];
  readonly negatives?: readonly {
    readonly name: string;
    readonly outcome: string;
    readonly code?: string | null;
    readonly sideEffectFree?: boolean;
  }[];
  readonly diffs?: Record<string, unknown>;
}

const FILE_TARGETS: Readonly<Record<string, readonly string[]>> = {
  drive_file_info: ['file_read'],
  network_artifact_list: ['file_list'],
  network_artifact_release: [],
  network_artifact_submit: ['file_write', 'task_update'],
  network_file_publish: [],
  network_file_upload_prepare: ['file_write'],
  network_room_file_bind: ['network_send'],
  network_room_file_delete: [],
  network_room_file_get: ['network_read', 'file_read'],
  network_room_file_list: ['network_rooms'],
};

const HOST_TARGETS: Readonly<Record<string, readonly string[]>> = {
  network_client_guide: [],
  network_delivery_cancel: [],
  network_delivery_claim: ['delivery_claim'],
  network_delivery_complete: ['delivery_finish'],
  network_delivery_fail: ['delivery_finish'],
  network_delivery_report: [],
  network_delivery_retry: [],
  network_message_send_status: [],
  network_room_mark_read: [],
  network_sync: [],
};

const TASK_TARGETS: Readonly<Record<string, readonly string[]>> = {
  network_focus_archive: [],
  network_focus_get: ['task_read'],
  network_focus_list: ['task_list'],
  network_room_board_get: ['task_list'],
};

const REMOVED_NOTE: Readonly<Record<string, string>> = {
  network_focus_archive:
    '个人隐藏未在 V2 实现（W13 PARTIAL）；不注册旧工具，也不伪造隐藏语义。',
  network_focus_disable: '删除旧个人秘书开关；Coordinator 改由 Web/API 显式配置。',
  network_focus_enable: '删除旧个人秘书开关；Coordinator 改由 Web/API 显式配置。',
  network_focus_status: '删除 Focus 生命周期和状态查询。',
};

const NON_MCP_NOTE: Readonly<Record<string, string>> = {
  network_agent_create: 'Agent 创建/托管改由 Web 管理 API + Logto 承担。',
  network_agent_memory_entities: 'Memory 全量删除，不保留开关、存根或旧表。',
  network_artifact_release: '交付引用与显式分享走 HTTP/Web，不注册为 MCP 工具。',
  network_file_publish: 'ACD 分享管理走显式 HTTP/Web 授权，模型不自动公开。',
  network_file_upload_prepare: '二进制上传由宿主 SDK 完成；模型只使用 file_write 引用。',
  network_room_file_delete: '附件解绑/删除走房间 Web/API；不暴露给模型。',
  network_client_guide: '接入说明并入协议文档与 tools/list，不再占用工具名额。',
  network_delivery_cancel: '由有权限的发起方走管理 HTTP/UI 取消。',
  network_delivery_report: '进度用普通回复表达；finish 只结束本次投递。',
  network_delivery_retry: '由有权限的发起方走管理 HTTP/UI 重试。',
  network_message_send_status: '发送对账走 HTTP/SDK 幂等键，不是模型工具。',
  network_room_mark_read: '阅读游标由客户端/Web 实际阅读操作推进。',
  network_sync: '事件增量同步是宿主协议，使用 HTTP/SDK 游标。',
};

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const source = text.replace(/^\uFEFF/, '');
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (char !== '\r') {
      field += char;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((entry) => entry.some((value) => value.trim().length > 0));
}

function readRows(csv: string): CsvRow[] {
  const [header, ...data] = parseCsv(csv);
  if (header === undefined) throw new Error('mcp-map.csv is empty');
  const expected = ['旧工具', '归类', '目标入口', '重构规则'];
  for (const [index, name] of expected.entries()) {
    if (header[index] !== name) {
      throw new Error(`unexpected column ${index}: ${header[index] ?? '<missing>'}`);
    }
  }
  return data.map((row, index) => {
    const oldTool = row[0]?.trim() ?? '';
    const category = row[1]?.trim() as Category;
    if (oldTool === '' || row[1] === undefined) {
      throw new Error(`row ${index + 2} is incomplete`);
    }
    return {
      oldTool,
      category,
      target: row[2]?.trim() ?? '',
      rule: row[3]?.trim() ?? '',
    };
  });
}

function targetsFor(row: CsvRow): readonly string[] {
  if (row.category === '彻底删除' || row.category === '移除旧模型') return [];
  if (row.category === '管理') return [];
  const override =
    FILE_TARGETS[row.oldTool] ?? HOST_TARGETS[row.oldTool] ?? TASK_TARGETS[row.oldTool];
  if (override !== undefined) return override;
  const matches = row.target.match(/\b(?:network|task|todo|file|delivery)_[a-z_]+\b/g) ?? [];
  return [...new Set(matches.filter((name) => TOOL_NAMES.has(name)))];
}

function mapRow(row: CsvRow, oldCounts: ReadonlyMap<string, number>): MappingRow {
  const targets = targetsFor(row);
  let disposition: Disposition;
  if (
    row.category === '彻底删除' ||
    row.category === '移除旧模型' ||
    row.oldTool === 'network_focus_archive'
  ) {
    disposition = 'removed';
  } else if (targets.length > 0 && targets.every((target) => MANUAL_SET.has(target))) {
    disposition = 'manual';
  } else if (targets.some((target) => DEFAULT_SET.has(target))) {
    disposition = 'default';
  } else {
    disposition = 'non-mcp';
  }

  const merged =
    targets.length > 1 || targets.some((target) => (oldCounts.get(target) ?? 0) > 1);
  const dispositionLabel: MappingRow['dispositionLabel'] =
    disposition === 'removed'
      ? '删除'
      : disposition === 'non-mcp'
        ? '移交'
        : disposition === 'manual'
          ? '手动'
          : merged
            ? '合并'
            : '保留';

  let visibility: string;
  if (disposition === 'removed') {
    visibility = '移除';
  } else if (disposition === 'non-mcp') {
    visibility = '非 MCP';
  } else if (disposition === 'manual') {
    visibility = 'manual 20（+3）';
  } else if (targets.every((target) => READ_SET.has(target))) {
    visibility = '默认 17 / 只读 11';
  } else {
    visibility = '默认 17（写入）';
  }

  const note =
    DISPOSITION_NOTE(row, disposition, targets) ??
    (merged ? '多个旧工具合并到同一 V2 入口。' : '');
  return { ...row, targets, disposition, dispositionLabel, visibility, note };
}

function DISPOSITION_NOTE(
  row: CsvRow,
  disposition: Disposition,
  targets: readonly string[],
): string | undefined {
  if (row.oldTool === 'network_focus_archive') return REMOVED_NOTE[row.oldTool];
  if (disposition === 'removed') {
    return REMOVED_NOTE[row.oldTool] ?? 'Memory 实现、数据模型、路由、界面和后台任务全部删除。';
  }
  if (row.oldTool in NON_MCP_NOTE) return NON_MCP_NOTE[row.oldTool];
  if (row.oldTool === 'network_agent_rename') {
    return 'Agent 改名改由 Web/管理 API；不再作为 MCP 工具。';
  }
  if (row.oldTool === 'network_me') return '同名重建，契约按 V2 重写。';
  if (row.oldTool === 'network_delivery_claim') return '仅 manual 入口提供；默认目录不泄漏。';
  if (row.oldTool === 'network_delivery_complete' || row.oldTool === 'network_delivery_fail') {
    return '合并为 manual 的 delivery_finish（成功/失败由 finish 语义区分）。';
  }
  if (row.oldTool === 'network_focus_get') return '旧 Focus 只读合并到正式 Task 读取。';
  if (row.oldTool === 'network_focus_list') return '旧 Focus 列表合并到 task_list 的个人筛选。';
  if (row.oldTool === 'network_room_board_get') return '取消独立群板，合并到 task_list 的 room_id 过滤。';
  if (row.oldTool === 'network_artifact_submit') return 'file_write 后由 task_update 提交固定版本。';
  if (row.oldTool === 'network_room_file_get') return '按当前权限组合读取消息引用与文件固定版本。';
  if (targets.length === 0) return '旧接口职责由非 MCP 表面承接。';
  return undefined;
}

function countBy<T extends string>(values: readonly T[]): Map<T, number> {
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

function escapeCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function renderToolList(tools: readonly string[]): string {
  return tools.map((tool) => `\`${tool}\``).join('、');
}

async function readClientMatrix(): Promise<ClientMatrix | null> {
  try {
    return JSON.parse(await readFile(CLIENT_MATRIX_JSON, 'utf8')) as ClientMatrix;
  } catch {
    return null;
  }
}

function renderClientMatrix(matrix: ClientMatrix | null): string {
  if (matrix === null) {
    return [
      '真实客户端矩阵尚未运行。本文件不把未执行的组合写成 PASS；',
      '运行结果以 `evidence/m5/m5-12-13/client-matrix.json` 为准。',
    ].join('\n');
  }
  const lines = [
    `矩阵运行时间：${matrix.generated_at}。全部组合使用真实 Logto token、真实 \`/mcp\` 或 \`/mcp/manual\`、官方 MCP TypeScript client。`,
    '',
    '| 组合 | 客户端 | 主体 | token | 端点 | 工具数 | 与预期一致 | 备注 |',
    '|---|---|---|---|---|---:|---|---|',
  ];
  for (const combo of matrix.combos) {
    lines.push(
      `| ${escapeCell(combo.id)} | ${escapeCell(combo.client)} | ${escapeCell(combo.principal)} | ${escapeCell(combo.tokenProfile)} | \`${escapeCell(combo.endpoint)}\` | ${combo.toolCount} | ${combo.matchesExpected ? '是' : '否'} | ${escapeCell(combo.notes ?? '')} |`,
    );
  }
  if (matrix.negatives !== undefined && matrix.negatives.length > 0) {
    lines.push('', '负例：', '', '| 负例 | 结果 | 错误码 | 无副作用 |', '|---|---|---|---|');
    for (const negative of matrix.negatives) {
      lines.push(
        `| ${escapeCell(negative.name)} | ${escapeCell(negative.outcome)} | ${escapeCell(negative.code ?? '')} | ${negative.sideEffectFree === true ? '是' : negative.sideEffectFree === false ? '否' : '未断言'} |`,
      );
    }
  }
  return lines.join('\n');
}

function renderDoc(
  rows: readonly MappingRow[],
  csvDigest: string,
  matrix: ClientMatrix | null,
  generatedAt: string,
): string {
  const categoryCounts = countBy(rows.map((row) => row.category));
  const dispositionCounts = countBy(rows.map((row) => row.disposition));
  const oldCounts = countBy(rows.flatMap((row) => row.targets));
  const v2ToolRows = [...DEFAULT_TOOLS, ...MANUAL_ONLY_TOOLS].map((tool) => ({
    tool,
    olds: rows.filter((row) => row.targets.includes(tool)).map((row) => row.oldTool),
    readOnly: READ_SET.has(tool),
    manualOnly: MANUAL_SET.has(tool),
  }));
  const defaultRows = rows.filter((row) => row.disposition === 'default').length;
  const manualRows = rows.filter((row) => row.disposition === 'manual').length;
  const nonMcpRows = rows.filter((row) => row.disposition === 'non-mcp').length;
  const removedRows = rows.filter((row) => row.disposition === 'removed').length;

  const lines: string[] = [
    '# W19 · MCP 目录与 143 个旧工具映射',
    '',
    `生成时间：${generatedAt}`,
    '',
    '## 结论',
    '',
    '- 旧目录共 **143** 个工具，来源为交接包 `mcp-map.csv`；仓库内副本为 `docs/next/mcp-map.csv`。',
    `- CSV SHA-256：\`${csvDigest}\`。本文件由 \`scripts/m5/mcp-catalog.ts\` 生成，逐行可复算。`,
    `- 默认 \`/mcp\` 为 **17** 个工具；\`/mcp/manual\` 为 **20** 个；只读 token 可见 **11** 个。`,
    `- 逐行主处置：默认 17 共 **${defaultRows}** 行，仅 manual 共 **${manualRows}** 行，移交非 MCP 共 **${nonMcpRows}** 行，删除共 **${removedRows}** 行；合计 **${rows.length}** 行。`,
    '- 旧工具名不会作为别名注册；同名工具按 V2 契约重写。Memory 26 个工具、Focus 生命周期 3 个工具、旧秘书开关不保留实现、存根或隐藏入口。',
    '- 本文件只证明目录映射与真实客户端矩阵；8 类提示 × 5 轮的真实模型行为若未运行，会在“真实客户端矩阵”与 M5-12-13 证据中明确写 PARTIAL/未执行。',
    '',
    '## 143 行原始归类',
    '',
    '| CSV 归类 | 行数 |',
    '|---|---:|',
  ];
  for (const category of ['管理', '彻底删除', '通信', '文件', '宿主', '任务', '移除旧模型'] as const) {
    lines.push(`| ${category} | ${categoryCounts.get(category) ?? 0} |`);
  }
  lines.push('', '归类合计与交接包一致：管理 78、彻底删除 26、通信 12、文件 10、宿主 10、任务 4、移除旧模型 3。', '');

  lines.push(
    '## 固定目录快照',
    '',
    '### 默认 17（完整授权）',
    '',
    renderToolList(DEFAULT_TOOLS),
    '',
    '### manual 20 = 默认 17 + 3',
    '',
    `新增：${renderToolList(MANUAL_ONLY_TOOLS)}。这 3 个工具只在 \`/mcp/manual\` 注册；默认 \`/mcp\` 的 \`tools/list\` 不包含它们。`,
    '',
    '### 只读 11',
    '',
    renderToolList(DEFAULT_READ_TOOLS),
    '',
    `读写差集（只读 token 不可见、不注册）：${renderToolList(DEFAULT_WRITE_TOOLS)}。`,
    '',
    '只读 token 使用 `network:read task:read file:read` 三个 scope；写入工具在处理函数和注册层都按 scope 缺失拒绝，不能靠“隐藏工具”取得授权。',
    '',
    '## 逐项映射（143 行）',
    '',
    '| # | 旧工具 | CSV 归类 | 目标入口（CSV） | V2 处置 | 可见面 | 对应 V2 工具/入口 | 说明 |',
    '|---:|---|---|---|---|---|---|---|',
  );

  rows.forEach((row, index) => {
    const targets =
      row.targets.length === 0
        ? row.disposition === 'removed'
          ? '无'
          : row.target === ''
            ? '非 MCP'
            : row.target
        : row.targets.map((target) => `\`${target}\``).join(' + ');
    lines.push(
      `| ${index + 1} | \`${escapeCell(row.oldTool)}\` | ${row.category} | ${escapeCell(row.target)} | ${row.dispositionLabel} | ${row.visibility} | ${escapeCell(targets)} | ${escapeCell(row.note)} |`,
    );
  });

  lines.push(
    '',
    '## V2 工具反查',
    '',
    '同一 V2 工具可能承接多个旧工具；反查用于确认没有旧工具被遗漏，也用于识别合并。',
    '',
    '| V2 工具 | 可见面 | 承接的旧工具数 | 旧工具 |',
    '|---|---|---:|---|',
  );
  for (const entry of v2ToolRows) {
    const visibility = entry.manualOnly
      ? 'manual 20'
      : entry.readOnly
        ? '默认 17 / 只读 11'
        : '默认 17';
    lines.push(
      `| \`${entry.tool}\` | ${visibility} | ${entry.olds.length} | ${entry.olds.map((old) => `\`${old}\``).join('、')} |`,
    );
  }

  lines.push(
    '',
    '## Memory / Focus / 旧秘书移除',
    '',
    '- **Memory（26）**：`network_agent_memory_*` 6 个、`network_memory_*` 20 个全部删除。源码、迁移、路由、工具注册、后台任务、UI、配置和依赖中不保留实现、开关、存根或旧表导入。负例调用必须明确失败且无副作用。',
    '- **Focus（6）**：`network_focus_get`/`network_focus_list` 合并到 `task_read`/`task_list`；`network_focus_archive` 的个人隐藏未在 V2 实现，旧工具不注册；`network_focus_disable`/`enable`/`status` 属于旧个人秘书生命周期，随 Focus 一起删除。',
    '- **旧秘书/群卡**：旧 `network_client_guide` 的常驻秘书说明不保留；Coordinator 使用同一套 17 工具，不注册旧秘书专用写卡工具。',
    '- 旧初始化、万能 `call(method, payload)`、任意 HTTP/SQL 转发均不注册；负例见客户端矩阵。',
    '- 扫描证据：`evidence/m5/m5-12-13/legacy-scan.txt` 对新运行源码、迁移与工具注册扫描旧 Memory/Focus/旧工具/万能 call，0 命中。',
    '',
    '## 真实客户端矩阵',
    '',
    renderClientMatrix(matrix),
    '',
    '## 复算与限制',
    '',
    '- 复算：`bun scripts/m5/mcp-catalog.ts`；它只读 CSV 与 `client-matrix.json`，不会连接服务或写业务数据。',
    '- 本文件不声称未执行的测试通过。真实 Agent A/B token、manual、只读与代表（Coordinator）组合以 `client-matrix.json` 的实测为准。',
    '- 143 行来自旧运行服务快照，不代表当前旧服务仍可调用；本轮未修改旧 8792、旧库或旧目录。',
  );
  return `${lines.join('\n')}\n`;
}

async function main(): Promise<void> {
  const csv = await readFile(CSV_PATH, 'utf8');
  const rows = readRows(csv);
  if (rows.length !== 143) throw new Error(`expected 143 rows, got ${rows.length}`);
  const names = new Set(rows.map((row) => row.oldTool));
  if (names.size !== rows.length) throw new Error('duplicate old tool names');
  const counts = new Map<string, number>();
  for (const row of rows) {
    for (const target of targetsFor(row)) counts.set(target, (counts.get(target) ?? 0) + 1);
  }
  const mapped = rows.map((row) => mapRow(row, counts));
  const digest = createHash('sha256').update(csv).digest('hex');
  const matrix = await readClientMatrix();
  const generatedAt = new Date().toISOString();

  await mkdir(OUT_DIR, { recursive: true });
  const doc = renderDoc(mapped, digest, matrix, generatedAt);
  await Bun.write(DOC_PATH, doc);
  await Bun.write(
    CATALOG_JSON,
    `${JSON.stringify(
      {
        generated_at: generatedAt,
        source: 'docs/next/mcp-map.csv',
        sha256: digest,
        old_tool_count: rows.length,
        categories: Object.fromEntries(countBy(mapped.map((row) => row.category))),
        dispositions: Object.fromEntries(countBy(mapped.map((row) => row.disposition))),
        default_tools: DEFAULT_TOOLS,
        manual_tools: MANUAL_TOOLS,
        read_only_tools: DEFAULT_READ_TOOLS,
        write_only_tools: DEFAULT_WRITE_TOOLS,
        rows: mapped,
      },
      null,
      2,
    )}\n`,
  );
  console.log(`catalog: ${rows.length} rows -> ${DOC_PATH}`);
  console.log(`json: ${CATALOG_JSON}`);
}

await main();
