import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import type { FileReadResult, FileWriteResult } from '@/lib/api/types';
import { server } from '@/lib/mock/server';
import { FileEditor } from './file-editor';

const baseFile: FileReadResult = {
  space: {
    id: 'space_prj',
    projectId: 'prj_mock',
    roomId: null,
    organizationId: 'org_peri',
    purpose: 'library',
    status: 'ready',
    template: ['/Research', '/Decisions', '/Deliverables'],
    readyAt: '2026-01-01T00:00:00.000Z',
    lastError: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  fileRefId: 'ref_v1',
  fileId: 'file_edit',
  versionId: 'v1',
  versionSeq: 1,
  revision: 1,
  path: '/Research/notes.md',
  name: 'notes.md',
  mediaType: 'text/markdown',
  sizeBytes: 10,
  hash: 'hash_v1',
  authorUserId: 'user_mock',
  authorActorId: 'actor_mock',
  authorName: '测试用户',
  metadata: {},
  createdAt: '2026-01-01T00:00:00.000Z',
  encoding: 'utf8',
  contentText: '原始内容',
  download: null,
};

function latestFile(): FileReadResult {
  return {
    ...baseFile,
    fileRefId: 'ref_v2',
    versionId: 'v2',
    versionSeq: 2,
    revision: 2,
    sizeBytes: 12,
    hash: 'hash_v2',
    contentText: '远端最新内容',
    createdAt: '2026-01-02T00:00:00.000Z',
  };
}

function writeResult(): FileWriteResult {
  return {
    space: baseFile.space,
    entry: {
      id: 'entry_file_edit',
      kind: 'file',
      name: 'notes.md',
      path: '/Research/notes.md',
      revision: 3,
      createdAt: '2026-01-03T00:00:00.000Z',
      fileId: 'file_edit',
      versionId: 'v3',
      versionSeq: 3,
      hash: 'hash_v3',
      sizeBytes: 12,
      mediaType: 'text/markdown',
      authorUserId: 'user_mock',
      authorActorId: 'actor_mock',
      authorName: '测试用户',
      expiresAt: null,
    },
    fileRefId: 'ref_v3',
    created: false,
  };
}

describe('FileEditor', () => {
  it('keeps local input on a stale revision and saves it on top of the latest version', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    const writes: Record<string, unknown>[] = [];

    server.use(
      http.get('*/api/files/projects/:projectId/files/:fileId', () =>
        HttpResponse.json(latestFile()),
      ),
      http.post('*/api/files/projects/:projectId/writes', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        writes.push(body);
        if (body.base_version === 'v1') {
          return HttpResponse.json(
            {
              error: {
                code: 'STALE_REVISION',
                message: 'base_version does not match the current head',
                details: [{ field: 'base_version', reason: 'current_head:v2' }],
              },
            },
            { status: 409 },
          );
        }
        return HttpResponse.json(writeResult());
      }),
    );

    render(
      <FileEditor projectId="prj_mock" file={baseFile} onCancel={vi.fn()} onSaved={onSaved} />,
    );

    const textarea = screen.getByLabelText('文件内容');
    fireEvent.change(textarea, { target: { value: '本地修改' } });
    await user.click(screen.getByRole('button', { name: '保存新版本' }));

    expect(await screen.findByText(/远端已有 v2/)).toBeInTheDocument();
    expect(screen.getByLabelText('文件内容')).toHaveValue('本地修改');
    expect(screen.getByLabelText('远端最新内容')).toHaveTextContent('远端最新内容');

    await user.click(screen.getByRole('button', { name: '用本地内容基于最新保存' }));

    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ fileRefId: 'ref_v3' }));
    });
    expect(writes).toHaveLength(2);
    expect(writes[0]).toMatchObject({
      file_id: 'file_edit',
      base_version: 'v1',
      text: '本地修改',
    });
    expect(writes[1]).toMatchObject({
      file_id: 'file_edit',
      base_version: 'v2',
      text: '本地修改',
    });
    expect(typeof writes[1]?.request_id).toBe('string');
  });
});
