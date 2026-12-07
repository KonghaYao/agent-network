import { queryOptions } from '@tanstack/react-query';
import { apiRequest } from '@/lib/api/client';
import type {
  ContactAnnotationView,
  ContactTagView,
  UpdateContactAnnotationInput,
} from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';

const ANNOTATION_BATCH_SIZE = 50;

function annotationPath(userIds: readonly string[]): string {
  const params = new URLSearchParams({ userIds: userIds.join(',') });
  return `/api/network/annotations?${params.toString()}`;
}

export async function fetchContactAnnotations(
  userIds: readonly string[],
): Promise<readonly ContactAnnotationView[]> {
  if (userIds.length === 0) return [];
  if (userIds.length > ANNOTATION_BATCH_SIZE) {
    throw new Error(`Annotation requests support at most ${ANNOTATION_BATCH_SIZE} users`);
  }
  const body = await apiRequest<{ annotations: ContactAnnotationView[] }>(annotationPath(userIds));
  return body.annotations;
}

export function updateContactAnnotation(
  userId: string,
  input: UpdateContactAnnotationInput,
): Promise<ContactAnnotationView> {
  return apiRequest<{ annotation: ContactAnnotationView }>(
    `/api/network/annotations/${encodeURIComponent(userId)}`,
    { method: 'PUT', body: JSON.stringify(input) },
  ).then((body) => body.annotation);
}

export async function fetchContactTags(): Promise<readonly ContactTagView[]> {
  const body = await apiRequest<{ tags: ContactTagView[] }>('/api/network/tags');
  return body.tags;
}

export async function createContactTag(name: string): Promise<ContactTagView> {
  return apiRequest<{ tag: ContactTagView }>('/api/network/tags', {
    method: 'POST',
    body: JSON.stringify({ name }),
  }).then((body) => body.tag);
}

export function deleteContactTag(tagId: string): Promise<void> {
  return apiRequest<void>(`/api/network/tags/${encodeURIComponent(tagId)}`, {
    method: 'DELETE',
  });
}

export function annotationsQueryOptions(userIds: readonly string[]) {
  return queryOptions({
    queryKey: queryKeys.contactAnnotations.batch(userIds),
    queryFn: () => fetchContactAnnotations(userIds),
    staleTime: 30_000,
  });
}

export const contactTagsQueryOptions = queryOptions({
  queryKey: queryKeys.contactTags.list(),
  queryFn: fetchContactTags,
  staleTime: 60_000,
});
