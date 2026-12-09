import { describe, expect, it } from 'vitest';
import type { MessageAttachment, MessageQuote } from '../api/types';
import { makeMessage } from '@/test/message-fixtures';
import {
  buildForwardBody,
  forwardBodyError,
  forwardSenderLabel,
  FORWARD_NOTE_MAX,
} from './forward';
import { MESSAGE_BODY_MAX } from './composer-draft';

function attachment(name: string): MessageAttachment {
  return {
    fileRefId: `ref_${name}`,
    fileId: `file_${name}`,
    versionId: `version_${name}`,
    versionSeq: 1,
    name,
    mimeType: 'application/pdf',
    sizeBytes: 10,
    hash: 'hash',
    authorUserId: 'user_me',
    authorName: '我',
    createdAt: '2026-11-04T10:00:00.000Z',
  };
}

const quote: MessageQuote = {
  messageId: 'msg_parent',
  senderUserId: 'user_other',
  senderDisplayName: '林可',
  senderKind: 'human',
  preview: '原始引用摘要',
  createdAt: '2026-11-04T09:00:00.000Z',
};

describe('forward body', () => {
  it('formats note, sender and authoritative body', () => {
    expect(
      buildForwardBody({
        message: makeMessage({ body: '正文内容', senderDisplayName: '林可' }),
        senderLabel: '林可',
        note: '请看这条',
      }),
    ).toBe('请看这条\n【转发消息】林可：\n正文内容');
  });

  it('includes a safe quote summary and no message/file ids', () => {
    const body = buildForwardBody({
      message: makeMessage({ body: '回复内容', quote, replyToMessageId: 'msg_parent' }),
      senderLabel: '我',
    });
    expect(body).toBe('【转发消息】我：\n回复内容\n\n> 引用 林可：原始引用摘要');
    expect(body).not.toContain('msg_parent');
    expect(body).not.toContain('file_');
  });

  it('states that attachments are not copied instead of faking success', () => {
    const body = buildForwardBody({
      message: makeMessage({
        body: '带附件',
        attachments: [attachment('a.pdf'), attachment('b.pdf')],
      }),
      senderLabel: '林可',
    });
    expect(body).toContain('（原消息含 2 个附件，跨会话转发只发送文本，附件未转发）');
  });

  it('never forwards a recalled body', () => {
    const body = buildForwardBody({
      message: makeMessage({ tombstone: true, body: '' }),
      senderLabel: '我',
    });
    expect(body).toBe('【转发消息】我：\n（原消息无正文）');
  });

  it('rejects an empty or oversized forwarded body', () => {
    expect(forwardBodyError('  ')).not.toBeNull();
    expect(
      forwardBodyError(buildForwardBody({ message: makeMessage(), senderLabel: '我' })),
    ).toBeNull();
    expect(
      forwardBodyError(
        buildForwardBody({
          message: makeMessage({ body: '长'.repeat(MESSAGE_BODY_MAX) }),
          senderLabel: '我',
        }),
      ),
    ).toContain(String(MESSAGE_BODY_MAX));
  });

  it('uses 我 for the current sender and keeps the original name otherwise', () => {
    const message = makeMessage({ senderUserId: 'user_me', senderDisplayName: '甲' });
    expect(forwardSenderLabel(message, 'user_me')).toBe('我');
    expect(forwardSenderLabel(message, 'user_other')).toBe('甲');
    expect(FORWARD_NOTE_MAX).toBe(500);
  });
});
