import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type { RoomDetail } from '../api/types';

const ANNOUNCEMENT_MAX = 4000;

interface GovernanceAnnouncementTabProps {
  readonly room: RoomDetail;
  readonly busy: string | null;
  readonly onSave: (body: string) => Promise<boolean>;
}

/**
 * Announcement is room metadata: saving never creates a message, delivery or
 * unread state. Empty text clears it. `expectedAnnouncementRevision` guards
 * concurrent edits, so a stale editor is told to reload instead of overwriting.
 */
export function GovernanceAnnouncementTab({ room, busy, onSave }: GovernanceAnnouncementTabProps) {
  const [body, setBody] = useState(room.announcement.body);
  const dirty = body !== room.announcement.body;
  const saving = busy === 'announcement:save';
  const tooLong = body.length > ANNOUNCEMENT_MAX;

  return (
    <div className="space-y-3" data-testid="governance-announcement-tab">
      <div>
        <h3 className="text-[13px] font-semibold">群公告</h3>
        <p className="text-[11px] text-muted-foreground">
          群主或管理员可以编辑；公告展示在群聊顶部，不会生成消息或未读。
        </p>
      </div>

      <Textarea
        value={body}
        rows={7}
        placeholder="写一条群公告，留空表示清除"
        disabled={saving}
        aria-label="群公告内容"
        className="min-h-32 text-[13px]"
        onChange={(event) => {
          setBody(event.target.value);
        }}
      />

      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className={tooLong ? 'text-destructive' : undefined}>
          {String(body.length)} / {String(ANNOUNCEMENT_MAX)}
        </span>
        {room.announcement.updatedAt === null ? null : (
          <span>
            上次更新：
            {new Date(room.announcement.updatedAt).toLocaleString('zh-CN', {
              hour12: false,
            })}
          </span>
        )}
      </div>

      <div className="flex items-center justify-end gap-2 border-t pt-3">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={!dirty || saving}
          onClick={() => {
            setBody(room.announcement.body);
          }}
        >
          重置
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!dirty || saving || tooLong}
          onClick={() => {
            void onSave(body).then((ok) => {
              if (!ok) setBody(room.announcement.body);
            });
          }}
        >
          {saving ? '保存中…' : '保存公告'}
        </Button>
      </div>
    </div>
  );
}
