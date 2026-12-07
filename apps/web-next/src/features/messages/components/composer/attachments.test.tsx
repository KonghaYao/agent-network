import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SendMessageInput } from '@/features/messages/api/types';
import { sendMockMessage, uploadMockRoomAttachment } from '@/lib/mock/network-state';
import { server } from '@/lib/mock/server';
import { renderAtPath } from '@/test/render';
import { resetComposerDrafts } from '../../lib/composer-draft';
import { RoomPage } from '../../pages/room-page';

vi.mock('../../api/attachments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/attachments')>();
  return {
    ...actual,
    uploadRoomAttachment: vi.fn((roomId: string, file: File, requestId: string) =>
      Promise.resolve(
        uploadMockRoomAttachment(
          roomId,
          { name: file.name, type: file.type, size: file.size },
          requestId,
        ),
      ),
    ),
  };
});

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (options: {
    count: number;
    estimateSize: (index: number) => number;
    getItemKey: (index: number) => string | number | bigint;
  }) => {
    const items = Array.from({ length: options.count }, (_, index) => {
      const size = options.estimateSize(index);
      return { index, key: options.getItemKey(index), start: 0, end: size, size, lane: 0 };
    });
    return {
      getVirtualItems: () => items,
      getTotalSize: () => items.reduce((total, item) => total + item.size, 0),
      measureElement: () => undefined,
      scrollToIndex: () => undefined,
      scrollToEnd: () => undefined,
      isAtEnd: () => true,
      getDistanceFromEnd: () => 0,
    };
  },
}));

function renderRoom() {
  return renderAtPath(<RoomPage />, {
    path: '/messages/:roomId',
    initialEntry: '/messages/room_peri_close',
  });
}

function postHandler(
  bodies: SendMessageInput[],
  beforeResponse?: (body: SendMessageInput, index: number) => Response | null,
) {
  return http.post('*/api/network/rooms/:roomId/messages', async ({ params, request }) => {
    const body = (await request.json()) as SendMessageInput;
    bodies.push(body);
    const failure = beforeResponse?.(body, bodies.length - 1);
    if (failure !== undefined && failure !== null) return failure;

    const roomId = String((params as { roomId?: string }).roomId ?? '');
    const result = sendMockMessage(roomId, body);
    if (result.kind === 'ok') return HttpResponse.json(result.result);
    return HttpResponse.json(
      { error: { code: 'INVALID_ARGUMENT', message: result.kind } },
      { status: 400 },
    );
  });
}

function chooseFile(name: string, type = 'text/plain'): File {
  return new File(['验收附件内容'], name, { type });
}

afterEach(() => {
  resetComposerDrafts();
});

describe('Composer attachments', () => {
  it('uploads a selected file, sends its version ref, and renders the card', async () => {
    const bodies: SendMessageInput[] = [];
    server.use(postHandler(bodies));
    renderRoom();

    const input = await screen.findByTestId('attachment-input');
    fireEvent.change(input, { target: { files: [chooseFile('验收说明.txt')] } });

    const draft = await screen.findByTestId('attachment-draft-验收说明.txt');
    await waitFor(() => {
      expect(draft).toHaveAttribute('data-state', 'ready');
    });
    expect(draft).toHaveTextContent('验收说明.txt');

    const textarea = screen.getByLabelText('消息正文');
    fireEvent.change(textarea, { target: { value: '带附件的消息' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    await waitFor(() => {
      expect(bodies).toHaveLength(1);
    });
    expect(bodies[0]?.attachments).toHaveLength(1);
    expect(bodies[0]?.attachments?.[0]?.fileId).toMatch(/^file_/);
    expect(bodies[0]?.attachments?.[0]?.versionId).toMatch(/^version_/);

    await waitFor(() => {
      expect(screen.queryByTestId('attachment-draft-验收说明.txt')).not.toBeInTheDocument();
    });
    expect(await screen.findByTestId('message-attachments')).toHaveTextContent('验收说明.txt');
    expect(screen.getByText('带附件的消息')).toBeInTheDocument();
  });

  it('removes a draft attachment and disables picking beyond five files', async () => {
    renderRoom();
    const input = await screen.findByTestId('attachment-input');
    const names = ['1.txt', '2.txt', '3.txt', '4.txt', '5.txt'];
    fireEvent.change(input, {
      target: { files: names.map((name) => chooseFile(name)) },
    });

    await waitFor(() => {
      expect(screen.getByTestId('attachment-draft-1.txt')).toHaveAttribute('data-state', 'ready');
    });
    expect(screen.getByTestId('attachment-pick')).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '移除附件 1.txt' }));
    expect(screen.queryByTestId('attachment-draft-1.txt')).not.toBeInTheDocument();
    expect(screen.getByTestId('attachment-pick')).not.toBeDisabled();
  });

  it('keeps the uploaded attachment and draft after a failed send', async () => {
    const bodies: SendMessageInput[] = [];
    server.use(
      postHandler(bodies, (_body, index) =>
        index === 0
          ? HttpResponse.json({ error: { code: 'UNAVAILABLE', message: 'down' } }, { status: 503 })
          : null,
      ),
    );
    renderRoom();

    const input = await screen.findByTestId('attachment-input');
    fireEvent.change(input, { target: { files: [chooseFile('重试附件.txt')] } });
    await waitFor(() => {
      expect(screen.getByTestId('attachment-draft-重试附件.txt')).toHaveAttribute(
        'data-state',
        'ready',
      );
    });

    const textarea = screen.getByLabelText('消息正文');
    fireEvent.change(textarea, { target: { value: '附件发送重试' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    expect(await screen.findByTestId('composer-error')).toHaveTextContent('服务暂时不可用');
    expect(screen.getByTestId('attachment-draft-重试附件.txt')).toBeInTheDocument();
    expect(textarea).toHaveValue('附件发送重试');

    fireEvent.click(screen.getByRole('button', { name: '重试发送' }));
    await waitFor(() => {
      expect(bodies).toHaveLength(2);
    });
    expect(bodies[1]?.clientMessageId).toBe(bodies[0]?.clientMessageId);
    expect(bodies[1]?.attachments).toEqual(bodies[0]?.attachments);
  });
});
