import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import type { ContactTagView } from '@/lib/api/types';
import { cn } from '@/lib/utils/cn';
import { primaryDisplayName } from '../lib/annotations';

interface ContactTagChipsProps {
  readonly tags: readonly ContactTagView[];
  readonly limit?: number;
  readonly className?: string;
  readonly emptyText?: string;
}

export function ContactTagChips({ tags, limit, className, emptyText }: ContactTagChipsProps) {
  const visible = limit === undefined ? tags : tags.slice(0, limit);
  const hidden = tags.length - visible.length;
  if (tags.length === 0) {
    return emptyText === undefined ? null : (
      <span className={cn('text-[11px] text-muted-foreground', className)}>{emptyText}</span>
    );
  }

  return (
    <span className={cn('flex flex-wrap items-center gap-1', className)}>
      {visible.map((tag) => (
        <Badge
          key={tag.id}
          variant="muted"
          className="h-5 max-w-32 rounded-full px-1.5 text-[10px] font-normal"
        >
          <span className="truncate">{tag.name}</span>
        </Badge>
      ))}
      {hidden > 0 ? (
        <span className="text-[10px] text-muted-foreground tabular-nums">+{String(hidden)}</span>
      ) : null}
    </span>
  );
}

interface AnnotatedNameProps {
  readonly displayName: string;
  readonly remark: string | null;
  readonly className?: string;
  readonly nameClassName?: string;
  readonly originalClassName?: string;
  readonly trailing?: ReactNode;
}

/**
 * Show the owner's private remark first, then the real name under it. The
 * real name stays visible so a remark never hides who the person actually is.
 */
export function AnnotatedName({
  displayName,
  remark,
  className,
  nameClassName,
  originalClassName,
  trailing,
}: AnnotatedNameProps) {
  return (
    <span className={cn('flex min-w-0 flex-col', className)}>
      <span className="flex min-w-0 items-center gap-1.5">
        <span className={cn('truncate font-medium', nameClassName)}>
          {primaryDisplayName(displayName, remark)}
        </span>
        {trailing}
      </span>
      {remark === null || remark.length === 0 ? null : (
        <span
          className={cn(
            'truncate text-[11px] font-normal text-muted-foreground',
            originalClassName,
          )}
        >
          原名：{displayName}
        </span>
      )}
    </span>
  );
}
