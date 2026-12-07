import { useMemo } from 'react';
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryKey,
} from '@tanstack/react-query';
import { toast } from 'sonner';
import type {
  ContactAnnotationView,
  ContactTagView,
  UpdateContactAnnotationInput,
} from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';
import {
  annotationsQueryOptions,
  contactTagsQueryOptions,
  createContactTag,
  deleteContactTag,
  updateContactAnnotation,
} from '../api/annotations';
import { chunkAnnotationUserIds, mergeAnnotationBatches } from '../lib/annotations';
import { describeContactError } from '../lib/contact-errors';

export interface ContactAnnotationsState {
  readonly byUserId: ReadonlyMap<string, ContactAnnotationView>;
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly error: Error | null;
  readonly refetch: () => void;
}

/**
 * Loads annotations in batches of at most 50 ids. Each batch is its own query,
 * so editing one visible batch invalidates only the cached data that changed.
 */
export function useContactAnnotations(userIds: readonly string[]): ContactAnnotationsState {
  const chunks = useMemo(() => chunkAnnotationUserIds(userIds), [userIds]);
  const queries = useQueries({
    queries: chunks.map((chunk) => annotationsQueryOptions(chunk)),
  });

  const byUserId = useMemo(
    () => mergeAnnotationBatches(queries.map((query) => query.data ?? [])),
    [queries],
  );

  const failed = queries.find((query) => query.isError);
  return {
    byUserId,
    isPending: queries.some((query) => query.isPending),
    isError: failed !== undefined,
    error: failed?.error ?? null,
    refetch: () => {
      void Promise.all(queries.map((query) => query.refetch()));
    },
  };
}

export function useContactTags() {
  return useQuery(contactTagsQueryOptions);
}

interface UpdateAnnotationVariables {
  readonly userId: string;
  readonly input: UpdateContactAnnotationInput;
}

interface AnnotationSnapshot {
  readonly key: QueryKey;
  readonly data: readonly ContactAnnotationView[] | undefined;
}

interface OptimisticContext {
  readonly snapshots: readonly AnnotationSnapshot[];
}

function mergeSelectedTags(
  tagIds: readonly string[] | undefined,
  current: readonly ContactTagView[],
  tags: readonly ContactTagView[],
): readonly ContactTagView[] {
  if (tagIds === undefined) return current;
  return tags.filter((tag) => tagIds.includes(tag.id));
}

export function useUpdateContactAnnotation() {
  const queryClient = useQueryClient();

  return useMutation<ContactAnnotationView, unknown, UpdateAnnotationVariables, OptimisticContext>({
    mutationFn: ({ userId, input }) => updateContactAnnotation(userId, input),
    onMutate: async ({ userId, input }) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.contactAnnotations.all });
      const snapshots = queryClient
        .getQueriesData<readonly ContactAnnotationView[]>({
          queryKey: queryKeys.contactAnnotations.all,
        })
        .map(([key, data]) => ({ key, data }));
      const tags = queryClient.getQueryData<readonly ContactTagView[]>(
        contactTagsQueryOptions.queryKey,
      );

      for (const snapshot of snapshots) {
        if (snapshot.data === undefined) continue;
        if (!snapshot.data.some((annotation) => annotation.userId === userId)) continue;
        queryClient.setQueryData<readonly ContactAnnotationView[]>(snapshot.key, (current) =>
          current?.map((annotation) =>
            annotation.userId === userId
              ? {
                  ...annotation,
                  remark: input.remark === undefined ? annotation.remark : input.remark,
                  tags: mergeSelectedTags(input.tagIds, annotation.tags, tags ?? []),
                }
              : annotation,
          ),
        );
      }

      return { snapshots };
    },
    onError: (error, _variables, context) => {
      for (const snapshot of context?.snapshots ?? []) {
        queryClient.setQueryData(snapshot.key, snapshot.data);
      }
      toast.error(describeContactError(error, '保存备注与标签失败，请重试。'));
    },
    onSuccess: () => {
      toast.success('备注与标签已保存');
    },
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.contactAnnotations.all });
    },
  });
}

export function useCreateContactTag() {
  const queryClient = useQueryClient();
  return useMutation<ContactTagView, unknown, string>({
    mutationFn: (name) => createContactTag(name),
    onSuccess: async (tag) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.contactTags.all });
      toast.success(`已创建标签「${tag.name}」`);
    },
    onError: (error) => {
      toast.error(describeContactError(error, '创建标签失败，请重试。'));
    },
  });
}

export function useDeleteContactTag() {
  const queryClient = useQueryClient();
  return useMutation<void, unknown, string>({
    mutationFn: (tagId) => deleteContactTag(tagId),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.contactTags.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.contactAnnotations.all }),
      ]);
      toast.success('标签已删除');
    },
    onError: (error) => {
      toast.error(describeContactError(error, '删除标签失败，请重试。'));
    },
  });
}
