import { queryOptions } from '@tanstack/react-query';
import { apiRequest } from '@/lib/api/client';
import type { MeResponse } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';

export function fetchMe(): Promise<MeResponse> {
  return apiRequest<MeResponse>('/api/me');
}

export const meQueryOptions = queryOptions({
  queryKey: queryKeys.auth.me(),
  queryFn: fetchMe,
  staleTime: 60_000,
});
