import { useState, type FormEvent } from 'react';
import { Check, LoaderCircle, Tag } from 'lucide-react';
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
import type { ContactAnnotationView, PersonKind } from '@/lib/api/types';
import { cn } from '@/lib/utils/cn';
import {
  REMARK_MAX_LENGTH,
  TAGS_PER_TARGET_MAX,
  normalizeRemark,
  validateRemark,
} from '../lib/annotations';
import { describeContactError } from '../lib/contact-errors';
import { useContactTags, useUpdateContactAnnotation } from '../hooks/use-annotations';
import { TagManager } from './tag-manager';

export interface AnnotationTarget {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: PersonKind;
}

interface AnnotationDialogProps {
  readonly open: boolean;
  readonly target: AnnotationTarget | null;
  readonly annotation: ContactAnnotationView | undefined;
  readonly annotationPending?: boolean;
  readonly tagUsageById?: ReadonlyMap<string, number>;
  readonly onOpenChange: (open: boolean) => void;
}

export function AnnotationDialog({
  open,
  target,
  annotation,
  annotationPending = false,
  tagUsageById,
  onOpenChange,
}: AnnotationDialogProps) {
  if (!open || target === null) return null;

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onOpenChange(false);
      }}
    >
      <AnnotationDialogBody
        key={`${target.userId}:${annotationPending ? 'pending' : 'ready'}`}
        target={target}
        annotation={annotation}
        annotationPending={annotationPending}
        tagUsageById={tagUsageById}
        onClose={() => {
          onOpenChange(false);
        }}
      />
    </Dialog>
  );
}

interface AnnotationDialogBodyProps {
  readonly target: AnnotationTarget;
  readonly annotation: ContactAnnotationView | undefined;
  readonly annotationPending: boolean;
  readonly tagUsageById: ReadonlyMap<string, number> | undefined;
  readonly onClose: () => void;
}

function AnnotationDialogBody({
  target,
  annotation,
  annotationPending,
  tagUsageById,
  onClose,
}: AnnotationDialogBodyProps) {
  const tags = useContactTags();
  const update = useUpdateContactAnnotation();
  const [remark, setRemark] = useState(annotation?.remark ?? '');
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>(
    () => annotation?.tags.map((tag) => tag.id) ?? [],
  );
  const [error, setError] = useState<string | null>(null);

  const allTags = tags.data ?? [];
  const availableSelected = selectedTagIds.filter((tagId) =>
    allTags.some((tag) => tag.id === tagId),
  );
  const showLoading = annotationPending && annotation === undefined;

  const toggleTag = (tagId: string) => {
    setError(null);
    if (selectedTagIds.includes(tagId)) {
      setSelectedTagIds((current) => current.filter((id) => id !== tagId));
      return;
    }
    if (selectedTagIds.length >= TAGS_PER_TARGET_MAX) {
      setError(`每位联系人最多选择 ${TAGS_PER_TARGET_MAX} 个标签。`);
      return;
    }
    setSelectedTagIds((current) => [...current, tagId]);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (update.isPending) return;
    const validation = validateRemark(remark);
    if (validation !== null) {
      setError(validation);
      return;
    }
    if (selectedTagIds.length > TAGS_PER_TARGET_MAX) {
      setError(`每位联系人最多选择 ${TAGS_PER_TARGET_MAX} 个标签。`);
      return;
    }
    setError(null);
    try {
      await update.mutateAsync({
        userId: target.userId,
        input: { remark: normalizeRemark(remark), tagIds: availableSelected },
      });
      onClose();
    } catch (caught) {
      setError(describeContactError(caught, '保存备注与标签失败，请重试。'));
    }
  };

  return (
    <DialogContent className="max-h-[90dvh] overflow-y-auto">
      <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
        <DialogHeader>
          <DialogTitle>备注与标签</DialogTitle>
          <DialogDescription>
            备注和标签只对自己可见。显示联系人时优先展示备注，并保留原名。
          </DialogDescription>
        </DialogHeader>

        <div className="rounded-lg border bg-muted/20 px-3 py-2.5">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-medium">{target.displayName}</span>
            <Badge variant="outline" className="h-5 px-1.5 text-[10px] font-normal">
              {target.kind === 'agent' ? 'Agent' : '人类'}
            </Badge>
          </div>
          {annotation?.remark !== null && annotation?.remark !== undefined ? (
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              当前备注：{annotation.remark}
            </p>
          ) : (
            <p className="mt-0.5 text-[11px] text-muted-foreground">还没有备注</p>
          )}
        </div>

        {showLoading ? (
          <p className="flex items-center gap-2 rounded-md border border-dashed px-3 py-4 text-xs text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
            正在读取备注与标签…
          </p>
        ) : (
          <>
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="contact-remark">备注</Label>
                <span className="text-[10px] text-muted-foreground tabular-nums">
                  {remark.trim().length}/{REMARK_MAX_LENGTH}
                </span>
              </div>
              <Input
                id="contact-remark"
                value={remark}
                maxLength={REMARK_MAX_LENGTH}
                placeholder={`给「${target.displayName}」起一个备注`}
                disabled={update.isPending}
                onChange={(event) => {
                  setRemark(event.target.value);
                  setError(null);
                }}
              />
              <p className="text-[11px] text-muted-foreground">
                留空会删除备注；1–64 个字符。@ 提及仍使用真实姓名。
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label>标签</Label>
                <span className="text-[10px] text-muted-foreground tabular-nums">
                  已选 {selectedTagIds.length}/{TAGS_PER_TARGET_MAX}
                </span>
              </div>
              {tags.isPending ? (
                <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
                  正在读取标签…
                </p>
              ) : tags.isError ? (
                <div className="flex items-center gap-2">
                  <p className="text-[11px] text-destructive">标签加载失败</p>
                  <Button variant="outline" size="sm" onClick={() => void tags.refetch()}>
                    重试
                  </Button>
                </div>
              ) : allTags.length === 0 ? (
                <p className="rounded-md border border-dashed px-3 py-2.5 text-[11px] text-muted-foreground">
                  还没有标签。展开下方「标签管理」创建第一个标签。
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="选择标签">
                  {allTags.map((tag) => {
                    const selected = selectedTagIds.includes(tag.id);
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        aria-pressed={selected}
                        disabled={update.isPending}
                        onClick={() => {
                          toggleTag(tag.id);
                        }}
                        className={cn(
                          'inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[11px] transition-colors',
                          selected
                            ? 'border-primary bg-primary text-primary-foreground'
                            : 'bg-background text-muted-foreground hover:bg-accent hover:text-foreground',
                        )}
                      >
                        {selected ? <Check className="size-3" aria-hidden="true" /> : null}
                        {tag.name}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}

        {error === null ? null : (
          <p className="text-xs text-destructive" role="alert">
            {error}
          </p>
        )}

        <details className="rounded-lg border bg-muted/10 px-3 py-2">
          <summary className="flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
            <Tag className="size-3" aria-hidden="true" />
            标签管理
          </summary>
          <TagManager usageCountById={tagUsageById} className="mt-3" />
        </details>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={update.isPending}>
            取消
          </Button>
          <Button type="submit" disabled={update.isPending || showLoading}>
            {update.isPending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}
            {update.isPending ? '保存中…' : '保存'}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
