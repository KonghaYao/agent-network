import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import type {
  GroupHistoryPolicy,
  GroupJoinPolicy,
  GroupMemberPolicy,
  RoomDetail,
  RoomPolicies,
} from '../api/types';

interface GovernancePolicyTabProps {
  readonly room: RoomDetail;
  readonly busy: string | null;
  readonly onSave: (next: RoomPolicies) => Promise<boolean>;
}

interface PolicyOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly hint: string;
}

const MEMBER_OPTIONS: readonly PolicyOption<GroupMemberPolicy>[] = [
  { value: 'members', label: '所有成员', hint: '普通成员可以执行' },
  { value: 'owner_admin', label: '群主/管理员', hint: '仅管理者可以执行' },
];

const HISTORY_OPTIONS: readonly PolicyOption<GroupHistoryPolicy>[] = [
  { value: 'from_join', label: '仅加入后', hint: '新成员看不到加入前消息' },
  { value: 'full', label: '全部历史', hint: '成员可读取加入前消息' },
];

const JOIN_OPTIONS: readonly PolicyOption<GroupJoinPolicy>[] = [
  { value: 'open', label: '开放', hint: '按现有邀请流程加入' },
  { value: 'approval', label: '需审批', hint: '由群主/管理员批准' },
];

export function GovernancePolicyTab({ room, busy, onSave }: GovernancePolicyTabProps) {
  const [draft, setDraft] = useState<RoomPolicies>(room.policies);
  const dirty = useMemo(
    () =>
      (Object.keys(draft) as (keyof RoomPolicies)[]).some(
        (key) => draft[key] !== room.policies[key],
      ),
    [draft, room.policies],
  );
  const saving = busy === 'policy:save';

  const update = <K extends keyof RoomPolicies>(key: K, value: RoomPolicies[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  return (
    <div className="space-y-3" data-testid="governance-policy-tab">
      <div>
        <h3 className="text-[13px] font-semibold">群策略</h3>
        <p className="text-[11px] text-muted-foreground">
          只有群主可以修改；保存时会校验策略版本，冲突时请刷新后重试。
        </p>
      </div>

      <PolicyRow
        title="成员发言"
        hint="普通成员是否可以发送消息"
        value={draft.memberMessage}
        options={MEMBER_OPTIONS}
        disabled={saving}
        onChange={(value) => {
          update('memberMessage', value);
        }}
      />
      <PolicyRow
        title="成员邀请"
        hint="普通成员是否可以邀请新成员"
        value={draft.memberInvite}
        options={MEMBER_OPTIONS}
        disabled={saving}
        onChange={(value) => {
          update('memberInvite', value);
        }}
      />
      <PolicyRow
        title="群历史"
        hint="成员能读取的范围；收紧后加入前内容立即不可见"
        value={draft.memberHistory}
        options={HISTORY_OPTIONS}
        disabled={saving}
        onChange={(value) => {
          update('memberHistory', value);
        }}
      />
      <PolicyRow
        title="加入方式"
        hint="入群申请是否需要审批"
        value={draft.memberJoin}
        options={JOIN_OPTIONS}
        disabled={saving}
        onChange={(value) => {
          update('memberJoin', value);
        }}
      />
      <PolicyRow
        title="资料编辑"
        hint="群资料由谁维护"
        value={draft.memberProfile}
        options={MEMBER_OPTIONS}
        disabled={saving}
        onChange={(value) => {
          update('memberProfile', value);
        }}
      />
      <PolicyRow
        title="@所有人"
        hint="谁可以在群消息中 @所有人（只提醒人类，不创建投递）"
        value={draft.memberMentionAll}
        options={MEMBER_OPTIONS}
        disabled={saving}
        onChange={(value) => {
          update('memberMentionAll', value);
        }}
      />

      <div className="flex items-center justify-end gap-2 border-t pt-3">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={!dirty || saving}
          onClick={() => {
            setDraft(room.policies);
          }}
        >
          重置
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!dirty || saving}
          onClick={() => {
            void onSave(draft).then((ok) => {
              if (!ok) setDraft(room.policies);
            });
          }}
        >
          {saving ? '保存中…' : '保存策略'}
        </Button>
      </div>
    </div>
  );
}

interface PolicyRowProps<T extends string> {
  readonly title: string;
  readonly hint: string;
  readonly value: T;
  readonly options: readonly PolicyOption<T>[];
  readonly disabled: boolean;
  readonly onChange: (value: T) => void;
}

function PolicyRow<T extends string>({
  title,
  hint,
  value,
  options,
  disabled,
  onChange,
}: PolicyRowProps<T>) {
  return (
    <label className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2">
      <span className="min-w-0 flex-1">
        <span className="block text-[12px] font-medium">{title}</span>
        <span className="block text-[11px] text-muted-foreground">{hint}</span>
      </span>
      <Select
        className="h-8 w-36 text-[12px]"
        value={value}
        disabled={disabled}
        aria-label={title}
        onChange={(event) => {
          onChange(event.target.value as T);
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value} title={option.hint}>
            {option.label}
          </option>
        ))}
      </Select>
    </label>
  );
}
