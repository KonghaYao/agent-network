import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ContactsPage } from '@/features/contacts/pages/contacts-page';
import {
  listMockTags,
  respondMockContactRequest,
  seedMockAnnotation,
  seedMockContactRequest,
  seedMockTag,
  updateMockAnnotation,
} from '@/lib/mock/contact-state';
import { getRoomDetail } from '@/lib/mock/network-state';
import { server } from '@/lib/mock/server';
import { createTestQueryClient } from '@/test/render';

function renderContacts() {
  const queryClient = createTestQueryClient();
  const router = createMemoryRouter(
    [
      { path: '/contacts', element: <ContactsPage /> },
      { path: '/messages/:roomId', element: <div>会话页面</div> },
    ],
    { initialEntries: ['/contacts'] },
  );

  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  );

  return { queryClient, router };
}

describe('contacts page', () => {
  it('lists contacts with remark priority, tags, search and tag filters', async () => {
    const partner = seedMockTag('合作伙伴');
    const important = seedMockTag('重点');
    seedMockAnnotation('user_lin_ke', {
      remark: '林可 · 设计',
      tagIds: [partner.id, important.id],
    });

    const user = userEvent.setup();
    renderContacts();

    expect(await screen.findByText('林可 · 设计')).toBeInTheDocument();
    expect(screen.getByText('原名：林可')).toBeInTheDocument();
    expect(screen.getAllByText('陈默').length).toBeGreaterThan(0);
    expect(screen.getAllByText('合作伙伴').length).toBeGreaterThan(0);

    const search = screen.getByLabelText('搜索联系人、备注或标签');
    await user.type(search, '陈默');
    expect(
      within(screen.getByRole('list', { name: '联系人列表' })).getAllByText('陈默').length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText('林可 · 设计')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '清空联系人搜索' }));
    expect(await screen.findByText('林可 · 设计')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /合作伙伴/ }));
    expect(screen.getByText('林可 · 设计')).toBeInTheDocument();
    expect(screen.queryAllByText('陈默')).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: /合作伙伴/ }));
    expect((await screen.findAllByText('陈默')).length).toBeGreaterThan(0);
  });

  it('saves the expected remark and tag payload and refreshes the list', async () => {
    const partner = seedMockTag('合作伙伴');
    const important = seedMockTag('重点');
    seedMockAnnotation('user_lin_ke', {
      remark: '林可 · 设计',
      tagIds: [partner.id],
    });

    let putPath: string | null = null;
    let putBody: Record<string, unknown> | null = null;
    server.use(
      http.put('*/api/network/annotations/:userId', async ({ params, request }) => {
        putPath = `/api/network/annotations/${String(params['userId'])}`;
        putBody = (await request.json()) as Record<string, unknown>;
        const annotation = updateMockAnnotation(String(params['userId']), {
          remark: putBody['remark'] as string | null,
          tagIds: putBody['tagIds'] as string[],
        });
        return HttpResponse.json({ annotation });
      }),
    );

    const user = userEvent.setup();
    renderContacts();
    await screen.findByText('林可 · 设计');

    await user.click(screen.getByRole('button', { name: '编辑备注与标签：林可' }));
    const dialog = await screen.findByRole('dialog', { name: '备注与标签' });
    const remark = within(dialog).getByLabelText('备注');
    await user.clear(remark);
    await user.type(remark, '林可 · 设计负责人');
    await user.click(within(dialog).getByRole('button', { name: '重点' }));
    await user.click(within(dialog).getByRole('button', { name: '保存' }));

    await waitFor(() => {
      expect(putPath).toBe('/api/network/annotations/user_lin_ke');
      expect(putBody).toEqual({
        remark: '林可 · 设计负责人',
        tagIds: [partner.id, important.id],
      });
    });

    expect(await screen.findByText('林可 · 设计负责人')).toBeInTheDocument();
    expect(screen.getByText('原名：林可')).toBeInTheDocument();
  });

  it('creates a tag inside the annotation dialog without closing or losing the remark', async () => {
    seedMockAnnotation('user_lin_ke', { remark: '林可 · 设计' });

    let putBody: Record<string, unknown> | null = null;
    server.use(
      http.put('*/api/network/annotations/:userId', async ({ params, request }) => {
        putBody = (await request.json()) as Record<string, unknown>;
        const annotation = updateMockAnnotation(String(params['userId']), {
          remark: putBody['remark'] as string | null,
          tagIds: putBody['tagIds'] as string[],
        });
        return HttpResponse.json({ annotation });
      }),
    );

    const user = userEvent.setup();
    renderContacts();
    await screen.findByText('林可 · 设计');

    await user.click(screen.getByRole('button', { name: '编辑备注与标签：林可' }));
    const dialog = await screen.findByRole('dialog', { name: '备注与标签' });
    const remark = within(dialog).getByLabelText('备注');
    await user.clear(remark);
    await user.type(remark, '林可 · 内联标签');

    await user.click(within(dialog).getByText('标签管理', { selector: 'summary' }));
    await user.type(within(dialog).getByLabelText('新标签名'), '内联标签');
    await user.click(within(dialog).getByRole('button', { name: '创建' }));

    expect(await within(dialog).findByRole('button', { name: '内联标签' })).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: '备注与标签' })).toBeInTheDocument();
    expect(within(dialog).getByLabelText('备注')).toHaveValue('林可 · 内联标签');

    const created = listMockTags().find((tag) => tag.name === '内联标签');
    expect(created).toBeDefined();

    await user.click(within(dialog).getByRole('button', { name: '内联标签' }));
    await user.click(within(dialog).getByRole('button', { name: '保存' }));

    await waitFor(() => {
      expect(putBody).toEqual({
        remark: '林可 · 内联标签',
        tagIds: [created?.id],
      });
    });
    expect(await screen.findByText('林可 · 内联标签')).toBeInTheDocument();
  });

  it('creates tags, reports duplicates and deletes with a global warning', async () => {
    const user = userEvent.setup();
    renderContacts();
    await screen.findAllByText('陈默');

    await user.click(screen.getByRole('button', { name: '标签管理' }));
    const manager = await screen.findByRole('dialog', { name: '标签管理' });
    const nameInput = within(manager).getByLabelText('新标签名');
    await user.type(nameInput, '合作伙伴');
    await user.click(within(manager).getByRole('button', { name: '创建' }));
    expect(await within(manager).findByText('合作伙伴')).toBeInTheDocument();

    await user.type(nameInput, '合作伙伴');
    await user.click(within(manager).getByRole('button', { name: '创建' }));
    expect(await within(manager).findByText('标签名已存在，请换一个名称。')).toBeInTheDocument();

    await user.click(within(manager).getByRole('button', { name: '删除标签 合作伙伴' }));
    expect(await screen.findByText(/会从所有联系人移除该标签/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '删除标签' }));
    await waitFor(() => {
      expect(within(manager).getByText('还没有标签，先创建一个。')).toBeInTheDocument();
    });
  });

  it('loads annotations in batches of at most 50 and merges them for display', async () => {
    const contacts = Array.from({ length: 55 }, (_, index) => ({
      userId: `user_${String(index).padStart(2, '0')}`,
      displayName: `成员 ${String(index)}`,
      kind: 'human' as const,
    }));
    const batchSizes: number[] = [];

    server.use(
      http.get('*/api/network/contacts', () => HttpResponse.json({ contacts })),
      http.get('*/api/network/annotations', ({ request }) => {
        const raw = new URL(request.url).searchParams.get('userIds') ?? '';
        const ids = raw.split(',').filter((id) => id.length > 0);
        batchSizes.push(ids.length);
        return HttpResponse.json({
          annotations: ids.map((id) => ({
            userId: id,
            remark: `备注 ${id.slice('user_'.length)}`,
            tags: [],
          })),
        });
      }),
    );

    renderContacts();

    expect(await screen.findByText('备注 00')).toBeInTheDocument();
    expect(await screen.findByText('备注 54')).toBeInTheDocument();
    expect([...batchSizes].sort((left, right) => left - right)).toEqual([5, 50]);
  });

  it('opens a direct conversation from a contact row', async () => {
    let directBody: Record<string, unknown> | null = null;
    const room = getRoomDetail('room_lin_ke');
    if (room === null) throw new Error('Mock room missing');
    server.use(
      http.post('*/api/network/rooms/direct', async ({ request }) => {
        directBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ room });
      }),
    );

    const user = userEvent.setup();
    renderContacts();
    await user.click(await screen.findByRole('button', { name: '与 林可 发起私聊' }));

    await waitFor(() => {
      expect(directBody).toEqual({ peerUserId: 'user_lin_ke' });
    });
    expect(await screen.findByText('会话页面')).toBeInTheDocument();
  });

  it('shows a load error and keeps the old remark when saving is forbidden', async () => {
    seedMockAnnotation('user_lin_ke', { remark: '林可 · 设计' });
    server.use(
      http.put('*/api/network/annotations/:userId', () =>
        HttpResponse.json({ error: { code: 'FORBIDDEN', message: 'Forbidden' } }, { status: 403 }),
      ),
    );

    const user = userEvent.setup();
    renderContacts();
    await screen.findByText('林可 · 设计');

    await user.click(screen.getByRole('button', { name: '编辑备注与标签：林可' }));
    const dialog = await screen.findByRole('dialog', { name: '备注与标签' });
    const remark = within(dialog).getByLabelText('备注');
    await user.clear(remark);
    await user.type(remark, '不能保存的备注');
    await user.click(within(dialog).getByRole('button', { name: '保存' }));

    expect(await within(dialog).findByText('没有权限修改该备注或标签。')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(await screen.findByText('林可 · 设计')).toBeInTheDocument();
  });

  it('shows a contacts load error with retry', async () => {
    server.use(
      http.get('*/api/network/contacts', () =>
        HttpResponse.json(
          { error: { code: 'FORBIDDEN', message: '联系人目录不可用' } },
          { status: 403 },
        ),
      ),
    );

    renderContacts();
    expect(await screen.findByText('联系人加载失败')).toBeInTheDocument();
    expect(screen.getByText('联系人目录不可用')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });

  it('sends a contact request to a directory candidate', async () => {
    server.use(
      http.get('*/api/agents/people', () =>
        HttpResponse.json({
          people: [
            { userId: 'user_grok_build', displayName: 'Grok Build', avatarUrl: null },
            { userId: 'user_mira', displayName: 'Mira', avatarUrl: null },
          ],
        }),
      ),
      http.get('*/api/agents', () => HttpResponse.json({ agents: [] })),
    );

    let requestBody: Record<string, unknown> | null = null;
    server.use(
      http.post('*/api/network/contact-requests', async ({ request }) => {
        requestBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          request: {
            id: 'request_sent',
            requesterUserId: 'user_grok_build',
            requesterDisplayName: 'Grok Build',
            recipientUserId: 'user_mira',
            recipientDisplayName: 'Mira',
            message: null,
            status: 'pending',
            createdAt: new Date().toISOString(),
            respondedAt: null,
          },
          replayed: false,
        });
      }),
    );

    const user = userEvent.setup();
    renderContacts();
    await screen.findAllByText('陈默');

    await user.click(screen.getByRole('button', { name: '添加联系人' }));
    const dialog = await screen.findByRole('dialog', { name: '添加联系人' });
    expect(await within(dialog).findByText('Mira')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '发送请求' }));

    await waitFor(() => {
      expect(requestBody).toEqual({ targetUserId: 'user_mira', message: null });
    });
  });

  it('accepts an incoming request and adds the requester to contacts', async () => {
    seedMockContactRequest({
      requesterUserId: 'user_mira',
      requesterDisplayName: 'Mira',
      recipientUserId: 'user_grok_build',
      recipientDisplayName: 'Grok Build',
      message: '想请教设计系统的问题',
    });

    let acceptPath: string | null = null;
    server.use(
      http.post('*/api/network/contact-requests/:requestId/accept', ({ params }) => {
        acceptPath = `/api/network/contact-requests/${String(params['requestId'])}/accept`;
        return HttpResponse.json(respondMockContactRequest(String(params['requestId']), 'accept'));
      }),
    );

    const user = userEvent.setup();
    renderContacts();
    await screen.findAllByText('陈默');

    await user.click(screen.getByRole('tab', { name: /请求/ }));
    expect(await screen.findByText('Mira')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '接受' }));

    await waitFor(() => {
      expect(acceptPath).toBe('/api/network/contact-requests/request_1/accept');
    });

    await user.click(screen.getByRole('tab', { name: /^联系人/ }));
    expect(await screen.findByText('Mira')).toBeInTheDocument();
  });
});
