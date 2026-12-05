import { useEffect, useState } from 'react';
import { parentLibraryPath } from '../library/library-rules.ts';
import { readFileRef, type FileReadResult } from '../lib/library-api.ts';
import { shortId } from '../lib/coordinator-rules.ts';

/** Resolves a run's fixed file ref into the Library's pinned version URL. */
export function CoordinatorFileRefLink({
  projectId,
  fileRefId,
}: {
  readonly projectId: string;
  readonly fileRefId: string;
}) {
  const [result, setResult] = useState<FileReadResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    readFileRef(projectId, fileRefId)
      .then((value) => {
        if (active) setResult(value);
      })
      .catch(() => {
        if (active) setError('固定文件引用暂不可读取');
      });
    return () => {
      active = false;
    };
  }, [fileRefId, projectId]);

  if (error !== null) {
    return (
      <span className="readonly-note" title={error}>
        固定文件 {shortId(fileRefId)}（暂不可读取）
      </span>
    );
  }
  if (result === null) {
    return <span className="readonly-note">正在解析固定文件 {shortId(fileRefId)}…</span>;
  }
  const params = new URLSearchParams({
    path: parentLibraryPath(result.path),
    file: result.fileId,
    version: result.versionId,
  });
  return (
    <a
      href={`/projects/${encodeURIComponent(projectId)}/library?${params.toString()}`}
      title={result.path}
      data-ref-kind="file"
    >
      {result.name} · v{result.versionSeq}
    </a>
  );
}
