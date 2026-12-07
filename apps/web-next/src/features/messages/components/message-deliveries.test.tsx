import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { DeliveryStatus, MessageDelivery } from '../api/types';
import { MessageDeliveries } from './message-deliveries';

function makeDelivery(
  id: string,
  recipientUserId: string,
  status: DeliveryStatus,
): MessageDelivery {
  return {
    id,
    recipientUserId,
    originKind: 'message',
    originId: 'msg_1',
    sourceMessageId: 'msg_1',
    roomId: 'room_test',
    status,
    attempt: 0,
    maxAttempts: 3,
    claimId: null,
    claimedByUserId: null,
    claimedByDeviceId: null,
    claimedByConnectionId: null,
    claimedAt: null,
    leaseExpiresAt: null,
    nextAttemptAt: null,
    lastError: null,
    completedAt: null,
    cancelledAt: null,
    createdAt: '2026-11-04T10:00:00.000Z',
    updatedAt: '2026-11-04T10:00:00.000Z',
  };
}

describe('MessageDeliveries', () => {
  it('renders each dispatch status without claiming “read”', () => {
    const deliveries = [
      makeDelivery('d1', 'agent_peri', 'pending'),
      makeDelivery('d2', 'agent_orion', 'claimed'),
      makeDelivery('d3', 'agent_ops', 'completed'),
    ];
    const names = new Map([
      ['agent_peri', 'Peri'],
      ['agent_orion', 'Orion'],
      ['agent_ops', 'Ops Agent'],
    ]);

    render(<MessageDeliveries deliveries={deliveries} recipientNames={names} />);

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
        deliveries={[
          makeDelivery('d4', 'agent_peri', 'failed'),
          makeDelivery('d5', 'agent_orion', 'cancelled'),
        ]}
        recipientNames={new Map()}
      />,
    );

    const root = screen.getByTestId('message-deliveries');
    expect(root).toHaveTextContent('派发 0/2');
    expect(within(root).getByTestId('delivery-d4')).toHaveTextContent('未知成员 · 失败');
    expect(within(root).getByTestId('delivery-d5')).toHaveTextContent('未知成员 · 已取消');
    expect(root).not.toHaveTextContent('处理中');
  });
});
