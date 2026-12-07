import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderProjectAt } from '@/test/project-render';

describe('project groups page', () => {
  it('lists linked rooms with member count, recent message and status', async () => {
    renderProjectAt('/projects/prj_peri_close/groups');

    const link = await screen.findByRole('link', { name: /Peri 近端收口（非 V6）/ });
    expect(link).toHaveAttribute('href', '/messages/room_peri_close');
    await waitFor(() => {
      expect(link.textContent).toContain('两边 CI');
    });
    expect(link.textContent).toContain('5 名成员');
    expect(link.textContent).toContain('进行中');
    expect(link.textContent).toContain('群聊');
  });

  it('explains the path to create a group instead of offering unsupported linking', async () => {
    renderProjectAt('/projects/prj_docs/groups');

    expect(await screen.findByText('这个项目还没有关联群聊')).toBeInTheDocument();
    expect(screen.getByText(/建群需要在创建项目时勾选「同时创建项目群聊」/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /创建群聊|关联已有群/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /打开消息/ })).not.toBeInTheDocument();
  });
});
