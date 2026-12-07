import { AtSign, Send, X } from 'lucide-react';
import type { ComposerTarget } from '../../lib/composer-draft';

interface TargetChipsProps {
  readonly targets: readonly ComposerTarget[];
  readonly onRemove: (target: ComposerTarget, mode: 'mention' | 'invoke') => void;
}

export function TargetChips({ targets, onRemove }: TargetChipsProps) {
  const chips = targets.flatMap((target) => {
    const items: { key: string; target: ComposerTarget; mode: 'mention' | 'invoke' }[] = [];
    if (target.mention) {
      items.push({ key: `mention:${target.userId}`, target, mode: 'mention' });
    }
    if (target.invoke) {
      items.push({ key: `invoke:${target.userId}`, target, mode: 'invoke' });
    }
    return items;
  });

  if (chips.length === 0) return null;

  return (
    <div className="flex flex-wrap gap-1.5 px-3 pt-2" aria-label="已选择的提醒与派活目标">
      {chips.map(({ key, target, mode }) => (
        <span
          key={key}
          className="inline-flex max-w-full items-center gap-1 rounded-full border bg-muted/60 py-0.5 pr-1 pl-2 text-[11px]"
        >
          {mode === 'invoke' ? (
            <Send className="size-3 text-primary" aria-hidden="true" />
          ) : (
            <AtSign className="size-3 text-muted-foreground" aria-hidden="true" />
          )}
          <span className="truncate">
            {mode === 'invoke' ? '派活' : '提醒'} {target.displayName}
          </span>
          <button
            type="button"
            className="grid size-4 place-items-center rounded-full text-muted-foreground hover:bg-background hover:text-foreground"
            aria-label={`移除${mode === 'invoke' ? '派活' : '提醒'} ${target.displayName}`}
            onClick={() => {
              onRemove(target, mode);
            }}
          >
            <X className="size-3" aria-hidden="true" />
          </button>
        </span>
      ))}
    </div>
  );
}
