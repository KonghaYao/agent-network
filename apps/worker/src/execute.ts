import type { Delivery } from '@webots/sdk';
import type { WorkerConfig } from './config.ts';
import type { DeliveryControl } from './delivery-control.ts';
import { errorCode, LeaseKeeper } from './lease.ts';
import { WorkerMcpClient } from './mcp.ts';
import type { WorkerRunState } from './state.ts';
import { finalizeTaskDone, verifyWorkerOutput } from './verify.ts';
import {
  runWorkerSession,
  WorkerSessionError,
  type WorkerSessionResult,
} from './worker-session.ts';

export interface ExecuteOptions {
  readonly config: WorkerConfig;
  readonly token: string;
  readonly delivery: Delivery;
  readonly control: DeliveryControl;
  readonly state: WorkerRunState;
  readonly lease: LeaseKeeper;
  readonly log: (event: string, fields?: Record<string, unknown>) => void;
}

export interface ExecuteResult {
  readonly status: 'completed' | 'failed';
  readonly reason: string | null;
  readonly session: WorkerSessionResult | null;
  readonly verification: Record<string, unknown> | null;
  readonly finalTaskStatus: string | null;
}

/**
 * One delivery: real Swarm turn, independent Board/Files/Network verification,
 * then finish. The host never trusts the model's final text as evidence.
 */
export async function executeDelivery(options: ExecuteOptions): Promise<ExecuteResult> {
  const { config, token, delivery, control, state, lease, log } = options;
  let session: WorkerSessionResult | null = null;
  let verify: WorkerMcpClient | null = null;

  try {
    session = await runWorkerSession({
      config,
      token,
      delivery,
      workerUserId: delivery.recipientUserId,
      state,
      lease,
      log,
    });
    if (lease.lost) {
      throw new WorkerSessionError('lease_lost', lease.reason);
    }

    verify = await WorkerMcpClient.connect(
      config.verifyMcpUrl,
      token,
      'webots-worker-verify',
    );
    const result = await verifyWorkerOutput(verify, {
      deliveryId: delivery.id,
      taskId: delivery.originId,
      workerUserId: delivery.recipientUserId,
    });
    log('worker_verification', {
      delivery_id: delivery.id,
      task_id: delivery.originId,
      ok: result.ok,
      issues: result.issues,
      file_ref_id: result.fileRefId,
      todo_id: result.todoId,
      receipt_message_id: result.receiptMessageId,
      task_status: result.taskStatus,
    });

    if (!result.ok) {
      const reason = truncate(
        `worker_no_task_update: ${result.issues.join(',') || 'unknown'}`,
        1000,
      );
      await control.finish(lease.delivery, 'failed', reason);
      log('worker_delivery_failed', {
        delivery_id: delivery.id,
        attempt: lease.delivery.attempt,
        reason,
      });
      return {
        status: 'failed',
        reason,
        session,
        verification: { ...result },
        finalTaskStatus: null,
      };
    }

    const report = truncate(
      JSON.stringify({
        delivery_id: delivery.id,
        task_id: delivery.originId,
        worker_user_id: delivery.recipientUserId,
        file_ref_id: result.fileRefId,
        todo_id: result.todoId,
        receipt_message_id: result.receiptMessageId,
        session_id: session.rootSessionId,
        turn_id: session.turnId,
      }),
      1000,
    );
    const finished = await control.finish(lease.delivery, 'completed', report);
    log('worker_delivery_completed', {
      delivery_id: finished.id,
      attempt: finished.attempt,
      status: finished.status,
    });

    const finalized = await finalizeTaskDone(verify, {
      taskId: delivery.originId,
      expectedAssignmentRevision: null,
    });
    log('worker_task_finalized', {
      delivery_id: delivery.id,
      task_id: delivery.originId,
      status: finalized.status,
      error: finalized.error,
    });

    return {
      status: 'completed',
      reason: null,
      session,
      verification: { ...result },
      finalTaskStatus: finalized.status,
    };
  } catch (error) {
    if (error instanceof WorkerSessionError && error.code === 'lease_lost') {
      throw error;
    }
    const reason =
      error instanceof WorkerSessionError
        ? error.code
        : `worker_${errorCode(error).toLowerCase()}`;
    if (!lease.lost) {
      try {
        await control.finish(lease.delivery, 'failed', truncate(reason, 1000));
      } catch (finishError) {
        log('worker_failure_finish_rejected', {
          delivery_id: delivery.id,
          code: errorCode(finishError),
        });
        throw finishError;
      }
    }
    log('worker_delivery_failed', {
      delivery_id: delivery.id,
      attempt: lease.delivery.attempt,
      reason,
      error_code: errorCode(error),
    });
    return {
      status: 'failed',
      reason,
      session,
      verification: null,
      finalTaskStatus: null,
    };
  } finally {
    lease.stop();
    await verify?.close().catch(() => undefined);
  }
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max);
}
