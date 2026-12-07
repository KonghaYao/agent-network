import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { server } from '@/lib/mock/server';
import { getMockAttachment, uploadMockRoomAttachment } from '@/lib/mock/network-state';
import { createTestQueryClient } from '@/test/render';
import type { MessageAttachment } from '../api/types';
import { MessageAttachments } from './message-attachments';

function makeAttachment(
  name: string,
  mimeType: string,
  size = 8,
  requestId = name,
): MessageAttachment {
  const upload = uploadMockRoomAttachment('room_test', { name, type: mimeType, size }, requestId);
  const attachment = getMockAttachment('room_test', `ref_${upload.versionId}`);
  if (attachment === null) throw new Error('mock attachment missing');
  return attachment;
}

function renderAttachments(attachments: readonly MessageAttachment[]) {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <MessageAttachments roomId="room_test" attachments={attachments} />
    </QueryClientProvider>,
  );
}

describe('MessageAttachments', () => {
  it('renders image thumbnails with a lightbox and download links', async () => {
    const image = makeAttachment('截图.png', 'image/png');
    renderAttachments([image]);

    expect(screen.getByTestId('message-attachments')).toBeInTheDocument();
    expect(screen.getByAltText('截图.png')).toHaveAttribute(
      'src',
      `/api/network/rooms/room_test/attachments/${image.fileRefId}/content`,
    );

    fireEvent.click(screen.getByRole('button', { name: '预览图片 截图.png' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('截图.png');
    expect(screen.getByRole('link', { name: '下载' })).toHaveAttribute(
      'href',
      `/api/network/rooms/room_test/attachments/${image.fileRefId}/content?download=1`,
    );
  });

  it('loads text previews and shows a download action for binary files', async () => {
    const text = makeAttachment('笔记.txt', 'text/plain');
    const binary = makeAttachment('归档.zip', 'application/zip', 2048);
    renderAttachments([text, binary]);

    fireEvent.click(screen.getByRole('button', { name: '预览' }));
    expect(await screen.findByText('演示附件内容：笔记.txt')).toBeInTheDocument();

    const binaryCard = screen.getByTestId(`message-attachment-${binary.fileRefId}`);
    expect(binaryCard).toHaveTextContent('归档.zip');
    expect(binaryCard).toHaveTextContent('2.0 KiB');
    expect(binaryCard.querySelector('a')).toHaveAttribute(
      'href',
      `/api/network/rooms/room_test/attachments/${binary.fileRefId}/content?download=1`,
    );
    expect(within(binaryCard).queryByText('预览')).toBeNull();
  });

  it('surfaces permission and missing-file errors in the preview dialog', async () => {
    const text = makeAttachment('机密.txt', 'text/plain', 8, 'denied');
    server.use(
      http.get('*/api/network/rooms/:roomId/attachments/:fileRefId', () =>
        HttpResponse.json(
          { error: { code: 'FORBIDDEN', message: 'Attachment access denied' } },
          { status: 403 },
        ),
      ),
    );
    renderAttachments([text]);

    fireEvent.click(screen.getByRole('button', { name: '预览' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('没有权限查看该附件');
    });
  });
});
