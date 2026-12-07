import { useState } from 'react';
import { Plus, Search, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { DirectoryCandidate } from '@/lib/api/types';

interface MemberPickerProps {
  readonly idPrefix: string;
  readonly label: string;
  readonly candidates: readonly DirectoryCandidate[];
  readonly selectedIds: readonly string[];
  readonly onChange: (ids: readonly string[]) => void;
  readonly excludeIds?: readonly string[];
  readonly disabled?: boolean;
  readonly emptyText?: string;
}

function nameFor(id: string, candidates: readonly DirectoryCandidate[]): string {
  return candidates.find((candidate) => candidate.userId === id)?.displayName ?? id;
}

/**
 * Shared member selector for create-project and invite flows. Candidates come
 * from the directory endpoint (people + agents); a pasted user id keeps the
 * form usable when the directory is unavailable.
 */
export function MemberPicker({
  idPrefix,
  label,
  candidates,
  selectedIds,
  onChange,
  excludeIds = [],
  disabled = false,
  emptyText = '没有可选择的成员',
}: MemberPickerProps) {
  const [search, setSearch] = useState('');
  const [manualId, setManualId] = useState('');
  const excluded = new Set(excludeIds);
  const available = candidates.filter(
    (candidate) => !excluded.has(candidate.userId) && !selectedIds.includes(candidate.userId),
  );
  const normalizedSearch = search.trim().toLocaleLowerCase('zh-CN');
  const visible =
    normalizedSearch.length === 0
      ? available
      : available.filter((candidate) =>
          `${candidate.displayName} ${candidate.userId}`
            .toLocaleLowerCase('zh-CN')
            .includes(normalizedSearch),
        );

  const toggle = (userId: string) => {
    if (disabled) return;
    if (selectedIds.includes(userId)) {
      onChange(selectedIds.filter((id) => id !== userId));
      return;
    }
    onChange([...selectedIds, userId]);
  };

  const addManualId = () => {
    const id = manualId.trim();
    if (id.length === 0 || disabled) return;
    if (!selectedIds.includes(id)) onChange([...selectedIds, id]);
    setManualId('');
  };

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`${idPrefix}-search`}>
        {label}
        <span className="font-normal text-muted-foreground">已选 {selectedIds.length}</span>
      </Label>

      {selectedIds.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {selectedIds.map((id) => (
            <Badge key={id} variant="secondary" className="gap-1 font-normal">
              {nameFor(id, candidates)}
              <button
                type="button"
                aria-label={`移除 ${nameFor(id, candidates)}`}
                className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50"
                disabled={disabled}
                onClick={() => {
                  toggle(id);
                }}
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            </Badge>
          ))}
        </div>
      ) : null}

      <div className="relative">
        <Search
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          id={`${idPrefix}-search`}
          type="search"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
          }}
          placeholder="搜索姓名或用户 ID"
          className="pl-8"
          disabled={disabled}
        />
      </div>

      <div className="max-h-44 overflow-y-auto rounded-md border">
        {visible.length === 0 ? (
          <p className="px-3 py-4 text-center text-xs text-muted-foreground">{emptyText}</p>
        ) : (
          <ul className="divide-y">
            {visible.map((candidate) => (
              <li key={candidate.userId}>
                <label className="flex cursor-pointer items-center gap-2 px-3 py-2 text-xs hover:bg-accent/60">
                  <input
                    type="checkbox"
                    className="size-3.5 rounded border-input accent-primary"
                    checked={false}
                    disabled={disabled}
                    aria-label={`选择 ${candidate.displayName}`}
                    onChange={() => {
                      toggle(candidate.userId);
                    }}
                  />
                  <span className="min-w-0 flex-1 truncate">{candidate.displayName}</span>
                  <Badge variant="muted" className="h-5 px-1.5 font-normal">
                    {candidate.kind === 'agent' ? 'Agent' : '成员'}
                  </Badge>
                </label>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex items-center gap-2">
        <Input
          aria-label={`${label}：手动输入用户 ID`}
          value={manualId}
          onChange={(event) => {
            setManualId(event.target.value);
          }}
          placeholder="或粘贴用户 ID"
          disabled={disabled}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              addManualId();
            }
          }}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || manualId.trim().length === 0}
          onClick={addManualId}
        >
          <Plus aria-hidden="true" />
          添加
        </Button>
      </div>
    </div>
  );
}
