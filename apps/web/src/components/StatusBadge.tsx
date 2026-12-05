import { STATUS_META } from '../lib/board-rules.ts';
import type { TaskStatus } from '../lib/project-api.ts';

export function StatusBadge({
  status,
  hint = false,
}: {
  readonly status: TaskStatus;
  readonly hint?: boolean;
}) {
  const meta = STATUS_META[status];
  return (
    <span className={`status-badge status-${status}`} title={hint ? meta.hint : undefined}>
      <span aria-hidden="true">{meta.icon}</span>
      <span>{meta.label}</span>
    </span>
  );
}
