import { apiRequest, refreshCsrfCookie } from '@/lib/api/client';
import { CSRF_HEADER, isCsrfFailure, readCsrfToken } from '@/lib/api/csrf';
import { ApiError } from '@/lib/api/types';
import { ATTACHMENT_MAX_BYTES } from '../lib/attachment';
import type { RoomAttachmentRead, RoomAttachmentUpload } from './types';

interface ErrorEnvelope {
  readonly error?: {
    readonly code?: string;
    readonly message?: string;
  };
}

interface UploadOptions {
  readonly onProgress?: (loaded: number, total: number) => void;
  readonly signal?: AbortSignal;
}

function attachmentsPath(roomId: string): string {
  return `/api/network/rooms/${encodeURIComponent(roomId)}/attachments`;
}

function parseXhrBody(text: string): unknown {
  if (text.trim() === '') return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function xhrError(status: number, body: unknown): ApiError {
  const failure = (body as ErrorEnvelope | null)?.error;
  return new ApiError(
    status,
    failure?.code ?? 'UNAVAILABLE',
    failure?.message ?? '上传失败，请稍后重试',
  );
}

function abortedError(): DOMException {
  return new DOMException('Upload aborted', 'AbortError');
}

function sendUpload(
  roomId: string,
  file: File,
  requestId: string,
  options: UploadOptions,
  allowCsrfRetry: boolean,
): Promise<RoomAttachmentUpload> {
  return new Promise((resolve, reject) => {
    const csrf = readCsrfToken();
    if (csrf === null) {
      reject(new ApiError(403, 'CSRF_MISSING', '缺少会话校验，请刷新页面后重试'));
      return;
    }

    const xhr = new XMLHttpRequest();
    const form = new FormData();
    form.append('file', file, file.name);
    form.append('request_id', requestId);

    const cleanup = () => {
      options.signal?.removeEventListener('abort', abort);
    };
    const abort = () => xhr.abort();

    xhr.open('POST', attachmentsPath(roomId));
    xhr.withCredentials = true;
    xhr.setRequestHeader(CSRF_HEADER, csrf);
    xhr.setRequestHeader('accept', 'application/json');
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) options.onProgress?.(event.loaded, event.total);
    };
    xhr.onload = () => {
      cleanup();
      const body = parseXhrBody(xhr.responseText);
      if (xhr.status >= 200 && xhr.status < 300) {
        const attachment = (body as { attachment?: RoomAttachmentUpload } | null)?.attachment;
        if (attachment === undefined) {
          reject(new ApiError(xhr.status, 'UNAVAILABLE', '上传响应无效'));
          return;
        }
        resolve(attachment);
        return;
      }
      if (
        allowCsrfRetry &&
        xhr.status === 403 &&
        isCsrfFailure(403, (body as ErrorEnvelope | null)?.error?.message ?? '')
      ) {
        void refreshCsrfCookie().then(() => {
          sendUpload(roomId, file, requestId, options, false).then(resolve, reject);
        });
        return;
      }
      reject(xhrError(xhr.status, body));
    };
    xhr.onerror = () => {
      cleanup();
      reject(new ApiError(0, 'NETWORK_ERROR', '上传失败，请检查网络后重试'));
    };
    xhr.onabort = () => {
      cleanup();
      reject(abortedError());
    };

    if (options.signal?.aborted === true) {
      cleanup();
      reject(abortedError());
      return;
    }
    options.signal?.addEventListener('abort', abort, { once: true });
    xhr.send(form);
  });
}

/**
 * Multipart upload with progress and cancellation. The file lands in the room
 * workspace first; the send request later references the returned immutable
 * version. `requestId` must be reused when retrying the same file.
 */
export function uploadRoomAttachment(
  roomId: string,
  file: File,
  requestId: string,
  options: UploadOptions = {},
): Promise<RoomAttachmentUpload> {
  if (file.size > ATTACHMENT_MAX_BYTES) {
    return Promise.reject(new ApiError(413, 'INVALID_ARGUMENT', '单个附件不能超过 16 MiB'));
  }
  return sendUpload(roomId, file, requestId, options, true);
}

export function readRoomAttachment(roomId: string, fileRefId: string): Promise<RoomAttachmentRead> {
  return apiRequest<RoomAttachmentRead>(
    `${attachmentsPath(roomId)}/${encodeURIComponent(fileRefId)}`,
  );
}

export function roomAttachmentContentUrl(
  roomId: string,
  fileRefId: string,
  download = false,
): string {
  const base = `${attachmentsPath(roomId)}/${encodeURIComponent(fileRefId)}/content`;
  return download ? `${base}?download=1` : base;
}
