/** commander 的公共选项与投递选项；仅负责注册，不读取凭据。 */
import type { Command } from 'commander';

export function addGlobalOptions(command: Command): Command {
  // --env-file 在 commander 解析前消费；这里登记以便所有帮助页可见。
  return command
    .option('--env-file <path>', '必填凭据来源：加载该 Agent 自己的 env 文件（POSIX 需 chmod 600，不执行 shell）')
    .option('--url <url>', 'MCP 服务地址；也可用 AGENTNET_URL（可写 /mcp 或站点根址）')
    .option('--token <token>', '显式 Bearer 凭据（优先于 env 文件；不要写进脚本或日志）')
    .option('--token-file <path>', '显式 token 文件；只读首行，POSIX 下权限必须是 600')
    .option('--expect-actor <actor_id>', '显式身份（register 不需要）：连接后先调用 network_me 核对；也可在 env 文件内设置 AGENTNET_EXPECT_ACTOR。本地-only monitor 接受但不校验')
    .option('--json', '输出完整 JSON；monitor 时为每行一个 JSON 事件；错误输出结构化 JSON 到 stderr');
}

export function deliveryOptions(command: Command, extra: 'none' | 'report' | 'complete' | 'fail' | 'retry' | 'cancel'): Command {
  command
    .argument('[delivery-id]', '投递 id；也可用 --delivery')
    .option('--delivery <id>', '投递 id')
    .option('--delivery-id <id>', '投递 id（别名）')
    .option('--request-id <id>', '幂等 request_id');
  if (extra === 'report') {
    command
      .option('--attempt <n>', '投递 attempt')
      .option('--claim-id <id>', 'claim_id')
      .option('--status <text>', '阶段进度');
  }
  if (extra === 'complete') {
    command
      .option('--attempt <n>', '投递 attempt')
      .option('--claim-id <id>', 'claim_id')
      .option('--body <text>', '完成时的最终正文；传 - 从 stdin 读取')
      .option('--client-message-id <id>', '客户端消息 id');
  }
  if (extra === 'fail') {
    command
      .option('--attempt <n>', '投递 attempt')
      .option('--claim-id <id>', 'claim_id')
      .option('--error <text>', '失败原因');
  }
  if (extra === 'retry') command.option('--expected-attempt <n>', '期望的 attempt');
  if (extra === 'cancel') command.option('--reason <text>', '取消原因');
  return addGlobalOptions(command);
}

export function addInvokeOptions(command: Command): Command {
  return command
    .option('--invoke <ids>', '显式派活 actor_id，逗号分隔；空串表示 []')
    .option('--no-invoke', '显式关闭派活')
    .option('--mention <ids>', '提醒 human actor_id，逗号分隔')
    .option('--mentions <ids>', '提醒 human actor_id（别名）');
}
