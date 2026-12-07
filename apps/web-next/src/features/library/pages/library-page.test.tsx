import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { renderProjectAt } from '@/test/project-render';
import { getMockProjectDetail } from '@/lib/mock/project-state';
import { listMockFiles } from '@/lib/mock/library-state';
import { server } from '@/lib/mock/server';

const PROJECT_ID = 'prj_peri_close';

describe('project library', () => {
  it('renders the tree and list, navigates folders and opens markdown/text viewers', async () => {
    const user = userEvent.setup();
    const { router } = renderProjectAt(`/projects/${PROJECT_ID}/library`);

    const table = await screen.findByRole('table');
    expect(within(table).getByRole('button', { name: 'Research' })).toBeInTheDocument();
    expect(within(table).getByRole('button', { name: 'Deliverables' })).toBeInTheDocument();
    expect(screen.getByLabelText('文件排序')).toBeInTheDocument();
    expect(screen.getByText('空间已就绪')).toBeInTheDocument();

    await user.click(within(table).getByRole('button', { name: 'Research' }));
    expect(await screen.findByRole('button', { name: 'README.md' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'notes.txt' })).toBeInTheDocument();
    expect(router.state.location.search).toContain('path=%2FResearch');

    await user.click(screen.getByRole('button', { name: 'README.md' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'README.md' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: '研究记录' })).toBeInTheDocument();
    expect(router.state.location.search).toContain('file=mock_file');
    expect(screen.getByRole('link', { name: '外部资料' })).toHaveAttribute(
      'href',
      'https://example.com/research',
    );

    await user.click(screen.getByRole('button', { name: '返回列表' }));
    await user.click(await screen.findByRole('button', { name: 'notes.txt' }));
    const pre = await waitFor(() => {
      const element = document.querySelector('pre');
      if (element === null) throw new Error('Text preview missing');
      return element;
    });
    expect(pre.textContent).toContain('第一行\n第二行\n第三行');
  });

  it('searches files and opens a hit from its parent directory', async () => {
    const user = userEvent.setup();
    const { router } = renderProjectAt(`/projects/${PROJECT_ID}/library`);
    await screen.findByRole('table');

    await user.type(screen.getByLabelText('搜索资料库'), 'ADR');
    await user.click(screen.getByRole('button', { name: '搜索' }));

    expect(await screen.findByRole('heading', { name: '搜索结果' })).toBeInTheDocument();
    expect(screen.getByText(/已加载 1 条/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /adr-001\.md/ }));

    expect(
      await screen.findByRole('heading', { level: 2, name: 'adr-001.md' }),
    ).toBeInTheDocument();
    expect(router.state.location.search).toContain('path=%2FDecisions');
  });

  it('loads the next entry page through the cursor', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('*/api/files/projects/:projectId/entries', ({ params, request }) => {
        const url = new URL(request.url);
        const path = url.searchParams.get('path') ?? '/';
        const cursor = url.searchParams.get('cursor');
        const result = listMockFiles(String(params.projectId), {
          path,
          limit: 1,
          ...(cursor === null ? {} : { cursor }),
        });
        return HttpResponse.json(result);
      }),
    );

    renderProjectAt(`/projects/${PROJECT_ID}/library`);
    const firstTable = await screen.findByRole('table');
    expect(within(firstTable).getByRole('button', { name: 'Decisions' })).toBeInTheDocument();
    expect(
      within(firstTable).queryByRole('button', { name: 'Deliverables' }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '加载更多' }));
    expect(
      within(await screen.findByRole('table')).getByRole('button', { name: 'Deliverables' }),
    ).toBeInTheDocument();
  });

  it('recovers from a 503 by retrying library provisioning', async () => {
    const user = userEvent.setup();
    let unavailable = true;
    server.use(
      http.get('*/api/files/projects/:projectId/entries', ({ params, request }) => {
        if (unavailable) {
          return HttpResponse.json(
            { error: { code: 'UNAVAILABLE', message: 'Project library is provisioning' } },
            { status: 503 },
          );
        }
        const url = new URL(request.url);
        return HttpResponse.json(
          listMockFiles(String(params.projectId), {
            path: url.searchParams.get('path') ?? '/',
          }),
        );
      }),
    );

    renderProjectAt(`/projects/${PROJECT_ID}/library`);
    expect(await screen.findByText('Library 暂时不可用')).toBeInTheDocument();
    unavailable = false;
    await user.click(screen.getByRole('button', { name: '重试初始化' }));

    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(screen.getByText('空间已就绪')).toBeInTheDocument();
  });

  it('keeps a viewer read-only across the list and viewer', async () => {
    const user = userEvent.setup();
    const detail = getMockProjectDetail(PROJECT_ID);
    if (detail === null) throw new Error('Project fixture missing');
    server.use(
      http.get('*/api/projects/:projectId', () =>
        HttpResponse.json({
          ...detail,
          project: { ...detail.project, role: 'viewer' },
        }),
      ),
    );

    renderProjectAt(`/projects/${PROJECT_ID}/library`);
    const table = await screen.findByRole('table');
    expect(screen.queryByRole('button', { name: '上传' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '新建文本' })).not.toBeInTheDocument();
    expect(screen.getAllByText('只读').length).toBeGreaterThan(0);

    await user.click(within(table).getByRole('button', { name: 'Research' }));
    await user.click(await screen.findByRole('button', { name: 'README.md' }));

    expect(await screen.findByText(/只读：viewer/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '编辑' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '移动' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '分享' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '下载原文' })).toBeInTheDocument();
  });

  it('opens the directory sheet on narrow layouts', async () => {
    const user = userEvent.setup();
    renderProjectAt(`/projects/${PROJECT_ID}/library`);
    await screen.findByRole('table');

    await user.click(screen.getByRole('button', { name: '打开目录树' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '资料库目录' })).toBeInTheDocument();
  });
});
