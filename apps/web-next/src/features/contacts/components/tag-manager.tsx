import { useState } from 'react';
import { LoaderCircle, Plus, Tag, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { ContactTagView } from '@/lib/api/types';
import { TAG_COUNT_MAX, TAG_NAME_MAX_LENGTH, validateTagName } from '../lib/annotations';
import { describeContactError } from '../lib/contact-errors';
import { useContactTags, useCreateContactTag, useDeleteContactTag } from '../hooks/use-annotations';

interface TagManagerProps {
  readonly usageCountById?: ReadonlyMap<string, number>;
  readonly className?: string;
}

export function TagManager({ usageCountById, className }: TagManagerProps) {
  const tags = useContactTags();
  const createTag = useCreateContactTag();
  const deleteTag = useDeleteContactTag();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ContactTagView | null>(null);

  const allTags = tags.data ?? [];
  const atLimit = allTags.length >= TAG_COUNT_MAX;

  const create = async () => {
    if (createTag.isPending) return;
    const validation = validateTagName(name);
    if (validation !== null) {
      setError(validation);
      return;
    }
    setError(null);
    try {
      await createTag.mutateAsync(name.trim());
      setName('');
    } catch (caught) {
      setError(describeContactError(caught, '创建标签失败，请重试。'));
    }
  };

  const confirmDelete = async () => {
    if (deleteTarget === null) return;
    try {
      await deleteTag.mutateAsync(deleteTarget.id);
      setDeleteTarget(null);
    } catch {
      // Keep the confirmation open so the user can retry or cancel.
    }
  };

  return (
    <div className={className}>
      <div className="flex items-center gap-2">
        <Tag className="size-3.5 text-muted-foreground" aria-hidden="true" />
        <h3 className="text-xs font-medium">标签管理</h3>
        <Badge variant="muted" className="ml-auto h-5 rounded-full px-1.5 text-[10px]">
          {allTags.length}/{TAG_COUNT_MAX}
        </Badge>
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
        标签只对自己可见，最多 50 个。删除标签会从所有联系人移除。
      </p>

      {/* Not a nested <form>: this manager also renders inside the annotation
          dialog's form, where a second form would submit the dialog instead. */}
      <div className="mt-2.5 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <Label htmlFor="contact-tag-name" className="sr-only">
            新标签名
          </Label>
          <Input
            id="contact-tag-name"
            value={name}
            maxLength={TAG_NAME_MAX_LENGTH}
            placeholder="新标签名，例如「合作伙伴」"
            disabled={atLimit || createTag.isPending}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              void create();
            }}
          />
        </div>
        <Button
          type="button"
          size="sm"
          disabled={atLimit || createTag.isPending || name.trim().length === 0}
          onClick={() => void create()}
        >
          {createTag.isPending ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : (
            <Plus aria-hidden="true" />
          )}
          创建
        </Button>
      </div>
      {atLimit ? (
        <p className="mt-1.5 text-[11px] text-muted-foreground">已达到 50 个标签上限。</p>
      ) : null}
      {error === null ? null : (
        <p className="mt-1.5 text-[11px] text-destructive" role="alert">
          {error}
        </p>
      )}

      <div className="mt-2.5">
        {tags.isPending ? (
          <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
            正在读取标签…
          </p>
        ) : tags.isError ? (
          <div className="flex items-center gap-2">
            <p className="text-[11px] text-destructive">标签加载失败：{tags.error.message}</p>
            <Button variant="outline" size="sm" onClick={() => void tags.refetch()}>
              重试
            </Button>
          </div>
        ) : allTags.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">还没有标签，先创建一个。</p>
        ) : (
          <ul className="flex flex-col gap-1" aria-label="标签列表">
            {allTags.map((tag) => {
              const usage = usageCountById?.get(tag.id);
              return (
                <li
                  key={tag.id}
                  className="flex items-center gap-2 rounded-md border bg-muted/20 px-2 py-1.5"
                >
                  <Badge variant="muted" className="rounded-full px-1.5 text-[10px] font-normal">
                    {tag.name}
                  </Badge>
                  {usage === undefined ? null : (
                    <span className="text-[10px] text-muted-foreground tabular-nums">
                      {usage} 位联系人
                    </span>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="ml-auto size-6 text-muted-foreground hover:text-destructive"
                    aria-label={`删除标签 ${tag.name}`}
                    onClick={() => {
                      setDeleteTarget(tag);
                    }}
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除标签</DialogTitle>
            <DialogDescription>
              删除标签「{deleteTarget?.name ?? ''}」会从所有联系人移除该标签，且无法恢复。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => {
                setDeleteTarget(null);
              }}
              disabled={deleteTag.isPending}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => void confirmDelete()}
              disabled={deleteTag.isPending}
            >
              {deleteTag.isPending ? (
                <LoaderCircle className="animate-spin" aria-hidden="true" />
              ) : null}
              删除标签
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
