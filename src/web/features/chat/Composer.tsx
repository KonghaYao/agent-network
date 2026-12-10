import { Tooltip } from '../../app/lenso-tooltip';
import { Button, Menu } from '../../app/lenso-controls';
import * as Ariakit from '@ariakit/react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react';

import { LIMITS } from '../../../contracts/limits';
import {
  appendMention,
  composeMessageBody,
  messageBodyBytes,
  type InvitableAgent,
  type MentionSelection,
  type MentionSuggestion,
  type MentionTarget,
  type RoomMember,
  type RoomView,
} from '../../lib/chat';
import {
  bindFileToRoom,
  uploadFileToDrive,
} from '../../lib/files';
import type { RoomFileItem } from '../../lib/files-ui';
import { callTool } from '../../lib/mcp-client';
import type { WebIdentity } from '../../lib/identity';
import { composerUpdateBusy, setUpdateBusy } from '../../pwa/update-busy';
import {
  defaultSnapshotStorage,
  getUpdateTabId,
  readUpdateSnapshot,
  removeUpdateSnapshot,
} from '../../pwa/update-snapshot';
import {
  registerUpdateDraftProvider,
  requestSafeUpdate,
  useUpdateState,
  useUpdateWriteBlocked,
} from '../../pwa/update-store';
import {
  findMentionQuery,
  insertMention,
  invitableCandidates,
  mentionCandidates,
  mentionSuggestionMembers,
  pruneSelections,
  upsertSelection,
  type MentionQuery,
} from '../../lib/mentions';
import type { SendOutcome } from '../../hooks/useSendQueue';
import { confirmDialog } from '../overlays/confirm';
import { ComposerFileChip, type ComposerFile } from './ComposerFileChip';
import { loadDrawboard } from './composer-drawboard';
import { draftKey } from '../../lib/drafts';

const MAX_TEXTAREA_HEIGHT = 96;

export interface ComposerSendInput {
  text: string;
  urls: string[];
  selections: MentionSelection[];
}

/** 引用目标；群聊回复 Agent 时由页面预先解析出自动 @ 成员。 */
export interface ComposerReply {
  messageId: string;
  label: string;
  mention: MentionSelection | null;
}

/** 撤回消息的原文恢复请求；actorId 防止切号后把旧身份正文带进新输入框。 */
export interface ComposerRestoreDraft {
  actorId: string;
  messageId: string;
  body: string;
}

interface ComposerProps {
  room: RoomView;
  members: Map<string, RoomMember>;
  /** 当前查看者的“常 @ 的人”；旧服务端缺失时按空数组处理。 */
  mentionSuggestions: readonly MentionSuggestion[];
  /** 可拉入本群的 Agent；旧服务端缺失时按空数组处理。 */
  invitableAgents: readonly InvitableAgent[];
  identity: WebIdentity;
  token: string;
  reply: ComposerReply | null;
  /** 撤回后重新编辑：填入原文但不发送。 */
  restoreDraft: ComposerRestoreDraft | null;
  /** 恢复请求已处理；applied=false 表示用户取消或身份不匹配。 */
  onRestoreApplied: (messageId: string, applied: boolean) => void;
  sending: boolean;
  onCancelReply: () => void;
  onSend: (input: ComposerSendInput) => Promise<SendOutcome>;
  onStatus: (message: string) => void;
  onOpenFile: (item: RoomFileItem) => void;
  /**
   * 聊天区 dropzone 的唯一上传入口。Composer 挂载时注册 `addFiles`，
   * 卸载时注销；拖拽事件由 ChatPage 的 `#chat-body` 统一接收，避免双处理。
   */
  registerFileDrop: (handler: ((files: File[]) => void) | null) => void;
}

function readDraft(key: string): string {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function saveDraft(key: string, text: string): void {
  try {
    if (text) localStorage.setItem(key, text);
    else localStorage.removeItem(key);
  } catch {
    // 隐私模式只影响草稿记忆。
  }
}

/**
 * 输入区：IME、1–4 行自适应、@ 提及、附件上传与拖放。
 *
 * - 提及用 Ariakit Combobox，textarea 不替换；组合输入期间不打开候选；
 * - 附件仍走 XHR 上传进度与 `network_room_file_bind`；
 * - 拖拽由 ChatPage 的聊天区 dropzone 统一接管，这里只注册上传回调；
 *   粘贴、画板与点击上传仍在本组件内完成。
 */
export function Composer({
  room,
  members,
  mentionSuggestions,
  invitableAgents,
  identity,
  token,
  reply,
  restoreDraft,
  onRestoreApplied,
  sending,
  onCancelReply,
  onSend,
  onStatus,
  onOpenFile,
  registerFileDrop,
}: ComposerProps) {
  const key = draftKey(identity.actor_id, room.room_id);
  const [text, setText] = useState(() => readDraft(key));
  const [files, setFiles] = useState<ComposerFile[]>([]);
  const [selections, setSelections] = useState<MentionSelection[]>([]);
  const [mention, setMention] = useState<MentionQuery | null>(null);
  const [localSending, setLocalSending] = useState(false);
  const [composing, setComposing] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [drawboardLoading, setDrawboardLoading] = useState(false);
  const [drawboardOpen, setDrawboardOpen] = useState(false);
  const [drawboardError, setDrawboardError] = useState(false);
  const [restoreTick, setRestoreTick] = useState(0);
  const writeBlocked = useUpdateWriteBlocked();
  const updateState = useUpdateState();
  const updateAvailable =
    updateState.phase === 'available' || updateState.phase === 'incompatible';
  const online = typeof navigator === 'undefined' || navigator.onLine !== false;
  const drawboardOpening = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const textRef = useRef(text);
  const pendingCaretRef = useRef<number | null>(null);
  const autoCaretRef = useRef(false);
  const handledReplyRef = useRef<ComposerReply | null>(null);
  const handledRestoreRef = useRef<ComposerRestoreDraft | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composingRef = useRef(false);
  const compositionEndedAtRef = useRef(0);
  const suppressEnterRef = useRef(false);
  const sendingRef = useRef(false);
  const mountedRef = useRef(true);
  const restoredKeyRef = useRef<string | null>(null);
  const restoredSelectionRef = useRef<{ start: number; end: number } | null>(null);
  const selectionRef = useRef({ start: 0, end: 0 });

  const rememberSelection = (element: HTMLTextAreaElement): void => {
    selectionRef.current = {
      start: element.selectionStart ?? 0,
      end: element.selectionEnd ?? 0,
    };
  };

  // 与旧实现一致：上下键在候选间循环，末项继续向下回到首项。
  const combobox = Ariakit.useComboboxStore({
    defaultOpen: false,
    focusLoop: true,
    compositeElementInFocusOrder: false,
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 记录最近一次有效光标/选区；点击更新按钮后 textarea 失焦仍能写入快照。
  useEffect(() => {
    const onSelectionChange = (): void => {
      const element = textareaRef.current;
      if (element && document.activeElement === element) rememberSelection(element);
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => document.removeEventListener('selectionchange', onSelectionChange);
  }, []);

  useEffect(() => {
    setText(readDraft(key));
    setFiles([]);
    setSelections([]);
    setMention(null);
  }, [key]);

  /*
   * 显式更新后的一次性快照恢复。Composer 只在身份与房间读取成功后挂载，
   * 因此这里已经完成账号与房间访问核验；key 同时校验 actor/room/tab。
   */
  useEffect(() => {
    if (restoredKeyRef.current === key) return;
    restoredKeyRef.current = key;
    const storage = defaultSnapshotStorage();
    const tabId = getUpdateTabId(storage);
    const snapshot = readUpdateSnapshot({
      storage,
      tabId,
      actorId: identity.actor_id,
      roomId: room.room_id,
    });
    if (!snapshot) return;
    setText(snapshot.text);
    restoredSelectionRef.current = {
      start: Math.min(snapshot.selectionStart, snapshot.text.length),
      end: Math.min(snapshot.selectionEnd, snapshot.text.length),
    };
    setRestoreTick((value) => value + 1);
    removeUpdateSnapshot({
      storage,
      tabId,
      actorId: identity.actor_id,
      roomId: room.room_id,
    });
  }, [identity.actor_id, key, room.room_id]);

  useEffect(
    () =>
      registerUpdateDraftProvider(() => {
        const value = textRef.current;
        const element = textareaRef.current;
        const focused = element !== null && document.activeElement === element;
        return {
          actorId: identity.actor_id,
          roomId: room.room_id,
          text: value,
          selectionStart: focused
            ? (element.selectionStart ?? value.length)
            : selectionRef.current.start,
          selectionEnd: focused
            ? (element.selectionEnd ?? value.length)
            : selectionRef.current.end,
        };
      }),
    [identity.actor_id, room.room_id],
  );

  useEffect(() => {
    textRef.current = text;
  }, [text]);

  /*
   * 群聊回复 Agent 时把 `@名字 ` 补进输入框，用户仍可编辑或删除。
   * 只在每次点击引用（新的 reply 对象）时处理一次：删除后不会被重新补回；
   * 正文已有该 token 时不重复插入，但仍然登记选择，让发送计划显式 invoke。
   */
  useEffect(() => {
    if (!reply || handledReplyRef.current === reply) return;
    handledReplyRef.current = reply;
    const mention = reply.mention;
    if (room.kind !== 'group' || identity.kind !== 'human') return;
    if (!mention || mention.actor_id === identity.actor_id) return;
    setSelections((previous) => upsertSelection(previous, mention));
    const next = appendMention(textRef.current, mention.name);
    if (next === textRef.current) return;
    autoCaretRef.current = true;
    setText(next);
  }, [identity.actor_id, identity.kind, reply, room.kind]);

  /*
   * 撤回后重新编辑：把本机留存的原文放回输入框，不自动发送。
   * 同一请求对象只处理一次；已有非空内容时用现有确认弹窗询问替换，
   * 取消则保持输入不变，也不移除缓存，用户之后还能再次进入。
   */
  useEffect(() => {
    if (!restoreDraft || handledRestoreRef.current === restoreDraft) return;
    handledRestoreRef.current = restoreDraft;
    if (restoreDraft.actorId !== identity.actor_id) {
      onRestoreApplied(restoreDraft.messageId, false);
      return;
    }
    void (async () => {
      const current = textareaRef.current?.value ?? textRef.current;
      if (current.trim()) {
        const confirmed = await confirmDialog({
          title: '重新编辑',
          message: '用撤回的消息替换当前输入？',
          confirmText: '替换',
        });
        if (!confirmed || !mountedRef.current) {
          if (mountedRef.current) onRestoreApplied(restoreDraft.messageId, false);
          return;
        }
      }
      if (!mountedRef.current) return;
      setSelections([]);
      setMention(null);
      combobox.hide();
      if ((textareaRef.current?.value ?? textRef.current) === restoreDraft.body) {
        const element = textareaRef.current;
        element?.focus();
        const end = element?.value.length ?? 0;
        element?.setSelectionRange(end, end);
      } else {
        autoCaretRef.current = true;
        setText(restoreDraft.body);
      }
      onRestoreApplied(restoreDraft.messageId, true);
    })();
  }, [combobox, identity.actor_id, onRestoreApplied, restoreDraft]);

  useEffect(() => {
    saveDraft(key, text);
  }, [key, text]);

  // 插入提及后必须在本帧内把光标放到尾随空格之后；rAF 会晚于快速键入。
  useLayoutEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    if (autoCaretRef.current) {
      autoCaretRef.current = false;
      element.focus();
      const end = element.value.length;
      element.setSelectionRange(end, end);
      return;
    }
    const restored = restoredSelectionRef.current;
    if (restored) {
      restoredSelectionRef.current = null;
      element.setSelectionRange(restored.start, restored.end);
    }
    const caret = pendingCaretRef.current;
    if (caret === null) return;
    element.focus();
    element.setSelectionRange(caret, caret);
    pendingCaretRef.current = null;
  }, [text, restoreTick]);

  useEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = 'auto';
    const height = Math.min(element.scrollHeight, MAX_TEXTAREA_HEIGHT);
    element.style.height = `${height}px`;
    element.style.overflowY = element.scrollHeight > MAX_TEXTAREA_HEIGHT ? 'auto' : 'hidden';
  }, [text]);

  const comboboxOpen = Ariakit.useStoreState(combobox, 'open');
  const wasOpenRef = useRef(false);
  useEffect(() => {
    // 点击外部/焦点离开时 Ariakit 会自行关闭；同步清掉触发查询，避免
    // `hidden={mention === null}` 把已经关闭的浮层重新显示出来。
    if (wasOpenRef.current && !comboboxOpen) setMention(null);
    wasOpenRef.current = comboboxOpen;
  }, [comboboxOpen]);

  // 候选列表由 Ariakit 管 open/active id；这里只同步触发查询。
  useEffect(() => {
    if (mention) {
      combobox.setInputValue(mention.query);
      combobox.setOpen(true);
    } else {
      combobox.setOpen(false);
    }
  }, [combobox, mention]);

  const frequentMentions = useMemo(
    () =>
      mention
        ? mentionSuggestionMembers(
            members,
            mentionSuggestions,
            identity.actor_id,
            mention.query,
          )
        : [],
    [mention, members, mentionSuggestions, identity.actor_id],
  );
  const candidates = useMemo(() => {
    if (!mention) return [];
    const excluded = new Set(frequentMentions.map((item) => item.member.actor_id));
    return mentionCandidates(members, identity.actor_id, mention.query, undefined, excluded);
  }, [mention, members, identity.actor_id, frequentMentions]);
  const invitableMatches = useMemo(() => {
    if (!mention) return [];
    const excluded = new Set([
      ...frequentMentions.map((item) => item.member.actor_id),
      ...candidates.map((member) => member.actor_id),
    ]);
    return invitableCandidates(
      invitableAgents,
      mention.query,
      LIMITS.invitableAgentsMax,
      excluded,
    );
  }, [mention, invitableAgents, frequentMentions, candidates]);
  const invitableById = useMemo(
    () => new Map(invitableAgents.map((agent) => [agent.actor_id, agent])),
    [invitableAgents],
  );
  const noMentionMatches =
    mention !== null &&
    candidates.length === 0 &&
    frequentMentions.length === 0 &&
    invitableMatches.length === 0;

  const uploading = files.some((file) => file.status === 'uploading');
  const busy = sending || localSending;
  const readyFiles = files.filter((file) => file.status === 'ready' && file.publicUrl);
  const canSend =
    !busy &&
    !uploading &&
    !room.read_only &&
    !writeBlocked &&
    (text.trim().length > 0 || readyFiles.length > 0);
  const updateBusyLabel = composerUpdateBusy({
    composing,
    selections: selections.length,
    reply: Boolean(reply),
    files,
    sending: busy,
    drawboardLoading,
    drawboardOpen,
  }).join('；');

  useEffect(() => {
    setUpdateBusy('composer', updateBusyLabel || null);
    return () => setUpdateBusy('composer', null);
  }, [updateBusyLabel]);

  const refreshMention = useCallback(
    (value: string, caret: number) => {
      if (room.kind !== 'group') {
        setMention(null);
        return;
      }
      setMention(findMentionQuery(value, caret));
    },
    [room.kind],
  );

  const pickMention = (target: MentionTarget) => {
    if (!mention) return;
    const insertion = insertMention(text, mention, target);
    /*
     * Ariakit 可能在同一次 Enter 事件里先完成选择，再轮到我们的 keydown；
     * 如果此时 mention 已变成 null，就会把“选择”当成“发送”。用一次性
     * 标记挡住同一事件里的 Enter，宏任务结束后自动失效，不影响下一次。
     */
    suppressEnterRef.current = true;
    pendingCaretRef.current = insertion.caret;
    setText(insertion.text);
    setSelections((previous) => upsertSelection(previous, insertion.selection));
    setMention(null);
    combobox.setInputValue('');
    combobox.hide();
  };

  const updateFile = (fileKey: string, patch: Partial<ComposerFile>) => {
    setFiles((previous) =>
      previous.map((file) => (file.key === fileKey ? { ...file, ...patch } : file)),
    );
  };

  const addFiles = useCallback(
    (fileList: FileList | File[]) => {
      if (writeBlocked) {
        onStatus('当前页面与服务器版本不兼容，请先更新后再添加附件。');
        return;
      }
      const incoming = Array.from(fileList);
      for (const file of incoming) {
        const fileKey = `cf_${crypto.randomUUID()}`;
        const entry: ComposerFile = {
          key: fileKey,
          name: file.name,
          size: file.size,
          mime: file.type,
          status: 'uploading',
          percent: 0,
          phase: 'upload',
          fileId: null,
          publicUrl: null,
          previewUrl: null,
          downloadUrl: null,
          error: '',
        };
        setFiles((previous) => [...previous, entry]);
        void (async () => {
          try {
            const uploaded = await uploadFileToDrive(file, token, (percent) => {
              if (mountedRef.current) updateFile(fileKey, { percent });
            });
            if (mountedRef.current) updateFile(fileKey, { percent: 100, phase: 'join' });
            const bound = await bindFileToRoom(room.room_id, uploaded.file_id, token);
            if (!mountedRef.current) return;
            updateFile(fileKey, {
              status: 'ready',
              percent: 100,
              fileId: bound.file_id,
              publicUrl: bound.public_url,
              previewUrl: bound.preview_url ?? null,
              downloadUrl: bound.download_url ?? null,
              mime: bound.mime_type || file.type,
            });
          } catch (error) {
            if (!mountedRef.current) return;
            const message = (error as Error).message || '上传失败';
            updateFile(fileKey, { status: 'failed', error: message });
            onStatus(`上传「${file.name}」失败：${message}`);
          }
        })();
      }
    },
    [onStatus, room.room_id, token, writeBlocked],
  );

  useEffect(() => {
    registerFileDrop(addFiles);
    return () => registerFileDrop(null);
  }, [addFiles, registerFileDrop]);

  const openDrawboard = useCallback(
    async (forceRetry = false) => {
      if (room.read_only) {
        onStatus('群已解散，当前为只读归档，不能使用画板。');
        return;
      }
      if (writeBlocked) {
        onStatus('当前页面与服务器版本不兼容，请先更新后再使用画板。');
        return;
      }
      if (drawboardOpening.current) return;
      drawboardOpening.current = true;
      setDrawboardError(false);
      setDrawboardLoading(true);
      try {
        const module = await loadDrawboard(forceRetry);
        if (!mountedRef.current) return;
        setDrawboardLoading(false);
        setDrawboardOpen(true);
        module.openDrawboard({
          onInsert: (file) => addFiles([file]),
          onClose: () => setDrawboardOpen(false),
        });
      } catch {
        if (!mountedRef.current) return;
        setDrawboardLoading(false);
        setDrawboardOpen(false);
        setDrawboardError(true);
      } finally {
        drawboardOpening.current = false;
      }
    },
    [addFiles, onStatus, room.read_only, writeBlocked],
  );

  useEffect(() => {
    if (!drawboardError) return undefined;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setDrawboardError(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [drawboardError]);

  const removeFile = async (file: ComposerFile) => {
    if (writeBlocked) {
      onStatus('当前页面与服务器版本不兼容，请先更新后再删除附件。');
      return;
    }
    if (file.status === 'ready' && file.fileId) {
      try {
        await callTool(
          'network_room_file_delete',
          {
            request_id: `file_chip_delete_${crypto.randomUUID().replaceAll('-', '')}`,
            room_id: room.room_id,
            file_id: file.fileId,
          },
          { token },
        );
      } catch (error) {
        onStatus(`删除「${file.name}」失败：${(error as Error).message}`);
        return;
      }
    }
    setFiles((previous) => previous.filter((entry) => entry.key !== file.key));
  };

  const submit = async () => {
    if (sendingRef.current) return;
    if (writeBlocked) {
      onStatus('当前页面与服务器版本不兼容，请先更新后再发送。');
      return;
    }
    if (!canSend) return;
    if (text.trim().length === 0 && readyFiles.length === 0) return;
    const urls = readyFiles.map((file) => file.publicUrl!).filter(Boolean);
    const body = composeMessageBody(text, urls);
    if (body.length === 0) return;
    if (messageBodyBytes(body) > LIMITS.messageBodyBytes) {
      onStatus('消息过长，请缩短后再发送');
      return;
    }
    const sentKeys = new Set(readyFiles.map((file) => file.key));
    sendingRef.current = true;
    setLocalSending(true);
    try {
      const result = await onSend({ text: text.trim(), urls, selections });
      if (!result.ok) {
        onStatus(result.error || '发送失败');
        return;
      }
      setText('');
      setSelections([]);
      setMention(null);
      setFiles((previous) => previous.filter((file) => !sentKeys.has(file.key)));
      saveDraft(key, '');
    } finally {
      sendingRef.current = false;
      setLocalSending(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // 非 Enter 的按键说明已离开选择动作，清掉一次性标记。
    if (event.key !== 'Enter') suppressEnterRef.current = false;
    if (event.key === 'Enter' && suppressEnterRef.current) {
      event.preventDefault();
      return;
    }
    const native = event.nativeEvent;
    const composing = composingRef.current || native.isComposing || native.keyCode === 229;
    if (composing) return;
    if (event.key === 'Enter' && Date.now() - compositionEndedAtRef.current < 80) {
      event.preventDefault();
      return;
    }
    if (mention) {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMention(null);
        combobox.hide();
        return;
      }
      // 方向键与 Enter 交给 Ariakit 选择候选；不要在打开候选时发送。
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter') return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submit();
    }
  };

  const onChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const value = event.target.value;
    rememberSelection(event.target);
    setText(value);
    setSelections((previous) => pruneSelections(previous, value, members, invitableById));
    const caret = event.target.selectionStart ?? value.length;
    if (!composingRef.current) refreshMention(value, caret);
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = Array.from(event.clipboardData.files ?? []);
    if (pasted.length === 0) return;
    event.preventDefault();
    addFiles(pasted);
  };

  return (
    <>
      <Ariakit.ComboboxPopover
        store={combobox}
        id="mention-picker"
        className="mention-picker spa-floating"
        aria-label="选择要 @ 的成员或可拉入的 Agent"
        hidden={mention === null}
        unmountOnHide
        fitViewport
        getAnchorRect={() => textareaRef.current?.getBoundingClientRect() ?? null}
      >
        {noMentionMatches ? (
          <p className="list-hint">
            {mention?.query ? '没有匹配的成员或 Agent' : '房间还没有其他成员'}
          </p>
        ) : null}
        {frequentMentions.length > 0 ? (
          <div
            className="mention-group"
            role="group"
            aria-label="常 @ 的人"
            data-mention-section="frequent"
          >
            <p className="mention-group-title" aria-hidden="true">
              常 @ 的人
            </p>
            {frequentMentions.map(({ member }) => (
              <Ariakit.ComboboxItem
                key={`frequent-${member.actor_id}`}
                className="mention-item"
                value={member.name}
                id={`mention-option-${member.actor_id.replace(/[^a-zA-Z0-9_-]/gu, '-')}`}
                data-actor-id={member.actor_id}
                data-frequent="true"
                focusOnHover
                onClick={() => pickMention(member)}
              >
                <span>{member.name}</span>
              </Ariakit.ComboboxItem>
            ))}
          </div>
        ) : null}
        {candidates.length > 0 ? (
          <div
            className="mention-group"
            role="group"
            aria-label="群成员"
            data-mention-section="all"
          >
            <p className="mention-group-title" aria-hidden="true">
              群成员
            </p>
            {candidates.map((member) => (
              <Ariakit.ComboboxItem
                key={member.actor_id}
                className="mention-item"
                value={member.name}
                id={`mention-option-${member.actor_id.replace(/[^a-zA-Z0-9_-]/gu, '-')}`}
                data-actor-id={member.actor_id}
                focusOnHover
                onClick={() => pickMention(member)}
              >
                <span>{member.name}</span>
                <span className="mention-kind">{member.kind === 'agent' ? 'Agent' : '人'}</span>
              </Ariakit.ComboboxItem>
            ))}
          </div>
        ) : null}
        {invitableMatches.length > 0 ? (
          <div
            className="mention-group"
            role="group"
            aria-label="可拉入的 Agent"
            data-mention-section="invitable"
          >
            <p className="mention-group-title" aria-hidden="true">
              可拉入的 Agent
            </p>
            {invitableMatches.map((agent) => (
              <Ariakit.ComboboxItem
                key={agent.actor_id}
                className="mention-item"
                value={agent.name}
                id={`mention-option-${agent.actor_id.replace(/[^a-zA-Z0-9_-]/gu, '-')}`}
                data-actor-id={agent.actor_id}
                data-invitable="true"
                focusOnHover
                onClick={() => pickMention(agent)}
              >
                <span>{agent.name}</span>
                <span className="mention-hint">不在群内，将自动拉入</span>
              </Ariakit.ComboboxItem>
            ))}
          </div>
        ) : null}
      </Ariakit.ComboboxPopover>
      <form
        id="composer"
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Menu
          id="attach-menu"
          label="添加附件"
          className="attach-menu"
          itemClassName="attach-menu-item"
          open={attachOpen}
          onOpenChange={setAttachOpen}
          sideOffset={6}
          align="start"
          trigger={
            <Tooltip as={Button}
              className="attach-btn"
              variant="bordered"
              size="md"
              id="attach-file"
              type="button"
              aria-label="添加附件"
              aria-haspopup="menu"
              aria-controls="attach-menu"
              hint="添加附件"
              disabled={room.read_only || writeBlocked}
            >
              +
            </Tooltip>
          }
          items={[
            {
              id: 'attach-menu-file',
              label: '上传文件',
              disabled: writeBlocked,
              onSelect: () => fileInputRef.current?.click(),
            },
            {
              id: 'attach-menu-draw',
              label: '画板',
              disabled: writeBlocked,
              onSelect: () => void openDrawboard(),
            },
          ]}
        />
        <input
          id="composer-file-input"
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            if (event.target.files) addFiles(event.target.files);
            event.target.value = '';
          }}
        />
        <div className="composer-main">
          {writeBlocked ? (
            <p className="composer-update-block" role="status">
              当前页面与服务器版本不兼容；请先更新后再发送或上传。
            </p>
          ) : null}
          {reply ? (
            <div id="composer-reply" className="composer-reply">
              <span>引用 {reply.label}</span>
              <Button
                type="button"
                variant="borderless"
                size="sm"
                isIconOnly
                aria-label="取消引用"
                onClick={onCancelReply}
              >
                ×
              </Button>
            </div>
          ) : null}
          <div
            id="composer-files"
            className="composer-files"
            role="list"
            aria-label="待发送文件"
            hidden={files.length === 0}
          >
            {files.map((file) => (
              <ComposerFileChip
                key={file.key}
                file={file}
                onOpenFile={onOpenFile}
                onRemove={() => void removeFile(file)}
                removeDisabled={file.status === 'uploading'}
              />
            ))}
          </div>
          <Ariakit.Combobox
            store={combobox}
            value={text}
            setValueOnChange={false}
            showOnChange={false}
            showOnKeyPress={false}
            showOnClick={false}
            autoSelect
            render={
              <textarea
                id="body"
                ref={textareaRef}
                rows={1}
                maxLength={LIMITS.messageBodyBytes}
                placeholder="输入消息…"
                aria-label="消息正文"
                aria-controls="mention-picker"
                onChange={onChange}
                onKeyDown={onKeyDown}
                onPaste={onPaste}
                onSelect={(event) => rememberSelection(event.currentTarget)}
                onKeyUp={(event) => {
                  rememberSelection(event.currentTarget);
                  // Esc 已显式关闭候选，keyup 不能再按正文重新打开。
                  if (event.key === 'Escape') return;
                  if (event.key === 'Enter' && suppressEnterRef.current) {
                    suppressEnterRef.current = false;
                    return;
                  }
                  if (composingRef.current) return;
                  const caret = event.currentTarget.selectionStart ?? text.length;
                  refreshMention(event.currentTarget.value, caret);
                }}
                onClick={(event) => {
                  rememberSelection(event.currentTarget);
                  if (composingRef.current) return;
                  refreshMention(
                    event.currentTarget.value,
                    event.currentTarget.selectionStart ?? text.length,
                  );
                }}
                onCompositionStart={() => {
                  composingRef.current = true;
                  setComposing(true);
                }}
                onCompositionEnd={(event) => {
                  composingRef.current = false;
                  setComposing(false);
                  compositionEndedAtRef.current = Date.now();
                  const element = event.currentTarget;
                  refreshMention(element.value, element.selectionStart ?? element.value.length);
                }}
              />
            }
          />
        </div>
        <Button
          className="send-btn primary"
          variant="prominent"
          size="md"
          id="send"
          type="submit"
          disabled={!canSend}
        >
          发送
        </Button>
      </form>
      {drawboardLoading ? (
        <div
          className="spa-drawboard-fallback"
          data-drawboard-fallback="loading"
          role="dialog"
          aria-label="画板加载中"
          aria-modal="true"
        >
          <div className="drawboard-fallback-card">
            <p className="drawboard-fallback-title">正在加载画板…</p>
            <p className="drawboard-fallback-text">首次打开需要加载绘图组件。</p>
          </div>
        </div>
      ) : null}
      {drawboardError ? (
        <div
          className="spa-drawboard-fallback"
          data-drawboard-fallback="error"
          role="dialog"
          aria-label="画板加载失败"
          aria-modal="true"
        >
          <div className="drawboard-fallback-card">
            <p className="drawboard-fallback-title">画板加载失败</p>
            <p className="drawboard-fallback-text">无法加载绘图组件，请检查网络后重试。</p>
            <div className="drawboard-fallback-actions">
              <Button
                type="button"
                className="primary"
                id="drawboard-retry"
                autoFocus
                onClick={() => {
                  setDrawboardError(false);
                  void openDrawboard(true);
                }}
              >
                重试
              </Button>
              {updateAvailable && online ? (
                <Button
                  type="button"
                  id="drawboard-update-retry"
                  onClick={() => void requestSafeUpdate()}
                >
                  更新后重试
                </Button>
              ) : null}
              <Button type="button" id="drawboard-error-close" onClick={() => setDrawboardError(false)}>
                关闭
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
