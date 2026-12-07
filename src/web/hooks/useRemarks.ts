import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';

import { LIMITS } from '../../contracts/limits';
import { callTool, type McpError } from '../lib/mcp-client';
import { queryKeys } from '../lib/query-keys';
import { newRequestId } from '../lib/request-id';
import { useWebSession } from './useWebSession';

export interface RemarkTag {
  tag_id: string;
  name: string;
}

export interface RemarkEntry {
  actor_id: string;
  remark: string;
  tags: RemarkTag[];
  updated_at: string;
}

export interface RemarkSetResult extends RemarkEntry {
  idempotent: boolean;
}

export interface TagListItem extends RemarkTag {
  contact_count: number;
  updated_at: string;
}

export interface RemarkSaveInput {
  actor_id: string;
  remark: string;
  tag_ids?: string[];
  tag_names?: string[];
}

export interface TagDeleteInput {
  tag_id: string;
}

function chunks<T>(values: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

/**
 * 当前 owner 对若干 actor 的私有备注。
 *
 * 超过单次上限时按 100 分批读取并合并；请求只携带 actor_id，owner 由
 * Bearer 身份推导。没有备注/标签的目标不出现在 map 中。
 */
export function useRemarks(
  actorIds: readonly string[],
  enabled = true,
): {
  byActor: Map<string, RemarkEntry>;
  loading: boolean;
  error: string | null;
} {
  const { session } = useWebSession();
  const token = session?.token ?? null;
  const actorId = session?.identity.actor_id ?? null;
  const idsKey = actorIds.join('|');
  const ids = useMemo(() => [...new Set(actorIds.filter(Boolean))].sort(), [idsKey]);

  const query = useQuery({
    queryKey: queryKeys.remarks(actorId, ids),
    enabled: enabled && Boolean(token && ids.length > 0),
    queryFn: async ({ signal }) => {
      const pages = await Promise.all(
        chunks(ids, LIMITS.remarksLookupMax).map((chunk) =>
          callTool<{ items: RemarkEntry[] }>(
            'network_contacts_remarks_get',
            { actor_ids: chunk },
            { token: token ?? undefined, signal },
          ),
        ),
      );
      return pages.flatMap((page) => page.items);
    },
    staleTime: 30_000,
  });

  const byActor = useMemo(() => {
    const map = new Map<string, RemarkEntry>();
    for (const item of query.data ?? []) map.set(item.actor_id, item);
    return map;
  }, [query.data]);

  const failure = query.error as McpError | null;
  return {
    byActor,
    loading: enabled && query.isPending && ids.length > 0 && Boolean(token),
    error: failure?.message ?? null,
  };
}

/** owner 的标签字典；写备注/删标签后由 `['remarks']` 前缀统一失效。 */
export function useTagList(enabled = true): {
  tags: TagListItem[];
  loading: boolean;
  error: string | null;
} {
  const { session } = useWebSession();
  const token = session?.token ?? null;
  const actorId = session?.identity.actor_id ?? null;
  const query = useQuery({
    queryKey: queryKeys.remarkTags(actorId),
    enabled: enabled && Boolean(token),
    queryFn: ({ signal }) =>
      callTool<{ items: TagListItem[] }>(
        'network_contacts_tag_list',
        {},
        { token: token ?? undefined, signal },
      ),
    staleTime: 30_000,
  });

  const failure = query.error as McpError | null;
  return {
    tags: query.data?.items ?? [],
    loading: query.isPending && enabled && Boolean(token),
    error: failure?.message ?? null,
  };
}

async function invalidateRemarks(
  queryClient: ReturnType<typeof useQueryClient>,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['remarks'] }),
    queryClient.invalidateQueries({ queryKey: ['contacts'] }),
  ]);
}

/** 备注全量替换与标签删除；成功后失效备注、标签与联系人缓存。 */
export function useRemarkMutations(): {
  saveRemark: ReturnType<typeof useMutation<RemarkSetResult, McpError, RemarkSaveInput>>;
  deleteTag: ReturnType<typeof useMutation<{ tag_id: string }, McpError, TagDeleteInput>>;
} {
  const { session } = useWebSession();
  const token = session?.token ?? null;
  const queryClient = useQueryClient();

  const saveRemark = useMutation<RemarkSetResult, McpError, RemarkSaveInput>({
    mutationFn: (input) =>
      callTool<RemarkSetResult>(
        'network_contacts_remark_set',
        {
          request_id: newRequestId('web_remark_set'),
          actor_id: input.actor_id,
          remark: input.remark,
          tag_ids: input.tag_ids ?? [],
          tag_names: input.tag_names ?? [],
        },
        { token: token ?? undefined },
      ),
    onSuccess: () => invalidateRemarks(queryClient),
  });

  const deleteTag = useMutation<{ tag_id: string }, McpError, TagDeleteInput>({
    mutationFn: (input) =>
      callTool<{ tag_id: string }>(
        'network_contacts_tag_delete',
        { request_id: newRequestId('web_tag_delete'), tag_id: input.tag_id },
        { token: token ?? undefined },
      ),
    onSuccess: () => invalidateRemarks(queryClient),
  });

  return { saveRemark, deleteTag };
}
