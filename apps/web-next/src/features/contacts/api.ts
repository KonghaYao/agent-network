import { queryOptions } from '@tanstack/react-query';
import { apiRequest } from '@/lib/api/client';
import type { ContactsResponse } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';

export function fetchContacts(): Promise<ContactsResponse> {
  return apiRequest<ContactsResponse>('/api/network/contacts');
}

export const contactsQueryOptions = queryOptions({
  queryKey: queryKeys.contacts.list(),
  queryFn: fetchContacts,
  staleTime: 30_000,
});
