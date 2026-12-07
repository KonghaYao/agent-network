import { useState, type FormEvent } from 'react';
import { LoaderCircle } from 'lucide-react';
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
import { Select } from '@/components/ui/select';
import type { FileEntryView } from '@/lib/api/types';
import { moveProjectFile } from '../api';
import { describeLibraryError, isStaleRevision } from '../lib/library-errors';
import {
  joinLibraryPath,
  parentLibraryPath,
  validateFileName,
  validateLibraryPath,
} from '../lib/paths';

interface MoveFileDialogProps {
  readonly projectId: string;
  readonly entry: FileEntryView;
  readonly directories: readonly string[];
  readonly onClose: () => void;
  readonly onMoved: (entry: FileEntryView) => void;
  readonly onStale: () => void;
}

export function MoveFileDialog({
  projectId,
  entry,
  directories,
  onClose,
  onMoved,
  onStale,
}: MoveFileDialogProps) {
  const initialDirectory = parentLibraryPath(entry.path);
  const [targetDirectory, setTargetDirectory] = useState(initialDirectory);
  const [name, setName] = useState(entry.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const options = directories.includes(initialDirectory)
    ? directories
    : [initialDirectory, ...directories];

  const normalizedName = name.trim();
  const path = joinLibraryPath(targetDirectory, normalizedName);
  const pathError = validateLibraryPath(path);
  const nameError = validateFileName(normalizedName);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || entry.fileId === null) return;
    if (nameError !== null) {
      setError(nameError);
      return;
    }
    if (pathError !== null) {
      setError(pathError);
      return;
    }
    if (path === entry.path) {
      setError('新路径与当前路径相同。');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await moveProjectFile(projectId, entry.fileId, {
        path,
        expectedRevision: entry.revision,
      });
      onMoved(result.entry);
    } catch (caught) {
      if (isStaleRevision(caught)) {
        setError('文件刚刚被其他人移动或更新；列表已刷新，请确认新路径后重试。');
        onStale();
      } else {
        setError(describeLibraryError(caught).message);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent>
        <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
          <DialogHeader>
            <DialogTitle>移动或重命名</DialogTitle>
            <DialogDescription>
              选择 Research、Decisions、Deliverables 下的目标目录。目标已存在时服务端会拒绝，
              不会覆盖其他文件。
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="library-move-directory">目标目录</Label>
            <Select
              id="library-move-directory"
              value={targetDirectory}
              onChange={(event) => setTargetDirectory(event.target.value)}
            >
              {options.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </Select>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="library-move-name">文件名</Label>
            <Input
              id="library-move-name"
              autoComplete="off"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <p className="text-[11px] text-muted-foreground">目标路径：{path}</p>
          </div>

          <p className="text-[11px] text-muted-foreground">
            当前 revision：<code>{entry.revision}</code>。移动使用乐观并发校验。
          </p>

          {error === null ? null : (
            <p className="text-xs text-destructive" role="alert">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              取消
            </Button>
            <Button type="submit" disabled={busy || nameError !== null || pathError !== null}>
              {busy ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}
              {busy ? '正在移动…' : '移动文件'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
