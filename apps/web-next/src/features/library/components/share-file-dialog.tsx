import { useState } from 'react';
import { Copy, ExternalLink, LoaderCircle, Link2Off } from 'lucide-react';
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
import type { FileShareResult } from '@/lib/api/types';
import { absoluteLibraryUrl, createProjectFileShare, revokeFileShare } from '../api';
import { formatExpiry } from '../lib/file-kind';
import { describeLibraryError } from '../lib/library-errors';

interface ShareFileDialogProps {
  readonly projectId: string;
  readonly fileId: string;
  readonly name: string;
  readonly versionId: string;
  readonly versionSeq: number;
  readonly onClose: () => void;
}

export function ShareFileDialog({
  projectId,
  fileId,
  name,
  versionId,
  versionSeq,
  onClose,
}: ShareFileDialogProps) {
  const [share, setShare] = useState<FileShareResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<'idle' | 'ok' | 'failed'>('idle');

  const create = async () => {
    setBusy(true);
    setError(null);
    setCopied('idle');
    try {
      const result = await createProjectFileShare(projectId, fileId, versionId);
      setShare(result);
      setRevoked(false);
    } catch (caught) {
      setError(describeLibraryError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    if (share === null) return;
    setRevoking(true);
    setError(null);
    try {
      await revokeFileShare(share.shareId);
      setRevoked(true);
      setCopied('idle');
    } catch (caught) {
      setError(describeLibraryError(caught).message);
    } finally {
      setRevoking(false);
    }
  };

  const copy = async () => {
    if (share === null) return;
    try {
      await navigator.clipboard.writeText(absoluteLibraryUrl(share.url));
      setCopied('ok');
    } catch {
      setCopied('failed');
    }
  };

  const url = share === null ? null : absoluteLibraryUrl(share.url);

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>临时分享链接</DialogTitle>
          <DialogDescription>
            <strong>{name}</strong> · 固定版本 v{versionSeq}。链接是 5 分钟有效的临时下载能力，
            不是长期交付引用。
          </DialogDescription>
        </DialogHeader>

        {share === null || revoked ? (
          <div className="flex flex-col gap-3">
            <p className="text-xs leading-relaxed text-muted-foreground">
              创建后，任何持有链接的人都可在有效期内下载该版本。链接泄露时请立即撤销；
              关闭本对话框后，当前页面不会再提供旧链接的撤销入口。
            </p>
            <Button
              type="button"
              disabled={busy}
              onClick={() => void create()}
              className="self-start"
            >
              {busy ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}
              {busy ? '正在创建…' : revoked ? '重新创建下载链接' : '创建 5 分钟下载链接'}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="library-share-url">下载链接</Label>
              <Input
                id="library-share-url"
                readOnly
                value={url ?? ''}
                onFocus={(event) => event.currentTarget.select()}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              到期时间：{formatExpiry(share.expiresAt)}。这是临时下载门票，不是固定交付引用。
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
                <Copy aria-hidden="true" />
                复制链接
              </Button>
              <Button asChild variant="ghost" size="sm">
                <a href={url ?? '#'} target="_blank" rel="noreferrer">
                  <ExternalLink aria-hidden="true" />
                  打开下载
                </a>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={revoking}
                onClick={() => void revoke()}
                className="text-destructive hover:text-destructive"
              >
                {revoking ? (
                  <LoaderCircle className="animate-spin" aria-hidden="true" />
                ) : (
                  <Link2Off aria-hidden="true" />
                )}
                {revoking ? '正在撤销…' : '撤销分享'}
              </Button>
            </div>
          </div>
        )}

        {copied === 'ok' ? (
          <p className="text-xs text-muted-foreground" role="status">
            链接已复制。请不要把临时链接当作固定交付记录。
          </p>
        ) : null}
        {copied === 'failed' ? (
          <p className="text-xs text-amber-700 dark:text-amber-400" role="status">
            浏览器拒绝了剪贴板访问，请手动选择并复制上方链接。
          </p>
        ) : null}
        {revoked ? (
          <p className="text-xs text-muted-foreground" role="status">
            分享已撤销，旧链接会立刻失效。
          </p>
        ) : null}
        {error === null ? null : (
          <p className="text-xs text-destructive" role="alert">
            {error}
          </p>
        )}

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
