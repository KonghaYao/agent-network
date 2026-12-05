import { useState } from 'react';
import { InlineNotice } from '../components/Feedback.tsx';
import { Modal } from '../components/Modal.tsx';
import {
  absoluteDownloadUrl,
  createShare,
  revokeShare,
  type FileShareResult,
} from '../lib/library-api.ts';
import { describeLibraryError, formatExpiry } from './library-rules.ts';

export function ShareDialog({
  projectId,
  fileId,
  versionId,
  versionSeq,
  name,
  onClose,
}: {
  readonly projectId: string;
  readonly fileId: string;
  readonly versionId: string;
  readonly versionSeq: number;
  readonly name: string;
  readonly onClose: () => void;
}) {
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
      const result = await createShare(projectId, fileId, versionId);
      setShare(result);
      setRevoked(false);
    } catch (caught) {
      const described = describeLibraryError(caught);
      setError(`${described.title}：${described.message}`);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    if (share === null) return;
    setRevoking(true);
    setError(null);
    try {
      await revokeShare(share.shareId);
      setRevoked(true);
      setCopied('idle');
    } catch (caught) {
      const described = describeLibraryError(caught);
      setError(`${described.title}：${described.message}`);
    } finally {
      setRevoking(false);
    }
  };

  const copy = async () => {
    if (share === null) return;
    try {
      await navigator.clipboard.writeText(absoluteDownloadUrl(share.url));
      setCopied('ok');
    } catch {
      setCopied('failed');
    }
  };

  const url = share === null ? null : absoluteDownloadUrl(share.url);

  return (
    <Modal title="临时分享链接" eyebrow="Library" onClose={onClose} wide>
      <div className="stack-form">
        <p className="muted">
          <strong>{name}</strong> · 固定版本 v{String(versionSeq)}。链接是 5 分钟有效的临时下载能力，
          不是长期交付引用；Board 与任务应继续使用固定文件版本。
        </p>
        {share === null || revoked ? (
          <div className="library-share-empty">
            <p className="field-hint">
              创建后任何持有链接的人都可在有效期内下载该版本。链接泄露时请立即撤销。
            </p>
            <button className="primary" type="button" disabled={busy} onClick={() => void create()}>
              {busy ? '正在创建…' : revoked ? '重新创建下载链接' : '创建 5 分钟下载链接'}
            </button>
          </div>
        ) : (
          <>
            <label className="field">
              <span>下载链接</span>
              <input
                type="text"
                readOnly
                value={url ?? ''}
                onFocus={(event) => event.currentTarget.select()}
              />
            </label>
            <p className="field-hint">
              到期时间：{formatExpiry(share.expiresAt)}。不保存为长期交付链接。
            </p>
            <div className="library-share-actions">
              <button className="secondary" type="button" onClick={() => void copy()}>
                复制链接
              </button>
              <a className="ghost button-link" href={url ?? '#'} target="_blank" rel="noreferrer">
                打开下载
              </a>
              <button
                className="danger-link"
                type="button"
                disabled={revoking}
                onClick={() => void revoke()}
              >
                {revoking ? '正在撤销…' : '撤销分享'}
              </button>
            </div>
          </>
        )}
        {copied === 'ok' ? (
          <InlineNotice tone="info" role="status">
            链接已复制。请不要把临时链接当作固定交付记录。
          </InlineNotice>
        ) : null}
        {copied === 'failed' ? (
          <InlineNotice tone="warning" role="status">
            浏览器拒绝了剪贴板访问，请手动选择并复制上方链接。
          </InlineNotice>
        ) : null}
        {revoked ? (
          <InlineNotice tone="info" role="status">
            分享已撤销，旧链接会立刻失效。
          </InlineNotice>
        ) : null}
        {error === null ? null : (
          <InlineNotice tone="error" role="alert">
            {error}
          </InlineNotice>
        )}
        <div className="dialog-actions">
          <button className="ghost" type="button" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </Modal>
  );
}
