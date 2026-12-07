import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { FakeXhr, installFakeXhr } from '@/test/fake-xhr';
import { UploadFileDialog } from './upload-file-dialog';

function writeResponse(name: string) {
  return {
    space: { id: 'space' },
    entry: {
      id: 'entry_upload',
      kind: 'file',
      name,
      path: `/Research/${name}`,
      revision: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      fileId: 'file_upload',
      versionId: 'v1',
      versionSeq: 1,
      hash: 'hash',
      sizeBytes: 5,
      mediaType: 'text/plain',
      authorUserId: 'user_mock',
      authorActorId: 'actor_mock',
      authorName: '测试用户',
      expiresAt: null,
    },
    fileRefId: 'ref_1',
    created: true,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('UploadFileDialog', () => {
  it('shows progress, posts the selected file and reports success', async () => {
    installFakeXhr();
    const user = userEvent.setup();
    const onUploaded = vi.fn();
    const file = new File(['hello'], 'notes.txt', { type: 'text/plain' });

    render(
      <UploadFileDialog
        projectId="prj_mock"
        directory="/Research"
        initialFile={null}
        onClose={vi.fn()}
        onUploaded={onUploaded}
      />,
    );

    await user.upload(screen.getByLabelText('选择上传文件'), file);
    await user.click(screen.getByRole('button', { name: '开始上传' }));

    await waitFor(() => {
      expect(FakeXhr.instances).toHaveLength(1);
    });
    const xhr = FakeXhr.instances[0];
    if (xhr === undefined) throw new Error('XHR missing');
    xhr.progress(42, 100);

    expect(await screen.findByRole('progressbar', { name: '上传进度' })).toHaveAttribute(
      'aria-valuenow',
      '42',
    );
    expect(screen.getByText('上传中 42%')).toBeInTheDocument();

    xhr.respond(201, writeResponse('notes.txt'));
    await waitFor(() => {
      expect(onUploaded).toHaveBeenCalledWith(expect.objectContaining({ fileRefId: 'ref_1' }));
    });
  });

  it('offers retry after a transient failure and reuses the request id', async () => {
    installFakeXhr();
    const user = userEvent.setup();
    const onUploaded = vi.fn();
    const file = new File(['hello'], 'notes.txt', { type: 'text/plain' });

    render(
      <UploadFileDialog
        projectId="prj_mock"
        directory="/Research"
        initialFile={file}
        onClose={vi.fn()}
        onUploaded={onUploaded}
      />,
    );

    await user.click(screen.getByRole('button', { name: '开始上传' }));
    await waitFor(() => {
      expect(FakeXhr.instances).toHaveLength(1);
    });
    FakeXhr.instances[0]?.respond(503, {
      error: { code: 'UNAVAILABLE', message: 'Library is provisioning' },
    });

    expect(await screen.findByText(/Library 暂时不可用/)).toBeInTheDocument();
    const firstBody = JSON.parse(FakeXhr.instances[0]?.body ?? '{}') as Record<string, unknown>;

    await user.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => {
      expect(FakeXhr.instances).toHaveLength(2);
    });
    const secondBody = JSON.parse(FakeXhr.instances[1]?.body ?? '{}') as Record<string, unknown>;
    expect(secondBody.request_id).toBe(firstBody.request_id);

    FakeXhr.instances[1]?.respond(201, writeResponse('notes.txt'));
    await waitFor(() => {
      expect(onUploaded).toHaveBeenCalled();
    });
  });

  it('blocks files over 16 MiB before uploading', async () => {
    installFakeXhr();
    const user = userEvent.setup();
    const file = new File(['x'], 'huge.bin');
    Object.defineProperty(file, 'size', { value: 16 * 1024 * 1024 + 1 });

    render(
      <UploadFileDialog
        projectId="prj_mock"
        directory="/Research"
        initialFile={file}
        onClose={vi.fn()}
        onUploaded={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: '开始上传' }));
    expect(await screen.findByText(/文件超过 16 MiB 上限/)).toBeInTheDocument();
    expect(FakeXhr.instances).toHaveLength(0);
  });

  it('cancels an in-flight upload', async () => {
    installFakeXhr();
    const user = userEvent.setup();
    const onUploaded = vi.fn();
    const file = new File(['hello'], 'notes.txt');

    render(
      <UploadFileDialog
        projectId="prj_mock"
        directory="/Research"
        initialFile={file}
        onClose={vi.fn()}
        onUploaded={onUploaded}
      />,
    );

    await user.click(screen.getByRole('button', { name: '开始上传' }));
    await waitFor(() => {
      expect(FakeXhr.instances).toHaveLength(1);
    });
    await user.click(screen.getByRole('button', { name: '取消上传' }));
    expect(await screen.findByText('上传已取消，可以重试。')).toBeInTheDocument();
    expect(onUploaded).not.toHaveBeenCalled();
  });
});
