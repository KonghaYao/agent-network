import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderProjectAt } from '@/test/project-render';
import { FakeXhr, installFakeXhr } from '@/test/fake-xhr';
import { listMockFiles } from '@/lib/mock/library-state';
import { server } from '@/lib/mock/server';
import type { FileReadResult, FileWriteResult } from '@/lib/api/types';

const PROJECT_ID = 'prj_peri_close';

function uploadResult(): FileWriteResult {
  const space = listMockFiles(PROJECT_ID).space;
  return {
    space,
    entry: {
      id: 'entry_uploaded',
      kind: 'file',
      name: 'uploaded.txt',
      path: '/Research/uploaded.txt',
      revision: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      fileId: 'file_uploaded',
      versionId: 'file_uploaded_v1',
      versionSeq: 1,
      hash: 'hash_uploaded',
      sizeBytes: 5,
      mediaType: 'text/plain',
      authorUserId: 'user_grok_build',
      authorActorId: 'actor_mock',
      authorName: 'Grok Build',
      expiresAt: null,
    },
    fileRefId: 'ref_uploaded',
    created: true,
  };
}

function uploadedRead(): FileReadResult {
  const result = uploadResult();
  return {
    space: result.space,
    fileRefId: result.fileRefId,
    fileId: 'file_uploaded',
    versionId: 'file_uploaded_v1',
    versionSeq: 1,
    revision: 1,
    path: '/Research/uploaded.txt',
    name: 'uploaded.txt',
    mediaType: 'text/plain',
    sizeBytes: 5,
    hash: 'hash_uploaded',
    authorUserId: 'user_grok_build',
    authorActorId: 'actor_mock',
    authorName: 'Grok Build',
    metadata: {},
    createdAt: '2026-01-01T00:00:00.000Z',
    encoding: 'utf8',
    contentText: 'hello',
    download: null,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'clipboard');
});

describe('library file actions', () => {
  it('uploads a file, refreshes the directory and selects the new file', async () => {
    installFakeXhr();
    const user = userEvent.setup();
    server.use(
      http.get('*/api/files/projects/:projectId/files/file_uploaded', () =>
        HttpResponse.json(uploadedRead()),
      ),
    );

    const { router } = renderProjectAt(`/projects/${PROJECT_ID}/library`);
    const table = await screen.findByRole('table');
    await user.click(within(table).getByRole('button', { name: 'Research' }));

    await user.click(await screen.findByRole('button', { name: '上传' }));
    await user.upload(
      screen.getByLabelText('选择上传文件'),
      new File(['hello'], 'uploaded.txt', { type: 'text/plain' }),
    );
    await user.click(screen.getByRole('button', { name: '开始上传' }));

    await waitFor(() => {
      expect(FakeXhr.instances).toHaveLength(1);
    });
    FakeXhr.instances[0]?.respond(201, uploadResult());

    expect(
      await screen.findByRole('heading', { level: 2, name: 'uploaded.txt' }),
    ).toBeInTheDocument();
    expect(router.state.location.search).toContain('path=%2FResearch');
    expect(router.state.location.search).toContain('file=file_uploaded');
  });

  it('moves a file to a selected target directory', async () => {
    const user = userEvent.setup();
    const { router } = renderProjectAt(`/projects/${PROJECT_ID}/library`);
    await user.click(
      within(await screen.findByRole('table')).getByRole('button', { name: 'Research' }),
    );

    await user.click(await screen.findByRole('button', { name: '文件操作：notes.txt' }));
    await user.click(await screen.findByRole('menuitem', { name: '移动/重命名' }));

    await user.selectOptions(screen.getByLabelText('目标目录'), '/Decisions');
    expect(screen.getByText('目标路径：/Decisions/notes.txt')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '移动文件' }));

    expect(await screen.findByRole('heading', { level: 2, name: 'notes.txt' })).toBeInTheDocument();
    expect(router.state.location.search).toContain('path=%2FDecisions');
  });

  it('creates, copies and revokes a temporary share', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    renderProjectAt(`/projects/${PROJECT_ID}/library`);
    await user.click(
      within(await screen.findByRole('table')).getByRole('button', { name: 'Research' }),
    );
    await user.click(await screen.findByRole('button', { name: 'README.md' }));
    await user.click(await screen.findByRole('button', { name: '分享' }));

    await user.click(await screen.findByRole('button', { name: '创建 5 分钟下载链接' }));
    const input = await screen.findByLabelText('下载链接');
    expect((input as HTMLInputElement).value).toContain('/files/download');

    await user.click(screen.getByRole('button', { name: '复制链接' }));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('/files/download'));

    await user.click(screen.getByRole('button', { name: '撤销分享' }));
    expect(await screen.findByText('分享已撤销，旧链接会立刻失效。')).toBeInTheDocument();
  });

  it('lists history and restores a text version as a new version', async () => {
    const user = userEvent.setup();
    renderProjectAt(`/projects/${PROJECT_ID}/library`);
    await user.click(
      within(await screen.findByRole('table')).getByRole('button', { name: 'Research' }),
    );
    await user.click(await screen.findByRole('button', { name: 'README.md' }));
    await user.click(await screen.findByRole('tab', { name: '历史版本' }));

    const history = await screen.findByRole('region', { name: '历史版本' });
    expect(within(history).getByText('v1')).toBeInTheDocument();
    await user.click(within(history).getByRole('button', { name: '恢复为新版本' }));

    await waitFor(() => {
      expect(within(history).getByText('v2')).toBeInTheDocument();
      expect(within(history).getByText('v1')).toBeInTheDocument();
    });
  });
});
