import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MemberTable } from '@/features/members/components/member-table';
import { seedMockTag } from '@/lib/mock/contact-state';
import { mockMe } from '@/lib/mock/fixtures';
import { getMockProjectDetail } from '@/lib/mock/project-state';
import type { ContactAnnotationView } from '@/lib/api/types';
import { renderAtPath } from '@/test/render';

const PROJECT_ID = 'prj_peri_close';

describe('member table annotations', () => {
  it('shows remark priority, original name, tags and an edit action', async () => {
    const detail = getMockProjectDetail(PROJECT_ID);
    if (detail === null) throw new Error('Mock project detail missing');
    const member = detail.members.find((row) => row.userId === 'user_lin_ke');
    if (member === undefined) throw new Error('Mock member missing');
    const tag = seedMockTag('合作伙伴');
    const annotations = new Map<string, ContactAnnotationView>([
      [
        'user_lin_ke',
        {
          userId: 'user_lin_ke',
          remark: '林可 · 设计',
          tags: [{ id: tag.id, name: tag.name }],
        },
      ],
    ]);
    const onEditAnnotation = vi.fn();

    const user = userEvent.setup();
    renderAtPath(
      <MemberTable
        members={detail.members}
        actorRole="owner"
        currentUserId={mockMe.user.id}
        ownerCount={1}
        canManage
        busyUserId={null}
        annotations={annotations}
        onRoleChange={() => undefined}
        onRemove={() => undefined}
        onEditAnnotation={onEditAnnotation}
      />,
      { path: '/projects/:projectId/members', initialEntry: `/projects/${PROJECT_ID}/members` },
    );

    const table = await screen.findByRole('table');
    expect(within(table).getByText('林可 · 设计')).toBeInTheDocument();
    expect(within(table).getByText('原名：林可')).toBeInTheDocument();
    expect(within(table).getByText('合作伙伴')).toBeInTheDocument();

    await user.click(within(table).getByRole('button', { name: '编辑备注与标签：林可' }));
    expect(onEditAnnotation).toHaveBeenCalledWith(member);
  });
});
