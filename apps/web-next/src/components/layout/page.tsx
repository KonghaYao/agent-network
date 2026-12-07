import type { ReactNode } from 'react';
import { CircleAlert, CircleCheck, LoaderCircle, type LucideIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils/cn';

interface PageCanvasProps {
  readonly children: ReactNode;
}

export function PageCanvas({ children }: PageCanvasProps) {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-7 p-5 sm:p-7 lg:p-9">{children}</div>
  );
}

interface PageIntroProps {
  readonly icon: LucideIcon;
  readonly eyebrow: string;
  readonly title: string;
  readonly description: string;
  readonly badge?: string;
  readonly actions?: ReactNode;
}

export function PageIntro({
  icon: Icon,
  eyebrow,
  title,
  description,
  badge = '第一里程碑',
  actions,
}: PageIntroProps) {
  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="flex min-w-0 items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl border bg-card text-muted-foreground shadow-xs">
          <Icon className="size-5" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[10px] font-medium tracking-wider text-muted-foreground uppercase">
              {eyebrow}
            </span>
            <Badge
              variant="outline"
              className="h-5 rounded px-1.5 text-[10px] font-normal text-muted-foreground"
            >
              {badge}
            </Badge>
          </div>
          <h2 className="mt-1 text-2xl font-semibold tracking-tight">{title}</h2>
          <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            {description}
          </p>
        </div>
      </div>
      {actions === undefined ? null : <div className="shrink-0">{actions}</div>}
    </header>
  );
}

interface ApiStatusProps {
  readonly endpoint: string;
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly detail: string;
}

export function ApiStatus({ endpoint, isPending, isError, detail }: ApiStatusProps) {
  return (
    <span className="inline-flex h-7 items-center gap-1.5 rounded-full border bg-card px-2.5 text-[10px] whitespace-nowrap text-muted-foreground shadow-xs">
      {isPending ? (
        <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
      ) : isError ? (
        <CircleAlert className="size-3 text-destructive" aria-hidden="true" />
      ) : (
        <CircleCheck className="size-3 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
      )}
      <code className="text-[10px]">{endpoint}</code>
      <span aria-hidden="true">·</span>
      <span>{isPending ? '读取中' : isError ? '不可用' : detail}</span>
    </span>
  );
}

interface MetricCardProps {
  readonly label: string;
  readonly value: string;
  readonly hint: string;
}

export function MetricCard({ label, value, hint }: MetricCardProps) {
  return (
    <div className="rounded-xl border bg-card p-4 shadow-xs">
      <p className="text-[11px] font-medium text-muted-foreground">{label}</p>
      <p className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
      <p className="mt-1 text-[11px] text-muted-foreground">{hint}</p>
    </div>
  );
}

interface NextStep {
  readonly title: string;
  readonly description: string;
}

interface NextStepListProps {
  readonly title: string;
  readonly description: string;
  readonly items: readonly NextStep[];
}

export function NextStepList({ title, description, items }: NextStepListProps) {
  return (
    <section className="flex flex-col gap-3" aria-label={title}>
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>
      </div>
      <ol className="grid gap-2 sm:grid-cols-2">
        {items.map((item, index) => (
          <li key={item.title} className="rounded-lg border bg-card p-4 shadow-xs">
            <span
              className={cn(
                'text-[10px] font-medium text-muted-foreground/80 tabular-nums',
                index === 0 && 'text-foreground',
              )}
            >
              {String(index + 1).padStart(2, '0')}
            </span>
            <p className="mt-2 text-sm font-medium">{item.title}</p>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{item.description}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
