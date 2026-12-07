import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/types';
import { FakeXhr, installFakeXhr } from '@/test/fake-xhr';
import { readFileAsBase64, UploadAbortError, uploadLibraryFile } from './upload';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('library upload transport', () => {
  it('reports XHR progress and posts the base64 payload', async () => {
    installFakeXhr();
    const onProgress = vi.fn();
    const file = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    const promise = uploadLibraryFile({
      projectId: 'prj_mock',
      path: '/Research/notes.txt',
      file,
      requestId: 'req_upload_1',
      onProgress,
    });

    await vi.waitFor(() => {
      expect(FakeXhr.instances).toHaveLength(1);
    });
    const xhr = FakeXhr.instances[0];
    if (xhr === undefined) throw new Error('XHR missing');
    xhr.progress(50, 100);
    expect(onProgress).toHaveBeenCalledWith(50);

    xhr.respond(201, {
      space: { id: 'space' },
      entry: {
        fileId: 'file_1',
        name: 'notes.txt',
        versionId: 'v1',
        versionSeq: 1,
      },
      fileRefId: 'ref_1',
      created: true,
    });
    const result = await promise;
    expect(result.entry.name).toBe('notes.txt');
    expect(xhr.url).toContain('/api/files/projects/prj_mock/writes');
    expect(xhr.body).not.toBeNull();
    const body = JSON.parse(xhr.body ?? '{}') as Record<string, unknown>;
    expect(body).toMatchObject({
      request_id: 'req_upload_1',
      path: '/Research/notes.txt',
      data_base64: 'aGVsbG8=',
    });
  });

  it('aborts with a typed error', async () => {
    installFakeXhr();
    const file = new File(['hello'], 'notes.txt');
    const promise = uploadLibraryFile({
      projectId: 'prj_mock',
      path: '/Research/notes.txt',
      file,
      requestId: 'req_upload_2',
    });

    await vi.waitFor(() => {
      expect(FakeXhr.instances).toHaveLength(1);
    });
    FakeXhr.instances[0]?.abort();
    await expect(promise).rejects.toBeInstanceOf(UploadAbortError);
  });

  it('rejects oversized files locally without opening XHR', async () => {
    installFakeXhr();
    const file = new File(['x'], 'huge.bin');
    Object.defineProperty(file, 'size', { value: 16 * 1024 * 1024 + 1 });

    await expect(readFileAsBase64(file)).rejects.toMatchObject({
      status: 413,
      message: expect.stringContaining('16 MiB') as unknown as string,
    });
    expect(FakeXhr.instances).toHaveLength(0);
  });

  it('refreshes CSRF and retries once after a CSRF failure', async () => {
    installFakeXhr();
    const file = new File(['hello'], 'notes.txt');
    const promise = uploadLibraryFile({
      projectId: 'prj_mock',
      path: '/Research/notes.txt',
      file,
      requestId: 'req_upload_3',
    });

    await vi.waitFor(() => {
      expect(FakeXhr.instances).toHaveLength(1);
    });
    FakeXhr.instances[0]?.respond(403, {
      error: { code: 'FORBIDDEN', message: 'CSRF token expired' },
    });
    await vi.waitFor(() => {
      expect(FakeXhr.instances).toHaveLength(2);
    });
    FakeXhr.instances[1]?.respond(201, {
      entry: { name: 'notes.txt' },
      fileRefId: 'ref',
      created: true,
    });
    await expect(promise).resolves.toMatchObject({ entry: { name: 'notes.txt' } });
  });

  it('maps a 413 response to a file-size error', async () => {
    installFakeXhr();
    const file = new File(['hello'], 'notes.txt');
    const promise = uploadLibraryFile({
      projectId: 'prj_mock',
      path: '/Research/notes.txt',
      file,
      requestId: 'req_upload_4',
    });
    await vi.waitFor(() => {
      expect(FakeXhr.instances).toHaveLength(1);
    });
    FakeXhr.instances[0]?.respond(413, {
      error: { code: 'INVALID_ARGUMENT', message: 'content exceeds 16777216 bytes' },
    });
    await expect(promise).rejects.toBeInstanceOf(ApiError);
  });
});
