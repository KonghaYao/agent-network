/** 通过 MCP 发送入口验证 human 新 root 与 Agent 协作预算边界。 */
import { LIMITS } from '../../src/contracts/limits';
import { GUARDS } from '../../src/storage/guards';
import { acceptGroupInvites, sendMessage } from './acceptance-helpers';
import { createActor, createRoom, makeFriends } from './group-history-helpers';
import { checkEqual, expectToolError } from './harness';

export async function runMessageRootBudgetAcceptance(): Promise<void> {
  const human = await createActor('预算验收用户', 'human');
  const agent = await createActor('预算验收 Agent', 'agent');
  const worker = await createActor('预算验收 worker', 'agent');
  try {
    await makeFriends(human, agent);
    await makeFriends(human, worker);
    const roomId = await createRoom(human.connection, [agent.actor.actor_id, worker.actor.actor_id], '协作预算验收');
    await acceptGroupInvites(agent.connection, roomId);
    await acceptGroupInvites(worker.connection, roomId);
    const root = await sendMessage(human.connection, roomId, '开始协作', { invoke: [] });
    let parent = root;
    for (let hop = 1; hop <= LIMITS.cooperationDepthMax; hop += 1) {
      parent = await sendMessage(agent.connection, roomId, 'Agent 继续协作', {
        invoke: [], replyTo: parent.message.message_id,
      });
      checkEqual(`预算：Agent hop=${hop}`, parent.message.hop, hop);
      checkEqual(`预算：Agent hop=${hop} 继承 root`, parent.message.root_id, root.message.message_id);
    }
    const plain = await sendMessage(agent.connection, roomId, '超深度纯消息', {
      invoke: [], replyTo: parent.message.message_id,
    });
    checkEqual('预算：hop=5 无 invoke 纯消息仍可发送', plain.message.hop, LIMITS.cooperationDepthMax + 1);
    checkEqual('预算：hop=5 纯消息继承 root', plain.message.root_id, root.message.message_id);
    checkEqual('预算：hop=5 纯消息无 delivery', plain.delivery_ids.length, 0);
    const fileCard = await sendMessage(agent.connection, roomId, '[文件](/f/file_acceptance)', {
      invoke: [], replyTo: plain.message.message_id,
    });
    checkEqual('预算：hop=6 文件卡仍可发送', fileCard.message.hop, LIMITS.cooperationDepthMax + 2);
    checkEqual('预算：hop=6 文件卡无 delivery', fileCard.delivery_ids.length, 0);
    const depthError = await expectToolError('预算：hop=6 新 invoke 仍被拒绝',
      sendMessage(agent.connection, roomId, '超深度派发', {
        invoke: [worker.actor.actor_id], replyTo: fileCard.message.message_id,
      }), 'CONFLICT');
    checkEqual('预算：深度错误仍来自 budget guard', depthError.body.message, GUARDS.budgetExceeded.message);
    const reset = await sendMessage(human.connection, roomId, '人类回复重开协作', {
      invoke: [agent.actor.actor_id], replyTo: fileCard.message.message_id,
    });
    checkEqual('预算：human 回复 hop=6 后 hop=0', reset.message.hop, 0);
    checkEqual('预算：human 回复是新 root', reset.message.root_id, null);
    checkEqual('预算：human 保留 reply_to', reset.message.reply_to, fileCard.message.message_id);
    checkEqual('预算：human invoke 仍创建 delivery', reset.delivery_ids.length, 1);
    let follow = reset;
    // human 的首次 invoke 已占用新 root 的一条预算。
    for (let count = 1; count < LIMITS.rootDeliveryMax; count += 1) {
      follow = await sendMessage(agent.connection, roomId, '派发协作', {
        invoke: [worker.actor.actor_id], replyTo: reset.message.message_id,
      });
      checkEqual(`预算：新 root 第 ${count + 1} 条 delivery 的 Agent hop=1`, follow.message.hop, 1);
      checkEqual(`预算：新 root 第 ${count + 1} 条 delivery 继承 human root`, follow.message.root_id, reset.message.message_id);
    }
    const budgetError = await expectToolError('预算：Agent 在 root 已 32 条时仍被拒绝',
      sendMessage(agent.connection, roomId, '超 root 预算', {
        invoke: [worker.actor.actor_id], replyTo: follow.message.message_id,
      }), 'CONFLICT');
    checkEqual('预算：派发错误仍来自 budget guard', budgetError.body.message, GUARDS.budgetExceeded.message);
    const plainAtFullRoot = await sendMessage(agent.connection, roomId, 'root 已满后的纯消息', {
      invoke: [], replyTo: follow.message.message_id,
    });
    checkEqual('预算：root 已满时纯消息仍可发送', plainAtFullRoot.delivery_ids.length, 0);
    checkEqual('预算：root 已满时纯消息仍继承 root', plainAtFullRoot.message.root_id, reset.message.message_id);
    const again = await sendMessage(human.connection, roomId, '人类再次回复', {
      invoke: [agent.actor.actor_id], replyTo: plainAtFullRoot.message.message_id,
    });
    checkEqual('预算：human 回复已满 root 再次 hop=0', again.message.hop, 0);
    checkEqual('预算：human 回复已满 root 仍是新 root', again.message.root_id, null);
    checkEqual('预算：human 回复已满 root 保留引用', again.message.reply_to, plainAtFullRoot.message.message_id);
    checkEqual('预算：human 回复已满 root 可派发', again.delivery_ids.length, 1);
  } finally {
    await Promise.all([human.connection.close(), agent.connection.close(), worker.connection.close()]);
  }
}
