import { Menu } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { ShellContext } from '@/features/shell/lib/shell-context';

interface ContextHeaderProps {
  readonly context: ShellContext;
  readonly onOpenNav: () => void;
}

export function ContextHeader({ context, onOpenNav }: ContextHeaderProps) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-3 border-b bg-background/95 px-3 backdrop-blur-sm sm:px-5">
      <Button
        variant="ghost"
        size="icon-sm"
        className="min-[900px]:hidden"
        onClick={onOpenNav}
        aria-label="打开主导航"
      >
        <Menu />
      </Button>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
          <span>{context.eyebrow}</span>
          <span aria-hidden="true">/</span>
          <span>WeBots</span>
        </div>
        <h1 className="truncate text-[13px] leading-5 font-semibold">{context.title}</h1>
      </div>
      <Badge
        variant="outline"
        className="hidden h-6 rounded-md px-2 text-[10px] font-normal text-muted-foreground sm:inline-flex"
      >
        Shell 预览
      </Badge>
    </header>
  );
}
