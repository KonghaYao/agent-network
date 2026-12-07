import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { RoomAttachmentUpload } from '../api/types';
import { useAttachmentUpload } from './use-attachment-upload';

type UploadOptions = {
  readonly onProgress?: (loaded: number, total: number) => void;
  readonly signal?: AbortSignal;
};

function uploadView(name: string): RoomAttachmentUpload {
  return {
    space: { id: 'space_room_test', roomId: 'room_test', status: 'ready' },
    fileId: `file_${name}`,
    versionId: `version_${name}`,
    path: `/rooms/room_test/${name}`,
    name,
    mimeType: 'text/plain',
    sizeBytes: 4,
    versionSeq: 1,
    hash: `hash_${name}`,
    authorUserId: 'user_self',
    authorName: '我',
  };
}

function makeFile(name: string): File {
  return new File(['test'], name, { type: 'text/plain' });
}

describe('useAttachmentUpload', () => {
  it('rejects oversized selections before uploading', () => {
    const upload = vi.fn();
    const { result } = renderHook(() =>
      useAttachmentUpload({ roomId: 'room_test', uploadFile: upload }),
    );
    const big = makeFile('big.bin');
    Object.defineProperty(big, 'size', { value: 17 * 1024 * 1024 });

    act(() => {
      result.current.addFiles([big]);
    });

    expect(result.current.attachments).toHaveLength(0);
    expect(result.current.attachmentError).toContain('超过 16 MiB');
    expect(upload).not.toHaveBeenCalled();
  });

  it('tracks upload progress then marks the file ready', async () => {
    let release: ((value: RoomAttachmentUpload) => void) | null = null;
    const upload = vi.fn(
      (
        _roomId: string,
        _file: File,
        _requestId: string,
        options: UploadOptions = {},
      ): Promise<RoomAttachmentUpload> => {
        options.onProgress?.(5, 10);
        return new Promise((resolve) => {
          release = resolve;
        });
      },
    );
    const { result } = renderHook(() =>
      useAttachmentUpload({ roomId: 'room_test', uploadFile: upload }),
    );

    act(() => {
      result.current.addFiles([makeFile('note.txt')]);
    });

    expect(result.current.uploading).toBe(true);
    expect(result.current.attachments[0]?.progress).toBe(0.5);
    expect(result.current.attachments[0]?.state).toBe('uploading');

    await act(async () => {
      release?.(uploadView('note.txt'));
      await Promise.resolve();
    });

    expect(result.current.uploading).toBe(false);
    expect(result.current.attachments[0]?.state).toBe('ready');
    expect(result.current.readyPayload).toEqual([
      { fileId: 'file_note.txt', versionId: 'version_note.txt' },
    ]);
  });

  it('cancels an in-flight upload and removes the draft', async () => {
    let signal: AbortSignal | undefined;
    const upload = vi.fn(
      (
        _roomId: string,
        _file: File,
        _requestId: string,
        options: UploadOptions = {},
      ): Promise<RoomAttachmentUpload> => {
        signal = options.signal;
        return new Promise((_resolve, reject) => {
          options.signal?.addEventListener('abort', () => {
            reject(new DOMException('Upload aborted', 'AbortError'));
          });
        });
      },
    );
    const { result } = renderHook(() =>
      useAttachmentUpload({ roomId: 'room_test', uploadFile: upload }),
    );

    act(() => {
      result.current.addFiles([makeFile('cancel.txt')]);
    });
    const id = result.current.attachments[0]?.id ?? '';
    act(() => {
      result.current.remove(id);
    });

    expect(signal?.aborted).toBe(true);
    await waitFor(() => {
      expect(result.current.attachments).toHaveLength(0);
    });
  });

  it('retries a failed upload with the same request id', async () => {
    const seen: string[] = [];
    const upload = vi.fn(
      (_roomId: string, file: File, requestId: string): Promise<RoomAttachmentUpload> => {
        seen.push(requestId);
        if (seen.length === 1) return Promise.reject(new Error('上传失败，请重试。'));
        return Promise.resolve(uploadView(file.name));
      },
    );
    const { result } = renderHook(() =>
      useAttachmentUpload({ roomId: 'room_test', uploadFile: upload }),
    );

    await act(async () => {
      result.current.addFiles([makeFile('retry.txt')]);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(result.current.attachments[0]?.state).toBe('error');
    });
    expect(result.current.hasFailed).toBe(true);
    const id = result.current.attachments[0]?.id ?? '';

    act(() => {
      result.current.retry(id);
    });

    await waitFor(() => {
      expect(result.current.attachments[0]?.state).toBe('ready');
    });
    expect(seen).toHaveLength(2);
    expect(seen[0]).toBe(seen[1]);
  });
});
