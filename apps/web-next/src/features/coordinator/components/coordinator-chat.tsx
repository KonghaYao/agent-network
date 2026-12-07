import { useRef, useState } from 'react';
import { LoaderCircle, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type { CoordinatorRun } from '@/features/coordinator/api/types';
import { RUN_STATUS_META } from '@/features/coordinator/lib/coordinator-rules';
import { cn } from '@/lib/utils/cn';

interface CoordinatorChatProps {
  readonly activeRun: CoordinatorRun | null;
  readonly canWrite: boolean;
  readonly pending: boolean;
  readonly onSend: (body: string, requestKey: string) => Promise<void>;
}

interface RequestKeyMemory {
  readonly signature: string;
  readonly requestKey: string;
}

export function CoordinatorChat({ activeRun, canWrite, pending, onSend }: CoordinatorChatProps) {
  const [draft, setDraft] = useState('');
  const memory = useRef<RequestKeyMemory | null>(null);
  const activeMeta = activeRun === null ? null : RUN_STATUS_META[activeRun.status];
  const blocked = activeRun !== null;

  const submit = async () => {
    const body = draft.trim();
    if (body.length === 0 || pending || blocked || !canWrite) return;
    const requestKey =
      memory.current?.signature === body ? memory.current.requestKey : crypto.randomUUID();
    memory.current = { signature: body, requestKey };
    try {
      await onSend(body, requestKey);
      setDraft('');
      memory.current = null;
    } catch {
      // Keep the draft and request key so an explicit retry replays the same run.
    }
  };

  return (
    <section
      className="flex flex-col gap-3 rounded-xl border bg-card p-4"
      aria-labelledby="coordinator-chat-title"
    >
      <div>
        <h3 id="coordinator-chat-title" className="text-sm font-semibold">
          发起运行
        </h3>
        <p className="mt-0.5 text-xs text-muted-foreground">
          发送会先写入 Coordinator 私聊消息，再创建一次运行。私聊历史可点上方「打开私聊」查看。
        </p>
      </div>

      {activeMeta === null ? null : (
        <p
          className={cn(
            'rounded-md border px-3 py-2 text-xs',
            activeMeta.tone === 'warning'
              ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200'
              : 'bg-muted/30 text-muted-foreground',
          )}
        >
          当前有活跃运行（{activeMeta.label}）：{activeMeta.hint}
          {activeRun?.status === 'unknown'
            ? ' 状态未知不会被当作完成；请等待恢复、取消或刷新。'
            : ' 完成或取消后才能再次发送。'}
        </p>
      )}

      <Textarea
        aria-label="发给 Coordinator"
        value={draft}
        maxLength={20000}
        rows={3}
        placeholder="描述要 Coordinator 处理的事情，例如：汇总本周项目群里的阻塞项。"
        disabled={!canWrite || pending || blocked}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault();
            void submit();
          }
        }}
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] text-muted-foreground">
          {blocked
            ? '活跃运行结束后才能发送新请求。'
            : '⌘/Ctrl + Enter 发送；同一内容重试会复用 request_key。'}
        </span>
        <Button
          size="sm"
          disabled={!canWrite || pending || blocked || draft.trim().length === 0}
          onClick={() => void submit()}
        >
          {pending ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : (
            <Send aria-hidden="true" />
          )}
          发送请求
        </Button>
      </div>
      {canWrite ? null : (
        <p className="text-xs text-muted-foreground">
          当前账号只能查看 Coordinator，不能发送请求。
        </p>
      )}
    </section>
  );
}
