import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DeliveryStatus, MessageDeliveryStates } from '../api/types';
import { MessageDeliveries } from './message-deliveries';

function states(
  entries: readonly {
    readonly id: string;
    readonly recipient: string;
    readonly status: DeliveryStatus;
    readonly attempt?: number;
    readonly updatedAt?: string;
  }[],
): MessageDeliveryStates {
  const counts = { pending: 0, claimed: 0, completed: 0, failed: 0, cancelled: 0 };
  let claimedAt: string | null = null;
  let updatedAt: string | null = null;
  const recipients = entries.map((entry) => {
    counts[entry.status] += 1;
    if (entry.status === 'claimed') {
      claimedAt = claimedAt ?? '2026-11-04T10:00:00.000Z';
      updatedAt = entry.updatedAt ?? '2026-11-04T10:00:00.000Z';
    }
    return {
      deliveryId: entry.id,
      recipientUserId: entry.recipient,
      status: entry.status,
      attempt: entry.attempt ?? 0,
      claimedAt: entry.status === 'claimed' ? '2026-11-04T10:00:00.000Z' : null,
      updatedAt: entry.updatedAt ?? '2026-11-04T10:00:00.000Z',
    };
  });
  return {
    total: recipients.length,
    ...counts,
    claimedAt,
    updatedAt,
    recipients,
  };
}

describe('MessageDeliveries', () => {
  it('renders each dispatch status without claiming “read”', () => {
    const names = new Map([
      ['agent_peri', 'Peri'],
      ['agent_orion', 'Orion'],
      ['agent_ops', 'Ops Agent'],
    ]);

    render(
      <MessageDeliveries
        states={states([
          { id: 'd1', recipient: 'agent_peri', status: 'pending' },
          { id: 'd2', recipient: 'agent_orion', status: 'claimed' },
          { id: 'd3', recipient: 'agent_ops', status: 'completed' },
        ])}
        recipientNames={names}
        now={Date.parse('2026-11-04T10:00:30.000Z')}
      />,
    );

    const root = screen.getByTestId('message-deliveries');
    expect(root).toHaveTextContent('派发 1/3 · 处理中');
    expect(within(root).getByTestId('delivery-d1')).toHaveAttribute('data-status', 'pending');
    expect(within(root).getByTestId('delivery-d1')).toHaveTextContent('Peri · 等待处理');
    expect(within(root).getByTestId('delivery-d2')).toHaveTextContent('Orion · 处理中');
    expect(within(root).getByTestId('delivery-d3')).toHaveTextContent('Ops Agent · 已完成');
    expect(root).not.toHaveTextContent('已读');
  });

  it('shows failed and cancelled receipts', () => {
    render(
      <MessageDeliveries
        states={states([
          { id: 'd4', recipient: 'agent_peri', status: 'failed' },
          { id: 'd5', recipient: 'agent_orion', status: 'cancelled' },
        ])}
        recipientNames={new Map()}
      />,
    );

    const root = screen.getByTestId('message-deliveries');
    expect(root).toHaveTextContent('派发 0/2');
    expect(within(root).getByTestId('delivery-d4')).toHaveTextContent('未知成员 · 失败');
    expect(within(root).getByTestId('delivery-d5')).toHaveTextContent('未知成员 · 已取消');
    expect(root).not.toHaveTextContent('处理中');
  });

  it('flags a claimed delivery that has not reported for two minutes', () => {
    render(
      <MessageDeliveries
        states={states([
          {
            id: 'd6',
            recipient: 'agent_peri',
            status: 'claimed',
            updatedAt: '2026-11-04T10:00:00.000Z',
          },
        ])}
        recipientNames={new Map([['agent_peri', 'Peri']])}
        now={Date.parse('2026-11-04T10:03:00.000Z')}
      />,
    );
    expect(screen.getByTestId('delivery-d6')).toHaveTextContent('处理中未更新');
  });

  it('offers cancel for active work and retry for terminal work', () => {
    const onCancel = vi.fn();
    const onRetry = vi.fn();
    render(
      <MessageDeliveries
        states={states([
          { id: 'd7', recipient: 'agent_peri', status: 'claimed', attempt: 2 },
          { id: 'd8', recipient: 'agent_orion', status: 'failed', attempt: 1 },
        ])}
        recipientNames={
          new Map([
            ['agent_peri', 'Peri'],
            ['agent_orion', 'Orion'],
          ])
        }
        actions={{ onCancel, onRetry, busy: false }}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '取消给 Peri 的派发' }));
    expect(onCancel).toHaveBeenCalledWith('d7');
    fireEvent.click(screen.getByRole('button', { name: '重试给 Orion 的派发' }));
    expect(onRetry).toHaveBeenCalledWith('d8', 1);
  });
});
