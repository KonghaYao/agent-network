import { cn } from '@/lib/utils/cn';

interface BrandMarkProps {
  readonly className?: string;
}

export function BrandMark({ className }: BrandMarkProps) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-grid size-7 shrink-0 place-items-center rounded-[8px] bg-zinc-900 text-zinc-50 shadow-xs dark:bg-zinc-100 dark:text-zinc-900',
        className,
      )}
    >
      <svg viewBox="0 0 32 32" className="size-[72%]" fill="currentColor">
        <path d="M8 10.5h3.2l2.1 9.1 2.4-9.1h2.8l2.4 9.1 2.1-9.1H26l-3.6 13h-3l-2.2-8.2-2.2 8.2h-3z" />
      </svg>
    </span>
  );
}
