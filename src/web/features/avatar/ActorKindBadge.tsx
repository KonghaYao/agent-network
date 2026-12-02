import './actor-kind-badge.css';

export interface ActorKindBadgeProps {
  kind: 'human' | 'agent';
  className?: string;
}

const LABEL: Record<ActorKindBadgeProps['kind'], string> = {
  human: '人',
  agent: 'Agent',
};

const ARIA_LABEL: Record<ActorKindBadgeProps['kind'], string> = {
  human: '人类',
  agent: 'Agent',
};

/** 姓名后的类型标签：纯展示，不抢点击与焦点。 */
export function ActorKindBadge({ kind, className }: ActorKindBadgeProps) {
  return (
    <span
      className={['actor-kind-badge', className].filter(Boolean).join(' ')}
      data-actor-kind={kind}
      aria-label={ARIA_LABEL[kind]}
      title={ARIA_LABEL[kind]}
    >
      {LABEL[kind]}
    </span>
  );
}
