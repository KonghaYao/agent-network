import { useCallback, useEffect, useRef, useState } from 'react';
import type { FileEntryView, FileWriteResult } from '@/lib/api/types';
import { LIBRARY_UPLOAD_MAX_BYTES } from '../lib/file-kind';
import { describeLibraryError } from '../lib/library-errors';
import { joinLibraryPath, validateLibraryPath } from '../lib/paths';
import { UploadAbortError, uploadLibraryFile } from '../lib/upload';

export type FileUploadState =
  | { readonly status: 'idle' }
  | { readonly status: 'preparing'; readonly file: File }
  | { readonly status: 'uploading'; readonly file: File; readonly percent: number }
  | {
      readonly status: 'error';
      readonly file: File;
      readonly message: string;
      readonly retryable: boolean;
    }
  | { readonly status: 'cancelled'; readonly file: File }
  | { readonly status: 'success'; readonly file: File; readonly entry: FileEntryView };

interface RequestMemory {
  readonly signature: string;
  readonly requestId: string;
}

export interface UseFileUploadOptions {
  readonly projectId: string;
  readonly directory: string;
  readonly onUploaded: (result: FileWriteResult) => void;
}

export function useFileUpload({ projectId, directory, onUploaded }: UseFileUploadOptions) {
  const [state, setState] = useState<FileUploadState>({ status: 'idle' });
  const controllerRef = useRef<AbortController | null>(null);
  const requestRef = useRef<RequestMemory | null>(null);
  const onUploadedRef = useRef(onUploaded);
  useEffect(() => {
    onUploadedRef.current = onUploaded;
  }, [onUploaded]);

  const run = useCallback(
    async (file: File, requestId: string) => {
      setState({ status: 'preparing', file });
      const controller = new AbortController();
      controllerRef.current = controller;
      try {
        const result = await uploadLibraryFile({
          projectId,
          path: joinLibraryPath(directory, file.name),
          file,
          requestId,
          signal: controller.signal,
          onProgress: (percent) => {
            setState({ status: 'uploading', file, percent });
          },
        });
        setState({ status: 'success', file, entry: result.entry });
        onUploadedRef.current(result);
      } catch (error) {
        if (error instanceof UploadAbortError) {
          setState({ status: 'cancelled', file });
          return;
        }
        const described = describeLibraryError(error);
        setState({
          status: 'error',
          file,
          message:
            error instanceof Error && error.message.includes('16 MiB')
              ? '文件超过 16 MiB 上限，请压缩或拆分后再上传。'
              : `${described.title}：${described.message}`,
          retryable: described.retryable || described.status === 0,
        });
      } finally {
        if (controllerRef.current === controller) controllerRef.current = null;
      }
    },
    [directory, projectId],
  );

  const start = useCallback(
    (file: File) => {
      if (file.size > LIBRARY_UPLOAD_MAX_BYTES) {
        setState({
          status: 'error',
          file,
          message: '文件超过 16 MiB 上限，请压缩或拆分后再上传。',
          retryable: false,
        });
        return;
      }
      const pathError = validateLibraryPath(joinLibraryPath(directory, file.name));
      if (pathError !== null) {
        setState({ status: 'error', file, message: pathError, retryable: false });
        return;
      }
      controllerRef.current?.abort();
      const signature = `${directory}\u0000${file.name}\u0000${String(file.size)}\u0000${String(file.lastModified)}`;
      if (requestRef.current?.signature !== signature) {
        requestRef.current = { signature, requestId: crypto.randomUUID() };
      }
      void run(file, requestRef.current.requestId);
    },
    [directory, run],
  );

  const retry = useCallback(() => {
    const file = state.status === 'error' || state.status === 'cancelled' ? state.file : null;
    if (file === null || requestRef.current === null) return;
    if (file.size > LIBRARY_UPLOAD_MAX_BYTES) return;
    void run(file, requestRef.current.requestId);
  }, [run, state]);

  const cancel = useCallback(() => {
    controllerRef.current?.abort();
  }, []);

  const reset = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    requestRef.current = null;
    setState({ status: 'idle' });
  }, []);

  return { state, start, retry, cancel, reset };
}
