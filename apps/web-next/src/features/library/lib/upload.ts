import { refreshCsrfCookie } from '@/lib/api/client';
import { CSRF_HEADER, isCsrfFailure, readCsrfToken } from '@/lib/api/csrf';
import { ApiError } from '@/lib/api/types';
import type { FileWriteResult } from '@/lib/api/types';
import { LIBRARY_UPLOAD_MAX_BYTES } from './file-kind';

interface ErrorEnvelope {
  readonly error?: {
    readonly code?: string;
    readonly message?: string;
  };
}

export class UploadAbortError extends Error {
  constructor() {
    super('上传已取消');
    this.name = 'UploadAbortError';
  }
}

export interface UploadLibraryFileInput {
  readonly projectId: string;
  readonly path: string;
  readonly file: File;
  readonly requestId: string;
  readonly onProgress?: (percent: number) => void;
  readonly signal?: AbortSignal;
}

function parseError(status: number, responseText: string): ApiError {
  if (status === 0) {
    return new ApiError(0, 'NETWORK_ERROR', '无法连接服务器，请检查网络后重试');
  }
  let body: ErrorEnvelope | null = null;
  try {
    body = JSON.parse(responseText) as ErrorEnvelope;
  } catch {
    body = null;
  }
  return new ApiError(
    status,
    body?.error?.code ?? 'UNAVAILABLE',
    body?.error?.message ?? '上传失败，请稍后重试',
  );
}

/** Reads a browser File into base64 without overflowing the call stack. */
export function readFileAsBase64(file: File): Promise<string> {
  if (file.size > LIBRARY_UPLOAD_MAX_BYTES) {
    return Promise.reject(new ApiError(413, 'INVALID_ARGUMENT', '文件超过 16 MiB 上限', []));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('无法读取所选文件'));
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('无法读取所选文件'));
        return;
      }
      const comma = result.indexOf(',');
      resolve(comma === -1 ? result : result.slice(comma + 1));
    };
    reader.readAsDataURL(file);
  });
}

function sendUpload(input: {
  readonly projectId: string;
  readonly path: string;
  readonly base64: string;
  readonly requestId: string;
  readonly onProgress?: (percent: number) => void;
  readonly signal?: AbortSignal;
}): Promise<FileWriteResult> {
  return new Promise((resolve, reject) => {
    if (input.signal?.aborted === true) {
      reject(new UploadAbortError());
      return;
    }
    const csrf = readCsrfToken();
    if (csrf === null) {
      reject(new ApiError(403, 'CSRF_MISSING', '页面会话已过期，请刷新页面后重试'));
      return;
    }

    const xhr = new XMLHttpRequest();
    let settled = false;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      input.signal?.removeEventListener('abort', abort);
      action();
    };
    const abort = () => {
      xhr.abort();
    };

    xhr.open('POST', `/api/files/projects/${encodeURIComponent(input.projectId)}/writes`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('accept', 'application/json');
    xhr.setRequestHeader('content-type', 'application/json');
    xhr.setRequestHeader(CSRF_HEADER, csrf);

    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || event.total <= 0) return;
      const percent = Math.max(0, Math.min(100, Math.round((event.loaded / event.total) * 100)));
      input.onProgress?.(percent);
    };
    xhr.onerror = () => {
      finish(() => reject(new ApiError(0, 'NETWORK_ERROR', '上传失败，请检查网络后重试')));
    };
    xhr.onabort = () => {
      finish(() => reject(new UploadAbortError()));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const body = JSON.parse(xhr.responseText) as FileWriteResult;
          finish(() => resolve(body));
        } catch {
          finish(() => reject(new ApiError(xhr.status, 'UNAVAILABLE', '上传响应无法解析')));
        }
        return;
      }
      finish(() => reject(parseError(xhr.status, xhr.responseText)));
    };

    input.signal?.addEventListener('abort', abort, { once: true });
    xhr.send(
      JSON.stringify({
        request_id: input.requestId,
        path: input.path,
        data_base64: input.base64,
      }),
    );
  });
}

/**
 * Uploads one file through the Library write endpoint. The XHR path is used
 * because fetch still has no upload progress in all supported browsers.
 */
export async function uploadLibraryFile(input: UploadLibraryFileInput): Promise<FileWriteResult> {
  const base64 = await readFileAsBase64(input.file);
  try {
    return await sendUpload({
      projectId: input.projectId,
      path: input.path,
      base64,
      requestId: input.requestId,
      ...(input.onProgress === undefined ? {} : { onProgress: input.onProgress }),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status === 403 &&
      isCsrfFailure(error.status, error.message)
    ) {
      await refreshCsrfCookie();
      return sendUpload({
        projectId: input.projectId,
        path: input.path,
        base64,
        requestId: input.requestId,
        ...(input.onProgress === undefined ? {} : { onProgress: input.onProgress }),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      });
    }
    throw error;
  }
}
