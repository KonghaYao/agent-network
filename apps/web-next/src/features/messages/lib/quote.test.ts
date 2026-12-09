import { describe, expect, it } from 'vitest';
import type { MessageAttachment, MessageQuote } from '../api/types';
import { makeMessage } from '@/test/message-fixtures';
import { attachmentSummary, buildQuoteCard, messageCopyText, QUOTE_PREVIEW_MAX } from './quote';

function attachment(overrides: Partial<MessageAttachment> = {}): MessageAttachment {
  return {
    fileRefId: 'ref_1',
    fileId: 'file_1',
    versionId: 'version_1',
    versionSeq: 1,
    name: '设计稿.png',
    mimeType: 'image/png',
    sizeBytes: 1024,
    hash: 'hash',
    authorUserId: 'user_me',
    authorName: '我',
    createdAt: '2026-11-04T10:00:00.000Z',
    ...overrides,
  };
}

const quote: MessageQuote = {
  messageId: 'msg_parent',
  senderUserId: 'user_other',
  senderDisplayName: '林可',
  senderKind: 'human',
  preview: '更早的引用摘要',
  createdAt: '2026-11-04T09:00:00.000Z',
};

describe('quote card content', () => {
  it('uses V1’s sender：preview text and labels the viewer’s own parent as 我', () => {
    const card = buildQuoteCard({
      replyTo: makeMessage({
        id: 'parent',
        senderUserId: 'user_me',
        senderDisplayName: '我',
        body: '自己的原消息',
      }),
      quote: null,
      quoteRecalled: false,
      currentUserId: 'user_me',
    });
    expect(card).toEqual({ senderLabel: '我', preview: '自己的原消息', state: 'loaded' });
  });

  it('truncates every loaded preview at 120 characters like V1', () => {
    const card = buildQuoteCard({
      replyTo: makeMessage({ body: '长'.repeat(QUOTE_PREVIEW_MAX + 40) }),
      quote: null,
      quoteRecalled: false,
      currentUserId: 'user_me',
    });
    expect(card.preview).toHaveLength(QUOTE_PREVIEW_MAX);
    expect(card.preview.endsWith('…')).toBe(false);
  });

  it('summarizes a file-only parent instead of rendering a blank card', () => {
    const card = buildQuoteCard({
      replyTo: makeMessage({
        senderUserId: 'user_other',
        senderDisplayName: '林可',
        body: '',
        attachments: [
          attachment(),
          attachment({
            fileRefId: 'ref_2',
            fileId: 'file_2',
            name: '报告.pdf',
            mimeType: 'application/pdf',
          }),
        ],
      }),
      quote: null,
      quoteRecalled: false,
      currentUserId: 'user_me',
    });
    expect(card.preview).toBe('[图片] 设计稿.png（等 2 个）');
    expect(card.state).toBe('loaded');
  });

  it('derives an attachment summary when only non-image files exist', () => {
    expect(attachmentSummary([attachment({ name: '报告.pdf', mimeType: 'application/pdf' })])).toBe(
      '[文件] 报告.pdf',
    );
    expect(
      attachmentSummary([attachment({ name: '', mimeType: 'application/octet-stream' })]),
    ).toBe('[文件] 未命名');
  });

  it('marks a recalled loaded parent and a recalled bounded parent', () => {
    expect(
      buildQuoteCard({
        replyTo: makeMessage({ tombstone: true, body: '' }),
        quote: null,
        quoteRecalled: false,
        currentUserId: 'user_me',
      }),
    ).toEqual({ senderLabel: '林可', preview: '此消息已撤回', state: 'recalled' });

    expect(
      buildQuoteCard({
        replyTo: null,
        quote: null,
        quoteRecalled: true,
        currentUserId: 'user_me',
      }),
    ).toEqual({
      senderLabel: '更早的消息',
      preview: '此消息已撤回',
      state: 'recalled',
    });
  });

  it('uses the bounded server quote when the parent is outside the window', () => {
    expect(
      buildQuoteCard({
        replyTo: null,
        quote,
        quoteRecalled: false,
        currentUserId: 'user_me',
      }),
    ).toEqual({ senderLabel: '林可', preview: '更早的引用摘要', state: 'bounded' });
  });

  it('keeps a non-blank unknown-parent fallback', () => {
    expect(
      buildQuoteCard({
        replyTo: null,
        quote: null,
        quoteRecalled: false,
        currentUserId: 'user_me',
      }),
    ).toEqual({
      senderLabel: '更早的消息',
      preview: '引用消息 · 查看上下文',
      state: 'unknown',
    });
  });
});

describe('copy text', () => {
  it('copies the body, falling back to attachments for file-only messages', () => {
    expect(messageCopyText(makeMessage({ body: '正文' }))).toBe('正文');
    expect(messageCopyText(makeMessage({ body: '', attachments: [attachment()] }))).toBe(
      '[图片] 设计稿.png',
    );
    expect(messageCopyText(makeMessage({ body: '', attachments: [] }))).toBe('（空消息）');
  });
});
