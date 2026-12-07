import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderProjectAt } from '@/test/project-render';

describe('my tasks', () => {
  it('lists assigned tasks across projects and filters by project/status', async () => {
    const user = userEvent.setup();
    renderProjectAt('/tasks');

    expect(await screen.findByRole('heading', { level: 1, name: '我的任务' })).toBeInTheDocument();
    expect(await screen.findByText('补项目成员页测试')).toBeInTheDocument();
    expect(screen.queryByText('整理迁移清单')).not.toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: '我创建' }));
    expect(await screen.findByText('整理迁移清单')).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('按项目筛选'), 'prj_web_next');
    await waitFor(() => {
      expect(screen.getByText('补项目成员页测试')).toBeInTheDocument();
      expect(screen.queryByText('整理迁移清单')).not.toBeInTheDocument();
    });

    await user.selectOptions(screen.getByLabelText('按状态筛选'), 'done');
    expect(await screen.findByText('没有符合条件的任务')).toBeInTheDocument();
  });

  it('hides a task for the current user only', async () => {
    const user = userEvent.setup();
    renderProjectAt('/tasks');

    const row = await screen.findByText('补项目成员页测试');
    expect(row).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '仅对自己隐藏：补项目成员页测试' }));

    await waitFor(() => {
      expect(screen.queryByRole('link', { name: '补项目成员页测试' })).not.toBeInTheDocument();
    });
    expect(screen.getByText('数据保留条款复核')).toBeInTheDocument();
  });

  it('opens a task detail from the list', async () => {
    const user = userEvent.setup();
    const { router } = renderProjectAt('/tasks');

    const link = await screen.findByRole('link', { name: '补项目成员页测试' });
    await user.click(link);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/tasks/task_member_tests');
    });
    expect(
      await screen.findByRole('heading', { level: 1, name: '补项目成员页测试' }),
    ).toBeInTheDocument();
  });

  it('shows the blocked and finished tabs from the server filters', async () => {
    const user = userEvent.setup();
    renderProjectAt('/tasks');

    await screen.findByText('补项目成员页测试');
    await user.click(screen.getByRole('tab', { name: '受阻' }));
    expect(await screen.findByText('数据保留条款复核')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: '已结束' }));
    expect(await screen.findByText('关闭旧工单')).toBeInTheDocument();
    expect(
      within(screen.getByRole('tablist')).getByRole('tab', { name: '已结束' }),
    ).toHaveAttribute('aria-selected', 'true');
  });
});
