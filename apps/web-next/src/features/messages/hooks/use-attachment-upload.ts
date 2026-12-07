import { useCallback, useEffect, useRef, useState } from 'react';
import { uploadRoomAttachment } from '../api/attachments';
import type { RoomAttachmentUpload } from '../api/types';
import { ATTACHMENT_MAX_COUNT, validateAttachmentSelection } from '../lib/attachment';

export type DraftAttachmentState = 'uploading' | 'ready' | 'error';

export interface DraftAttachment {
  readonly id: string;
  readonly file: File;
  readonly requestId: string;
  readonly state: DraftAttachmentState;
  readonly progress: number;
  readonly uploaded: RoomAttachmentUpload | null;
  readonly error: string | null;
  readonly controller: AbortController;
}

type UploadAttachmentFn = typeof uploadRoomAttachment;

interface UseAttachmentUploadOptions {
  readonly roomId: string;
  /** Test seam; production uploads to the room workspace. */
  readonly uploadFile?: UploadAttachmentFn;
}

function describeUploadError(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) {
    return /16 MiB/.test(error.message) ? '文件超过 16 MiB 上限。' : error.message;
  }
  return '上传失败，请重试。';
}

/**
 * Draft attachments live in memory only. Uploads start as soon as a file is
 * chosen, but the message is not sent until every file is `ready`; a failed
 * file blocks sending and can be retried with the same `requestId`.
 */
export function useAttachmentUpload({
  roomId,
  uploadFile = uploadRoomAttachment,
}: UseAttachmentUploadOptions) {
  const [attachments, setAttachments] = useState<readonly DraftAttachment[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const attachmentsRef = useRef<readonly DraftAttachment[]>([]);

  const apply = useCallback((next: readonly DraftAttachment[]) => {
    attachmentsRef.current = next;
    setAttachments(next);
  }, []);

  useEffect(
    () => () => {
      for (const draft of attachmentsRef.current) draft.controller.abort();
    },
    [],
  );

  const patch = useCallback(
    (id: string, changes: Partial<Omit<DraftAttachment, 'id' | 'file' | 'requestId'>>) => {
      const current = attachmentsRef.current;
      if (!current.some((draft) => draft.id === id)) return;
      apply(current.map((draft) => (draft.id === id ? { ...draft, ...changes } : draft)));
    },
    [apply],
  );

  const beginUpload = useCallback(
    (draft: DraftAttachment) => {
      void uploadFile(roomId, draft.file, draft.requestId, {
        signal: draft.controller.signal,
        onProgress: (loaded, total) => {
          patch(draft.id, { progress: total > 0 ? loaded / total : 0 });
        },
      })
        .then((uploaded) => {
          patch(draft.id, { state: 'ready', progress: 1, uploaded, error: null });
        })
        .catch((error: unknown) => {
          if (error instanceof DOMException && error.name === 'AbortError') return;
          patch(draft.id, { state: 'error', error: describeUploadError(error) });
        });
    },
    [patch, roomId, uploadFile],
  );

  const addFiles = useCallback(
    (files: readonly File[]) => {
      if (files.length === 0) return;
      const validation = validateAttachmentSelection(files, attachmentsRef.current.length);
      if (validation.errors.length > 0) {
        setAttachmentError(validation.errors.join(' '));
      } else {
        setAttachmentError(null);
      }
      if (validation.accepted.length === 0) return;

      const drafts: DraftAttachment[] = validation.accepted.map((file) => ({
        id: crypto.randomUUID(),
        file,
        requestId: crypto.randomUUID(),
        state: 'uploading',
        progress: 0,
        uploaded: null,
        error: null,
        controller: new AbortController(),
      }));
      apply([...attachmentsRef.current, ...drafts]);
      for (const draft of drafts) beginUpload(draft);
    },
    [apply, beginUpload],
  );

  const remove = useCallback(
    (id: string) => {
      const target = attachmentsRef.current.find((draft) => draft.id === id);
      target?.controller.abort();
      apply(attachmentsRef.current.filter((draft) => draft.id !== id));
      setAttachmentError(null);
    },
    [apply],
  );

  const retry = useCallback(
    (id: string) => {
      const target = attachmentsRef.current.find((draft) => draft.id === id);
      if (target === undefined || target.state !== 'error') return;
      const next: DraftAttachment = {
        ...target,
        state: 'uploading',
        progress: 0,
        uploaded: null,
        error: null,
        controller: new AbortController(),
      };
      apply(attachmentsRef.current.map((draft) => (draft.id === id ? next : draft)));
      setAttachmentError(null);
      beginUpload(next);
    },
    [apply, beginUpload],
  );

  const reset = useCallback(() => {
    for (const draft of attachmentsRef.current) draft.controller.abort();
    apply([]);
    setAttachmentError(null);
  }, [apply]);

  const uploading = attachments.some((draft) => draft.state === 'uploading');
  const hasFailed = attachments.some((draft) => draft.state === 'error');
  const ready = attachments.filter((draft) => draft.state === 'ready' && draft.uploaded !== null);
  const readyPayload = ready.flatMap((draft) =>
    draft.uploaded === null
      ? []
      : [{ fileId: draft.uploaded.fileId, versionId: draft.uploaded.versionId }],
  );

  return {
    attachments,
    attachmentError,
    clearAttachmentError: () => {
      setAttachmentError(null);
    },
    addFiles,
    remove,
    retry,
    reset,
    uploading,
    hasFailed,
    ready,
    readyPayload,
    canAddMore: attachments.length < ATTACHMENT_MAX_COUNT,
  };
}
