import { useMemo, useState } from 'react';
import {
  FileCode2,
  FileImage,
  FileText,
  FileType2,
  Folder,
  MoreHorizontal,
  Move,
  Share2,
  SquareArrowOutUpRight,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Select } from '@/components/ui/select';
import type { FileEntryView, FileSpaceStatus } from '@/lib/api/types';
import { fileKindLabel, formatBytes, formatLibraryTime, spaceStatusLabel } from '../lib/file-kind';
import { formatRelativeTime } from '@/lib/utils/format';

type LibrarySort = 'name' | 'name-desc' | 'time-desc' | 'size-desc';

interface FileListProps {
  readonly entries: readonly FileEntryView[];
  readonly spaceStatus: FileSpaceStatus;
  readonly canWrite: boolean;
  readonly onOpenFolder: (entry: FileEntryView) => void;
  readonly onOpenFile: (entry: FileEntryView) => void;
  readonly onMove: (entry: FileEntryView) => void;
  readonly onShare: (entry: FileEntryView) => void;
}

function EntryIcon({ entry }: { readonly entry: FileEntryView }) {
  if (entry.kind === 'folder') {
    return <Folder className="size-4 text-muted-foreground" aria-hidden="true" />;
  }
  const label = fileKindLabel(entry);
  if (label === '图片') {
    return <FileImage className="size-4 text-muted-foreground" aria-hidden="true" />;
  }
  if (label === '代码') {
    return <FileCode2 className="size-4 text-muted-foreground" aria-hidden="true" />;
  }
  if (label === 'PDF' || label === 'Markdown') {
    return <FileType2 className="size-4 text-muted-foreground" aria-hidden="true" />;
  }
  return <FileText className="size-4 text-muted-foreground" aria-hidden="true" />;
}

function sortEntries(entries: readonly FileEntryView[], sort: LibrarySort): FileEntryView[] {
  const copy = [...entries];
  copy.sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === 'folder' ? -1 : 1;
    switch (sort) {
      case 'name':
        return left.name.localeCompare(right.name, 'zh-CN');
      case 'name-desc':
        return right.name.localeCompare(left.name, 'zh-CN');
      case 'time-desc':
        return right.createdAt.localeCompare(left.createdAt);
      case 'size-desc':
        return (right.sizeBytes ?? -1) - (left.sizeBytes ?? -1);
    }
  });
  return copy;
}

export function FileList({
  entries,
  spaceStatus,
  canWrite,
  onOpenFolder,
  onOpenFile,
  onMove,
  onShare,
}: FileListProps) {
  const [sort, setSort] = useState<LibrarySort>('name');
  const sorted = useMemo(() => sortEntries(entries, sort), [entries, sort]);

  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2.5">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-medium">文件</h2>
          <Badge variant={spaceStatus === 'ready' ? 'muted' : 'outline'} className="font-normal">
            空间{spaceStatusLabel(spaceStatus)}
          </Badge>
          <span className="text-xs text-muted-foreground">共 {entries.length} 项</span>
        </div>
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span>排序</span>
          <Select
            aria-label="文件排序"
            value={sort}
            onChange={(event) => setSort(event.target.value as LibrarySort)}
            className="h-8 w-[128px] text-xs"
          >
            <option value="name">名称 A→Z</option>
            <option value="name-desc">名称 Z→A</option>
            <option value="time-desc">更新时间</option>
            <option value="size-desc">大小</option>
          </Select>
        </div>
      </div>

      {sorted.length === 0 ? (
        <div className="px-4 py-12 text-center">
          <p className="text-sm font-medium">这个目录还没有文件</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {canWrite ? '上传文件或新建文本文件后，会显示在这里。' : '当前目录暂时为空。'}
          </p>
        </div>
      ) : (
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                <th scope="col" className="px-3 py-2 font-normal">
                  名称
                </th>
                <th scope="col" className="hidden px-3 py-2 font-normal sm:table-cell">
                  类型
                </th>
                <th scope="col" className="hidden px-3 py-2 text-right font-normal sm:table-cell">
                  大小
                </th>
                <th scope="col" className="hidden px-3 py-2 font-normal md:table-cell">
                  更新时间
                </th>
                <th scope="col" className="w-10 px-2 py-2">
                  <span className="sr-only">操作</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((entry) => (
                <tr key={entry.id} className="group border-b last:border-b-0 hover:bg-muted/40">
                  <td className="min-w-0 px-3 py-2.5">
                    <button
                      type="button"
                      className="flex max-w-full min-w-0 items-center gap-2 text-left"
                      onClick={() =>
                        entry.kind === 'folder' ? onOpenFolder(entry) : onOpenFile(entry)
                      }
                    >
                      <EntryIcon entry={entry} />
                      <span className="truncate font-medium">{entry.name}</span>
                    </button>
                  </td>
                  <td className="hidden px-3 py-2.5 text-xs text-muted-foreground sm:table-cell">
                    {fileKindLabel(entry)}
                  </td>
                  <td className="hidden px-3 py-2.5 text-right text-xs text-muted-foreground sm:table-cell">
                    {entry.kind === 'folder' ? '—' : formatBytes(entry.sizeBytes)}
                  </td>
                  <td
                    className="hidden px-3 py-2.5 text-xs text-muted-foreground md:table-cell"
                    title={formatLibraryTime(entry.createdAt)}
                  >
                    {formatRelativeTime(entry.createdAt)}
                  </td>
                  <td className="px-2 py-2.5 text-right">
                    {entry.kind === 'file' && canWrite ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`文件操作：${entry.name}`}
                          >
                            <MoreHorizontal aria-hidden="true" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => onOpenFile(entry)}>
                            <SquareArrowOutUpRight aria-hidden="true" />
                            打开
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem onSelect={() => onMove(entry)}>
                            <Move aria-hidden="true" />
                            移动/重命名
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => onShare(entry)}>
                            <Share2 aria-hidden="true" />
                            临时分享
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : entry.kind === 'file' ? (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`打开文件：${entry.name}`}
                        onClick={() => onOpenFile(entry)}
                      >
                        <SquareArrowOutUpRight aria-hidden="true" />
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
