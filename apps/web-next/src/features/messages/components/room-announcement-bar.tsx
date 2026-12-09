import { useState } from 'react';
import { ChevronDown, ChevronUp, Megaphone } from 'lucide-react';

const PREVIEW_LENGTH = 120;

/**
 * Group announcement shown under the header. It is room metadata, not a
 * message: it never participates in the timeline, unread count or receipts.
 */
export function RoomAnnouncementBar({ body }: { readonly body: string }) {
  const [expanded, setExpanded] = useState(false);
  const text = body.trim();
  if (text.length === 0) return null;
  const long = text.length > PREVIEW_LENGTH;
  const shown = expanded || !long ? text : `${text.slice(0, PREVIEW_LENGTH)}…`;

  return (
    <div
      className="flex shrink-0 items-start gap-2 border-b bg-amber-50/80 px-3 py-2 text-[12px] text-amber-950 dark:bg-amber-950/30 dark:text-amber-50"
      data-testid="room-announcement"
      role="note"
      aria-label="群公告"
    >
      <Megaphone className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <p className="min-w-0 flex-1 leading-5 break-words whitespace-pre-wrap">{shown}</p>
      {long ? (
        <button
          type="button"
          className="shrink-0 rounded px-1 py-0.5 text-[11px] underline-offset-2 hover:underline"
          onClick={() => {
            setExpanded((current) => !current);
          }}
          aria-expanded={expanded}
        >
          {expanded ? (
            <span className="inline-flex items-center gap-0.5">
              收起
              <ChevronUp className="size-3" aria-hidden="true" />
            </span>
          ) : (
            <span className="inline-flex items-center gap-0.5">
              展开
              <ChevronDown className="size-3" aria-hidden="true" />
            </span>
          )}
        </button>
      ) : null}
    </div>
  );
}
