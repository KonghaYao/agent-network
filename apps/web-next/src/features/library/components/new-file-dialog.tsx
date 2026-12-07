import { useRef, useState, type FormEvent } from 'react';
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
import { Textarea } from '@/components/ui/textarea';
import type { FileWriteResult } from '@/lib/api/types';
import { writeProjectText } from '../api';
import { describeLibraryError } from '../lib/library-errors';
import { joinLibraryPath, makeFileName, validateFileName, validateLibraryPath } from '../lib/paths';

interface NewFileDialogProps {
  readonly projectId: string;
  readonly directory: string;
  readonly directories: readonly string[];
  readonly onClose: () => void;
  readonly onCreated: (result: FileWriteResult) => void;
}

interface RequestMemory {
  readonly signature: string;
  readonly requestId: string;
}

export function NewFileDialog({
  projectId,
  directory,
  directories,
  onClose,
  onCreated,
}: NewFileDialogProps) {
  const initialDirectory = directory === '/' ? '/Research' : directory;
  const [targetDirectory, setTargetDirectory] = useState(initialDirectory);
  const [name, setName] = useState('');
  const [format, setFormat] = useState<'markdown' | 'text'>('markdown');
  const [content, setContent] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestMemory = useRef<RequestMemory | null>(null);
  const options = directories.includes(initialDirectory)
    ? directories
    : [initialDirectory, ...directories];

  const finalName = makeFileName(name, format);
  const path = joinLibraryPath(targetDirectory, finalName);
  const nameError = name.trim() === '' ? null : validateFileName(finalName);
  const pathError = validateLibraryPath(path);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    if (nameError !== null) {
      setError(nameError);
      return;
    }
    if (pathError !== null) {
      setError(pathError);
      return;
    }
    setSubmitting(true);
    setError(null);
    const signature = JSON.stringify([path, content]);
    if (requestMemory.current?.signature !== signature) {
      requestMemory.current = { signature, requestId: crypto.randomUUID() };
    }
    try {
      const result = await writeProjectText(projectId, {
        requestId: requestMemory.current.requestId,
        path,
        text: content,
      });
      onCreated(result);
    } catch (caught) {
      setError(describeLibraryError(caught).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent>
        <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
          <DialogHeader>
            <DialogTitle>新建文本文件</DialogTitle>
            <DialogDescription>
              只能写入 Research、Decisions、Deliverables 目录。创建后会立即生成第一个版本。
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="library-new-directory">目录</Label>
              <Select
                id="library-new-directory"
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
              <Label htmlFor="library-new-format">格式</Label>
              <Select
                id="library-new-format"
                value={format}
                onChange={(event) => setFormat(event.target.value === 'text' ? 'text' : 'markdown')}
              >
                <option value="markdown">Markdown（.md）</option>
                <option value="text">纯文本（.txt）</option>
              </Select>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="library-new-name">文件名</Label>
            <Input
              id="library-new-name"
              autoComplete="off"
              placeholder={format === 'markdown' ? '会议记录' : 'notes'}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            {name.trim() === '' ? null : (
              <p className="text-[11px] text-muted-foreground">将创建：{path}</p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="library-new-content">初始内容</Label>
            <Textarea
              id="library-new-content"
              rows={8}
              className="font-mono text-xs leading-6"
              placeholder={format === 'markdown' ? '# 标题\n\n从这里开始。' : '从这里开始。'}
              value={content}
              onChange={(event) => setContent(event.target.value)}
            />
          </div>

          {error === null ? null : (
            <p className="text-xs text-destructive" role="alert">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={submitting}>
              取消
            </Button>
            <Button type="submit" disabled={submitting || name.trim() === '' || pathError !== null}>
              {submitting ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}
              {submitting ? '正在创建…' : '创建文件'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
