import { roomBoardCommitSchema, roomBoardCommitResultSchema, roomBoardGetSchema, roomBoardResultSchema } from '../contracts/room-board';
import { z } from 'zod';
import { roomBoardCommit, roomBoardGet, roomBoardContext } from '../domain/room-board';
import type { Principal } from '../domain/principal';
import type { Env } from '../env';
import type { RegistrationServer } from './registration';
import { register } from './tool-registration';

export function registerRoomBoardRead(server: RegistrationServer, env: Env, principal: Principal) {
  register(server, 'network_room_board_get', '读取群看板，仅 active 群成员可读；不足 10 条消息返回空态，direct 不适用。所有成员只读，来源失权的卡片不返回。people 为来源消息发送者去重后的当前群成员，每人附带其在该事项中最新可见来源消息 latest_source（message_id/preview）。',
    roomBoardGetSchema, roomBoardResultSchema, (input) => roomBoardGet(env.DB, principal, input.room_id), { readOnlyHint: true }, { safeErrors: true });
}
export function registerRoomBoardCommit(server: RegistrationServer, env: Env, principal: Principal) {
  register(server, 'network_room_board_context', '秘书服务专用：按当前 attempt_ref 读取来源群的看板、版本与近期可见消息；不得将个人来源写入群看板。',
    roomBoardGetSchema.extend({ attempt_ref: z.string().min(1).max(128) }),
    roomBoardResultSchema.extend({ messages: z.array(z.object({ message_id: z.string(), body: z.string(), created_seq: z.number() })) }),
    (input) => roomBoardContext(env.DB, principal, input.room_id, input.attempt_ref), { readOnlyHint: true }, { safeErrors: true });
  register(server, 'network_room_board_commit', '秘书服务专用：以独立房间作业 attempt_ref 创建/更新群卡并完成该 job，无事项可提交 items: []。来源必须是当前群成员可见且在冻结窗口内的有效消息。todos 增量合并，progress 服务端计算；更新需 expected_version；request_id 幂等。不依赖或修改个人 Focus。',
    roomBoardCommitSchema, roomBoardCommitResultSchema, (input) => roomBoardCommit(env.DB, principal, input), undefined, { safeErrors: true });
}
