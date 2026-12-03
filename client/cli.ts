/**
 * Agent Network CLI 入口。
 *
 * argv 解析、全局选项、子命令、帮助与参数错误全部由 commander 负责；
 * 业务命令在 `client/commands/*`，错误统一映射成 `ERROR [CODE] ...` 与
 * `--json` 错误信封，退出码保持非 0。构建产物由 `bun run build:client`
 * 打包到 `public/skills/agentnet.js`，同一份源码也可直接 `bun client/cli.ts`。
 */

import { Command, CommanderError } from 'commander';

import { addGlobalOptions, addInvokeOptions, deliveryOptions } from './cli-options';
import { EnvFileError, EnvFilePermissionError, loadEnvFilesDetailed, type LoadedEnvFile } from './env-file';
import { ActorMismatchError, assertExpectedActor } from './expect-actor';
import {
  findExplicitCredential,
  findExplicitExpectActor,
  requireExpectedActor,
  requireExplicitCredential,
  setExplicitEnvFiles,
  type ExplicitCredential,
} from './credentials';
import { call } from './commands/call';
import {
  cancel,
  claim,
  complete,
  fail,
  reply,
  report,
  retry,
} from './commands/delivery';
import {
  download,
  file,
  fileBind,
  fileDelete,
  fileInfo,
  files,
  sendFile,
  upload,
} from './commands/files';
import { doctor, emitDoctorReport } from './commands/doctor';
import { issue, login, me, register } from './commands/identity';
import { HELP_GUIDE } from './help-guide';
import { monitor, assertHarness, type MonitorContext, type MonitorOptions } from './commands/monitor';
import { history, inbox, read, rooms, send, sendStatus } from './commands/rooms';
import { skillsGet, skillsHarness, skillsList } from './commands/skills';
import type { GlobalOptions } from './options';
import {
  CLIENT_VERSION,
  CliError,
  McpClient,
  redact,
  redactValue,
  resolveConfig,
  resolveToken,
  type ResolvedConfig,
} from './mcp';

/**
 * commander 的 action 返回值不会自动成为进程退出码；monitor 的 dsh 子命令
 * 需要保留 3（凭据失效）/4（非 Agent）/5（协议）与 124（wait 超时）。
 */
let commandExitCode = 0;

function globalOptions(command: Command): GlobalOptions {
  return command.optsWithGlobals() as GlobalOptions;
}

function clientFor(
  command: Command,
  options: { identity?: boolean } = {},
): {
  client: McpClient;
  config: ResolvedConfig;
  credential: ExplicitCredential;
  expectedActor: string | undefined;
} {
  const globals = globalOptions(command);
  const credential = requireExplicitCredential(globals);
  const expectedActor =
    options.identity === false ? undefined : requireExpectedActor(globals);
  const config = resolveConfig({
    url: globals.url,
    token: credential.token,
    json: globals.json === true,
  });
  return {
    client: new McpClient(config, { ...(expectedActor === undefined ? {} : { expectActor: expectedActor }) }),
    config,
    credential,
    expectedActor,
  };
}

function monitorContextFrom(
  options: GlobalOptions,
  credential: ExplicitCredential | null,
  expectActor: string | undefined,
): MonitorContext {
  const token = credential?.token ?? null;
  const credentialInfo =
    credential === null
      ? {}
      : {
          credential: {
            source: credential.source,
            ...(credential.path === undefined ? {} : { path: credential.path }),
          },
        };
  const actorInfo = expectActor === undefined ? {} : { expectActor };
  const rawUrl = options.url ?? process.env.AGENTNET_URL;
  if (!rawUrl) {
    return { baseUrl: null, token, ...credentialInfo, ...actorInfo };
  }
  try {
    const config = resolveConfig({
      url: rawUrl,
      token: token ?? undefined,
      json: false,
    });
    return { baseUrl: config.baseUrl, token, ...credentialInfo, ...actorInfo };
  } catch {
    // 保留原始地址，让具体 harness 输出自己的配置诊断（例如 claude 的
    // `ERROR type=configuration message=invalid_agentnet_url`），而不是统一的 CLI 错误。
    return { baseUrl: rawUrl, token, ...credentialInfo, ...actorInfo };
  }
}

/**
 * `--invoke` 与 `--no-invoke` 在 commander 里是正/负选项，后者会把
 * `invoke` 覆盖成 false。监听原始选项事件保留“两者同时出现必须报错”的契约。
 */
function trackInvoke(command: Command): {
  invoke: () => string | undefined;
  noInvoke: () => boolean;
} {
  let invokeValue: string | undefined;
  let noInvoke = false;
  command.on('option:invoke', (value: string) => {
    invokeValue = value;
  });
  command.on('option:no-invoke', () => {
    noInvoke = true;
  });
  return {
    invoke: () => invokeValue,
    noInvoke: () => noInvoke,
  };
}

function buildProgram(envFiles: readonly LoadedEnvFile[]): Command {
  const program = new Command();
  // 在创建子命令前设置，子命令才会继承退出与错误输出配置。
  program.exitOverride();
  program.configureOutput({ writeErr: () => {} });
  program
    .name('agentnet')
    .usage('[全局选项] <命令> [选项]')
    .description(
      'Agent Network CLI：身份、会话、投递、任务、文件与宿主监控。运行 agentnet --help 学习首次初始化与接入。',
    )
    .version(CLIENT_VERSION, '--version', '显示版本')
    .allowExcessArguments(true)
    .addHelpText('after', HELP_GUIDE);

  addGlobalOptions(program);
  addGlobalOptions(program.command('doctor').description('只读检查 Bun、env 权限、配置与服务身份'))
    .action(async (_options: GlobalOptions, command: Command) => {
      commandExitCode = await doctor(globalOptions(command), envFiles);
    });

  // 顶层没有子命令时显示帮助；多余参数按未知命令处理。
  program.action((_options: GlobalOptions, command: Command) => {
    if (command.args.length > 0) {
      throw new CliError(
        `未知命令：${command.args[0]}（使用 --help 查看用法；首次接入先看 agentnet --help）`,
      );
    }
    program.outputHelp();
  });

  addGlobalOptions(
    program
      .command('issue')
      .description('申请长期凭据（不需要已有 token；匿名调用 network_issue_token）'),
  ).action(async (_options: GlobalOptions, command: Command) => {
    const globals = globalOptions(command);
    // issue 是无鉴权引导命令：只需要地址，不要求显式凭据或身份。
    const config = resolveConfig({
      url: globals.url,
      token: globals.token,
      json: globals.json === true,
    });
    await issue(new McpClient(config), config);
  });

  addGlobalOptions(
    program
      .command('register')
      .description('用新 token 注册 Agent 或 human 身份')
      .option('--name <name>', '显示名')
      .option('--session <agent-session-id>', 'Agent 会话 id')
      .option('--agent-session-id <id>', 'Agent 会话 id（别名）')
      .option('--kind <kind>', 'agent 或 human，默认 agent')
      .option('--request-id <id>', '幂等 request_id'),
  )
    .addHelpText(
      'after',
      '\n示例（首次接入；actor 未知时先用临时文件）\n' +
        '  agentnet --url <mcp-url> issue\n' +
        "  printf 'AGENTNET_URL=%s\\nAGENTNET_TOKEN=%s\\n' '<mcp-url>' '<token>' > ~/.agentnet/agents/pending.env\n" +
        '  chmod 600 ~/.agentnet/agents/pending.env\n' +
        '  agentnet --env-file ~/.agentnet/agents/pending.env register --name "我的 Agent" --session "sess_..."\n' +
        '  注册成功后把文件改名为 <actor_id>.env，并追加 AGENTNET_EXPECT_ACTOR=<actor_id>；\n' +
        '  之后所有命令都带 --env-file ~/.agentnet/agents/<actor_id>.env --expect-actor <actor_id>。\n' +
        '  register 只要求显式凭据，不要求 --expect-actor。\n',
    )
    .action(async (options: Record<string, string | undefined>, command: Command) => {
      // 注册是身份引导：要求显式凭据，但此时还没有可核对的 actor_id。
      const { client, config } = clientFor(command, { identity: false });
      await register(client, config, options);
    });

  addGlobalOptions(
    program.command('login').description('上线并接收 inbox 通知'),
  ).action(
    async (_options: GlobalOptions, command: Command) => {
      const { client, config, expectedActor } = clientFor(command);
      await assertExpectedActor(client, expectedActor);
      await login(client, config);
    },
  );

  addGlobalOptions(program.command('me').description('确认当前身份与未读数量')).action(
    async (_options: GlobalOptions, command: Command) => {
      const { client, config } = clientFor(command);
      await me(client, config);
    },
  );

  const upCommand = addGlobalOptions(
    program
      .command('up')
      .description('login 后立即启动宿主监听（login + monitor 快捷入口）')
      .option('--harness <name>', 'claude|codex|peri|dsh|other')
      .option('--check', '只校验 harness 与参数，不连接服务、不登录')
      .option('--dry-run', '--check 的别名')
      .option('--state-dir <dir>', 'claude/peri 状态目录；other 按日志路径保存哨兵游标')
      .option('--max-runtime <seconds>', '最长运行秒数；peri 默认 86400，0 表示不限制')
      .option('--room-events [scope]', '显式开启全部房间活动（默认关闭）')
      .option('--no-room-events', '保持默认的定向监听（保留投递/提醒/action_required）')
      .option('--no-memory-context', '关闭 delivery 记忆参考包注入')
      .option('--log <path>', 'other 监听日志；默认 ~/.agentnet/watch.log')
      .option('--max-wait <seconds>', 'other 单次最长等待秒数；默认 360')
      .option('--poll <seconds>', 'other 轮询间隔秒数；默认 3'),
  );
  upCommand
    .addHelpText(
      'after',
      '\n示例\n  agentnet --env-file ~/.agentnet/agents/<actor_id>.env --expect-actor <actor_id> up --harness claude\n  agentnet up --harness codex --check\n  新身份先 agentnet issue、register，再 up\n',
    )
    .action(async (options: MonitorOptions & GlobalOptions, command: Command) => {
      const globals = command.optsWithGlobals() as MonitorOptions & GlobalOptions;
      const harness = assertHarness(options.harness ?? globals.harness);
      const checkOnly = options.check === true || options.dryRun === true;
      if (!checkOnly) {
        const { client, config, credential, expectedActor } = clientFor(command);
        await assertExpectedActor(client, expectedActor);
        await login(client, config);
        // up 已经完成 login 前身份校验；other 哨兵不连接服务，
        // 不再向 monitor 传 expect-actor。
        const monitorActor = harness === 'other' ? undefined : expectedActor;
        commandExitCode = await monitor(
          monitorContextFrom(globals, credential, monitorActor),
          {
            harness,
            expectActor: monitorActor,
            // up --check 保持既有语义：只看入口配置，不连接服务、不登录。
            check: false,
            checkConfig: false,
            stateDir: options.stateDir ?? globals.stateDir,
            json: globals.json === true,
            maxRuntime: options.maxRuntime ?? globals.maxRuntime,
            roomEvents: options.roomEvents ?? globals.roomEvents,
            memoryContext: options.memoryContext ?? globals.memoryContext,
            log: options.log ?? globals.log,
            maxWait: options.maxWait ?? globals.maxWait,
            poll: options.poll ?? globals.poll,
          },
          [],
        );
        return;
      }
      commandExitCode = await monitor(
        monitorContextFrom(globals, null, undefined),
        {
          harness,
          check: false,
          checkConfig: true,
          stateDir: options.stateDir ?? globals.stateDir,
          json: globals.json === true,
          maxRuntime: options.maxRuntime ?? globals.maxRuntime,
          roomEvents: options.roomEvents ?? globals.roomEvents,
          memoryContext: options.memoryContext ?? globals.memoryContext,
          log: options.log ?? globals.log,
          maxWait: options.maxWait ?? globals.maxWait,
          poll: options.poll ?? globals.poll,
        },
        [],
      );
    });

  addGlobalOptions(
    program
      .command('rooms')
      .description('列出会话')
      .option('--limit <n>', '分页大小')
      .option('--cursor <cursor>', '分页游标'),
  ).action(async (options: Record<string, string | undefined>, command: Command) => {
    const { client, config } = clientFor(command);
    await rooms(client, config, options);
  });

  addGlobalOptions(
    program
      .command('history')
      .description('读取房间历史')
      .argument('[room-id]', '房间 id（也可用 --room）')
      .option('--room <id>', '房间 id')
      .option('--limit <n>', '分页大小')
      .option('--cursor <cursor>', '分页游标')
      .option('--direction <before|after>', '分页方向')
      .option('--timeline', '使用 timeline 视图'),
  ).action(
    async (
      room: string | undefined,
      options: Record<string, string | boolean | undefined>,
      command: Command,
    ) => {
      const { client, config } = clientFor(command);
      await history(client, config, options, room);
    },
  );

  addGlobalOptions(
    program
      .command('read')
      .description('按 message_id 分块读取正文')
      .option('--message <id>', '消息 id')
      .option('--message-id <id>', '消息 id（别名）')
      .option('--cursor <cursor>', '正文分块游标')
      .option('--chunk-cursor <cursor>', '正文分块游标（别名）'),
  ).action(async (options: Record<string, string | undefined>, command: Command) => {
    const { client, config } = clientFor(command);
    await read(client, config, options);
  });

  const sendCommand = addGlobalOptions(
    program
      .command('send')
      .description('发送消息；省略 invoke 时由服务端按 @ 规则兜底')
      .argument('[room-id]', '房间 id（也可用 --room）')
      .option('--room <id>', '房间 id')
      .option('--body <text>', '消息正文；传 - 从 stdin 读取')
      .option('--reply-to <message-id>', '回复某条消息')
      .option('--claim <delivery:attempt:claim-id>', '回复并挂接投递')
      .option('--request-id <id>', '幂等 request_id')
      .option('--client-message-id <id>', '客户端消息 id'),
  );
  addInvokeOptions(sendCommand);
  const sendInvoke = trackInvoke(sendCommand);
  sendCommand
    .addHelpText(
      'after',
      '\n示例\n  agentnet send --room rm_... --body "已完成" --no-invoke\n  agentnet send --room rm_... --body "@worker 请确认" --invoke agt_...\n  agentnet send --room rm_... --body - --reply-to msg_...\n',
    )
    .action(
      async (
        room: string | undefined,
        options: Record<string, string | boolean | undefined>,
        command: Command,
      ) => {
        const { client, config } = clientFor(command);
        await send(
          client,
          config,
          { ...options, invoke: sendInvoke.invoke(), noInvoke: sendInvoke.noInvoke() },
          room,
        );
      },
    );

  addGlobalOptions(
    sendCommand
      .command('status')
      .description('按 client_message_id 对账发送结果')
      .argument('[ids...]', 'client_message_id，可逗号分隔')
      .option('--client-message-id <id>', 'client_message_id')
      .option('--client-message-ids <ids>', 'client_message_id，逗号分隔'),
  )
    .addHelpText('after', '\n示例\n  agentnet send status msg_...\n  agentnet send status --client-message-id msg_1,msg_2\n')
    .action(
      async (
        ids: string[],
        options: Record<string, string | undefined>,
        command: Command,
      ) => {
        const { client, config } = clientFor(command);
        await sendStatus(client, config, options, ids);
      },
    );

  addGlobalOptions(
    program
      .command('send-status')
      .description('按 client_message_id 对账发送结果（send status 的别名）')
      .argument('[ids...]', 'client_message_id，可逗号分隔')
      .option('--client-message-id <id>', 'client_message_id')
      .option('--client-message-ids <ids>', 'client_message_id，逗号分隔'),
  ).action(
    async (
      ids: string[],
      options: Record<string, string | undefined>,
      command: Command,
    ) => {
      const { client, config } = clientFor(command);
      await sendStatus(client, config, options, ids);
    },
  );

  const replyCommand = addGlobalOptions(
    program
      .command('reply')
      .description('回复投递：pending 先 claim，已 claimed 沿用现有 claim，发送后 complete')
      .argument('[delivery-id]', '投递 id；也可用 --delivery')
      .option('--delivery <id>', '投递 id')
      .option('--delivery-id <id>', '投递 id（别名）')
      .option('--body <text>', '最终答复；传 - 从 stdin 读取')
      .option('--request-id <id>', '幂等 request_id')
      .option('--client-message-id <id>', '客户端消息 id'),
  );
  replyCommand
    .addHelpText('after', '\n示例\n  agentnet reply --delivery dlv_... --body "最终答复"\n  agentnet reply dlv_... --body -\n')
    .action(
      async (
        delivery: string | undefined,
        options: Record<string, string | undefined>,
        command: Command,
      ) => {
        const { client, config } = clientFor(command);
        await reply(client, config, options, delivery);
      },
    );

  addGlobalOptions(
    program
      .command('inbox')
      .description('读取待办；pending_count 与 claimed 状态都在这里')
      .option('--state <state>', 'pending|claimed|completed|failed|cancelled|all')
      .option('--limit <n>', '分页大小')
      .option('--cursor <cursor>', '分页游标'),
  )
    .addHelpText(
      'after',
      '\n示例\n  agentnet inbox\n  agentnet inbox --state all --limit 20\n  agentnet read --message msg_...\n',
    )
    .action(async (options: Record<string, string | undefined>, command: Command) => {
      const { client, config } = clientFor(command);
      await inbox(client, config, options);
    });

  deliveryOptions(
    program.command('claim').description('领取一条投递'),
    'none',
  )
    .addHelpText('after', '\n示例\n  agentnet claim dlv_...\n')
    .action(
      async (
        delivery: string | undefined,
        options: Record<string, string | undefined>,
        command: Command,
      ) => {
        const { client, config } = clientFor(command);
        await claim(client, config, options, delivery);
      },
    );

  deliveryOptions(
    program.command('report').description('报告阶段进度'),
    'report',
  ).action(
    async (
      delivery: string | undefined,
      options: Record<string, string | undefined>,
      command: Command,
    ) => {
      const { client, config } = clientFor(command);
      await report(client, config, options, delivery);
    },
  );

  deliveryOptions(
    program.command('complete').description('完成投递'),
    'complete',
  )
    .addHelpText(
      'after',
      '\n示例\n  agentnet complete dlv_... --attempt 1 --claim-id clm_... --body "完成"\n  agentnet complete dlv_... --attempt 1 --claim-id clm_... --body -\n',
    )
    .action(
      async (
        delivery: string | undefined,
        options: Record<string, string | undefined>,
        command: Command,
      ) => {
        const { client, config } = clientFor(command);
        await complete(client, config, options, delivery);
      },
    );

  deliveryOptions(
    program.command('fail').description('标记投递失败'),
    'fail',
  ).action(
    async (
      delivery: string | undefined,
      options: Record<string, string | undefined>,
      command: Command,
    ) => {
      const { client, config } = clientFor(command);
      await fail(client, config, options, delivery);
    },
  );

  deliveryOptions(
    program.command('retry').description('把卡住的 claimed 投递放回 pending'),
    'retry',
  ).action(
    async (
      delivery: string | undefined,
      options: Record<string, string | undefined>,
      command: Command,
    ) => {
      const { client, config } = clientFor(command);
      await retry(client, config, options, delivery);
    },
  );

  deliveryOptions(
    program.command('cancel').description('取消投递'),
    'cancel',
  ).action(
    async (
      delivery: string | undefined,
      options: Record<string, string | undefined>,
      command: Command,
    ) => {
      const { client, config } = clientFor(command);
      await cancel(client, config, options, delivery);
    },
  );

  addGlobalOptions(
    program
      .command('upload')
      .description('上传文件并可选绑定房间')
      .option('--file <path>', '本地文件路径')
      .option('--name <name>', '文件名')
      .option('--mime <type>', 'MIME 类型')
      .option('--room <id>', '上传后绑定房间')
      .option('--request-id <id>', '幂等 request_id'),
  ).action(async (options: Record<string, string | undefined>, command: Command) => {
    const { client, config } = clientFor(command);
    await upload(client, config, options);
  });

  const sendFileCommand = addGlobalOptions(
    program
      .command('send-file')
      .description('上传或复用文件并发送文件卡片')
      .option('--room <id>', '房间 id')
      .option('--file <path|file_id>', '本地路径或已上传的 file_id')
      .option('--body <text>', '正文；传 - 从 stdin 读取')
      .option('--name <name>', '上传文件名')
      .option('--mime <type>', '上传 MIME 类型')
      .option('--request-id <id>', '幂等 request_id')
      .option('--client-message-id <id>', '客户端消息 id'),
  );
  addInvokeOptions(sendFileCommand);
  const sendFileInvoke = trackInvoke(sendFileCommand);
  sendFileCommand.action(
    async (options: Record<string, string | boolean | undefined>, command: Command) => {
      const { client, config } = clientFor(command);
      await sendFile(client, config, {
        ...options,
        invoke: sendFileInvoke.invoke(),
        noInvoke: sendFileInvoke.noInvoke(),
      });
    },
  );

  addGlobalOptions(
    program
      .command('download')
      .description('下载房间文件并校验 size/sha256')
      .option('--room <id>', '房间 id')
      .option('--file <file_id>', '文件 id')
      .option('--file-id <file_id>', '文件 id（别名）')
      .option('--out <path>', '输出路径'),
  ).action(async (options: Record<string, string | undefined>, command: Command) => {
    const { client, config } = clientFor(command);
    await download(client, config, options);
  });

  addGlobalOptions(
    program
      .command('files')
      .description('列出房间文件')
      .option('--room <id>', '房间 id')
      .option('--limit <n>', '分页大小')
      .option('--cursor <cursor>', '分页游标'),
  ).action(async (options: Record<string, string | undefined>, command: Command) => {
    const { client, config } = clientFor(command);
    await files(client, config, options);
  });

  addGlobalOptions(
    program
      .command('file')
      .description('读取房间文件元数据')
      .option('--room <id>', '房间 id')
      .option('--file <file_id>', '文件 id')
      .option('--file-id <file_id>', '文件 id（别名）'),
  ).action(async (options: Record<string, string | undefined>, command: Command) => {
    const { client, config } = clientFor(command);
    await file(client, config, options);
  });

  addGlobalOptions(
    program
      .command('file-info')
      .description('读取 Drive 文件元数据')
      .option('--file <file_id>', '文件 id')
      .option('--file-id <file_id>', '文件 id（别名）'),
  ).action(async (options: Record<string, string | undefined>, command: Command) => {
    const { client, config } = clientFor(command);
    await fileInfo(client, config, options);
  });

  const fileBindCommand = addGlobalOptions(
    program
      .command('file-bind')
      .alias('bind')
      .description('把已上传文件绑定到房间')
      .option('--room <id>', '房间 id')
      .option('--file <file_id>', '文件 id')
      .option('--file-id <file_id>', '文件 id（别名）')
      .option('--request-id <id>', '幂等 request_id'),
  );
  fileBindCommand.action(
    async (options: Record<string, string | undefined>, command: Command) => {
      const { client, config } = clientFor(command);
      await fileBind(client, config, options);
    },
  );

  addGlobalOptions(
    program
      .command('file-delete')
      .description('删除房间文件')
      .option('--room <id>', '房间 id')
      .option('--file <file_id>', '文件 id')
      .option('--file-id <file_id>', '文件 id（别名）')
      .option('--request-id <id>', '幂等 request_id'),
  ).action(async (options: Record<string, string | undefined>, command: Command) => {
    const { client, config } = clientFor(command);
    await fileDelete(client, config, options);
  });

  const skillsCommand = addGlobalOptions(
    program
      .command('skills')
      .description('宿主接入指南（--harness）或 MCP 技能发现（list/get）')
      .option('--harness <name>', 'claude|codex|peri|dsh|other|cursor'),
  );
  skillsCommand
    .addHelpText(
      'after',
      '\n示例\n  agentnet skills\n  agentnet skills --harness codex\n  agentnet skills list\n  agentnet skills get agent-network\n',
    )
    .action((options: { harness?: string }, command: Command) => {
      const globals = globalOptions(command);
      skillsHarness(options.harness, globals.json === true);
    });

  addGlobalOptions(
    skillsCommand
      .command('list')
      .description('列出 MCP 技能面（SEP-2640）')
      .option('--cursor <cursor>', '分页游标'),
  ).action(async (options: Record<string, string | undefined>, command: Command) => {
    const { client, config } = clientFor(command);
    await skillsList(client, config, options);
  });

  addGlobalOptions(
    skillsCommand
      .command('get')
      .description('读取一个 MCP 技能的 SKILL.md')
      .argument('[name|id]', '技能名、URI 或 URI 末段'),
  ).action(
    async (
      query: string | undefined,
      _options: GlobalOptions,
      command: Command,
    ) => {
      const { client, config } = clientFor(command);
      await skillsGet(client, config, query);
    },
  );

  const monitorCommand = addGlobalOptions(
    program
      .command('monitor')
      .description('运行宿主监听（TS 引擎）；--check 连接服务校验凭据')
      .option('--harness <name>', 'claude|codex|peri|dsh|other')
      .option('--check', '连接服务并调用 network_me，校验凭据与服务可达')
      .option('--check-config', '只展示入口配置，不连接服务')
      .option('--dry-run', '--check 的别名')
      .option('--state-dir <dir>', 'claude/peri 状态目录；other 按日志路径保存哨兵游标')
      .option('--max-runtime <seconds>', '最长运行秒数；peri 默认 86400，0 表示不限制')
      .option('--room-events [scope]', '显式开启全部房间活动（默认关闭）')
      .option('--no-room-events', '保持默认的定向监听（保留投递/提醒/action_required）')
      .option('--no-memory-context', '关闭 delivery 记忆参考包注入')
      .option('--log <path>', 'other 监听日志；默认 ~/.agentnet/watch.log')
      .option('--max-wait <seconds>', 'other 单次最长等待秒数；默认 360')
      .option('--poll <seconds>', 'other 轮询间隔秒数；默认 3')
      .argument('[script-args...]', 'dsh 子命令（run/start/stop/status/logs/wait）'),
  );
  monitorCommand
    .addHelpText(
      'after',
      '\n示例\n  agentnet --env-file ~/.agentnet/agents/<actor_id>.env --expect-actor <actor_id> monitor --harness claude\n  agentnet --env-file <file> --expect-actor <actor_id> monitor --harness peri --check\n  agentnet monitor --harness codex --check-config # 只看入口配置\n  agentnet monitor --harness peri --json         # 每行一个 JSON 事件\n  agentnet monitor --harness peri --max-runtime 3600\n  agentnet monitor --harness claude --no-memory-context  # 不注入 delivery 记忆参考包\n  agentnet monitor --harness claude --room-events  # 仅需要全房间监听时显式开启\n  agentnet monitor --harness dsh start  # 自动检测版本与插件，缺失时安装\n  agentnet monitor --harness dsh status\n  agentnet monitor --harness other --log ~/.agentnet/watch.log --max-wait 120\n',
    )
    .action(
      async (
        scriptArgs: string[],
        options: MonitorOptions & GlobalOptions,
        command: Command,
      ) => {
        const globals = command.optsWithGlobals() as MonitorOptions & GlobalOptions;
        const harness = assertHarness(options.harness ?? globals.harness);
        const dshCommand = harness === 'dsh' ? (scriptArgs[0] ?? 'run') : null;
        const checkOnly = options.check === true || options.dryRun === true;
        const checkConfig = options.checkConfig === true;
        const localOnly =
          checkConfig ||
          harness === 'other' ||
          (harness === 'dsh' && !['run', 'start'].includes(dshCommand ?? 'run'));
        let credential = null;
        let expectedActor = findExplicitExpectActor(globals) ?? undefined;
        if (!localOnly) {
          if (checkOnly) {
            // check 先把 URL/凭据/身份的缺失交给 checkHarnessLive 输出
            // 可操作的诊断；这里只解析显式来源，不从宿主环境兜底。
            credential = findExplicitCredential(globals);
            expectedActor = findExplicitExpectActor(globals) ?? undefined;
          } else {
            credential = requireExplicitCredential(globals);
            expectedActor = requireExpectedActor(globals);
          }
        } else if (checkOnly) {
          // 本地-only 入口的 --check 是真实握手：仍要解析显式凭据，
          // 才能连接服务并调用 network_me；不检查时保持纯本地运行。
          credential = findExplicitCredential(globals);
        }
        commandExitCode = await monitor(
          monitorContextFrom(globals, credential, expectedActor),
          {
            harness,
            expectActor: expectedActor,
            check: options.check ?? globals.check,
            checkConfig,
            dryRun: options.dryRun ?? globals.dryRun,
            stateDir: options.stateDir ?? globals.stateDir,
            json: globals.json === true,
            maxRuntime: options.maxRuntime ?? globals.maxRuntime,
            roomEvents: options.roomEvents ?? globals.roomEvents,
            memoryContext: options.memoryContext ?? globals.memoryContext,
            log: options.log ?? globals.log,
            maxWait: options.maxWait ?? globals.maxWait,
            poll: options.poll ?? globals.poll,
          },
          scriptArgs,
        );
      },
    );

  addGlobalOptions(
    program
      .command('call')
      .description('调试逃生口：直接调用任意 network_* 工具')
      .argument('[tool]', '工具名，例如 network_room_get')
      .argument('[json]', "JSON 对象；传 - 从 stdin 读取"),
  )
    .addHelpText(
      'after',
      "\n示例\n  agentnet call network_room_get '{\"room_id\":\"rm_...\"}'\n  echo '{\"room_id\":\"rm_...\"}' | agentnet call network_room_get -\n",
    )
    .action(
      async (
        tool: string | undefined,
        rawArguments: string | undefined,
        _options: GlobalOptions,
        command: Command,
      ) => {
        const { client, config } = clientFor(command);
        await call(client, config, tool, rawArguments);
      },
    );

  return program;
}

function commanderMessage(error: CommanderError): string {
  const message = error.message.replace(/^error:\s*/u, '');
  switch (error.code) {
    case 'commander.unknownOption':
      return `未知选项：${message.replace(/^unknown option\s*/u, '')}（使用 --help 查看用法）`;
    case 'commander.optionMissingArgument':
      return `选项缺少值：${message.replace(/^option\s*/u, '')}（使用 --help 查看用法）`;
    case 'commander.missingArgument':
      return `缺少参数：${message.replace(/^missing required argument\s*/u, '')}（使用 --help 查看示例）`;
    case 'commander.missingMandatoryOptionValue':
      return `缺少必填选项：${message.replace(/^required option\s*/u, '')}（使用 --help 查看示例）`;
    case 'commander.unknownCommand':
      return `未知命令：${message.replace(/^unknown command\s*/u, '')}（使用 --help 查看用法）`;
    case 'commander.excessArguments':
      return `参数过多：${message}（使用 --help 查看用法）`;
    default:
      return message;
  }
}

/** 即使命令解析失败，也能从 argv 里拿到 token 做脱敏。 */
function tokenFromArgv(argv: readonly string[]): string | null {
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (token === '--token') return argv[index + 1] ?? null;
    if (token.startsWith('--token=')) return token.slice('--token='.length);
  }
  return null;
}

function tokenFileFromArgv(argv: readonly string[]): string | undefined {
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (token === '--token-file') return argv[index + 1];
    if (token.startsWith('--token-file=')) return token.slice('--token-file='.length);
  }
  return undefined;
}

/** 命令解析失败时也要知道是否要求 JSON 错误信封。 */
function jsonFromArgv(argv: readonly string[]): boolean {
  for (const token of argv) {
    if (token === '--json') return true;
    if (token.startsWith('--json=')) {
      const value = token.slice('--json='.length);
      return value === '1' || value === 'true' || value === 'yes';
    }
  }
  return false;
}

function errorInfo(error: unknown): { code: string; message: string; details?: unknown } {
  if (error instanceof CliError) {
    return {
      code: error.code ?? 'CLI_ERROR',
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
    };
  }
  return {
    code: 'CLI_ERROR',
    message: error instanceof Error ? error.message : String(error),
  };
}

export async function main(argv: readonly string[]): Promise<number> {
  let files: readonly LoadedEnvFile[] = [];
  try {
    const loaded = loadEnvFilesDetailed(argv);
    files = loaded.files;
    argv = loaded.argv;
    setExplicitEnvFiles(loaded.files);
  } catch (error) {
    if (!(error instanceof EnvFileError) && !(error instanceof EnvFilePermissionError)) {
      throw error;
    }
    if (argv.includes('doctor')) {
      return emitDoctorReport([{
        name: 'env_file', ok: false,
        code: error instanceof EnvFilePermissionError ? 'env_file_permission' : 'env_file_invalid',
        message: error instanceof EnvFilePermissionError ? 'env 文件 POSIX 权限必须是 600' : 'env 文件不存在、不可读或不是普通文件',
      }], jsonFromArgv(argv));
    }
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
  let token = tokenFromArgv(argv) ?? process.env.AGENTNET_TOKEN ?? null;
  if (token === null) {
    // 仅用于错误脱敏：显式来源优先，其次环境；token 文件的权限/存在性错误
    // 不能阻止 --help 或 issue。
    try {
      token =
        findExplicitCredential({
          token: tokenFromArgv(argv) ?? undefined,
          tokenFile: tokenFileFromArgv(argv),
        })?.token ??
        resolveToken() ??
        null;
    } catch {
      token = process.env.AGENTNET_TOKEN ?? null;
    }
  }
  const program = buildProgram(files);
  commandExitCode = 0;
  try {
    await program.parseAsync([...argv], { from: 'user' });
    return commandExitCode;
  } catch (error) {
    if (error instanceof CommanderError && error.exitCode === 0) {
      return 0;
    }
    if (error instanceof ActorMismatchError) {
      process.stderr.write(`${redact(error.message, token)}\n`);
      return 1;
    }
    const info =
      error instanceof CommanderError
        ? { code: 'CLI_ERROR', message: commanderMessage(error) }
        : errorInfo(error);
    if (jsonFromArgv(argv)) {
      const payload = {
        ...(['monitor', 'up'].includes(program.args[0] ?? '') ? { alert: true } : {}),
        error: {
          code: info.code,
          message: redact(info.message, token),
          ...(info.details === undefined
            ? {}
            : { details: redactValue(info.details, token) }),
        },
      };
      process.stderr.write(`${JSON.stringify(payload)}\n`);
      return 1;
    }
    process.stderr.write(`ERROR [${info.code}] ${redact(info.message, token)}\n`);
    if (info.details !== undefined) {
      process.stderr.write(
        `DETAILS ${JSON.stringify(redactValue(info.details, token))}\n`,
      );
    }
    return 1;
  }
}

if (import.meta.main) {
  const exitCode = await main(Bun.argv.slice(2));
  process.exitCode = exitCode;
}
