import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils/cn';

/**
 * Native select styled like the shadcn input primitives. The project uses
 * platform selects for compact filters and member/assignee pickers so no extra
 * Radix dependency is needed.
 */
function Select({ className, children, ...props }: ComponentProps<'select'>) {
  return (
    <select
      data-slot="select"
      className={cn(
        'flex h-9 w-full min-w-0 appearance-none rounded-md border border-input bg-background px-3 py-1 pr-8 text-sm shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:bg-input/30',
        'bg-no-repeat',
        className,
      )}
      style={{
        backgroundImage:
          "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='currentColor' stroke-width='1.5'%3E%3Cpath d='m3 4.5 3 3 3-3'/%3E%3C/svg%3E\")",
        backgroundPosition: 'right 10px center',
        backgroundSize: '12px',
      }}
      {...props}
    >
      {children}
    </select>
  );
}

export { Select };
