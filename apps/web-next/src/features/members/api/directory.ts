import { queryOptions } from '@tanstack/react-query';
import { fetchContacts } from '@/features/contacts/api';
import { apiRequest } from '@/lib/api/client';
import {
  ApiError,
  type AgentView,
  type DirectoryCandidate,
  type OrganizationPersonView,
} from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';

interface DirectoryResult {
  readonly candidates: readonly DirectoryCandidate[];
  /** True when the agent APIs were unavailable and contacts were used instead. */
  readonly fallback: boolean;
}

function fetchOrganizationPeople(): Promise<readonly OrganizationPersonView[]> {
  return apiRequest<{ people: readonly OrganizationPersonView[] }>('/api/agents/people').then(
    (body) => body.people,
  );
}

function fetchAgents(): Promise<readonly AgentView[]> {
  return apiRequest<{ agents: readonly AgentView[] }>(
    '/api/agents?scope=all&includeArchived=false',
  ).then((body) => body.agents);
}

function isPermissionError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 403 || error.status === 404);
}

function mergeCandidates(
  people: readonly OrganizationPersonView[],
  agents: readonly AgentView[],
): readonly DirectoryCandidate[] {
  const byId = new Map<string, DirectoryCandidate>();
  for (const person of people) {
    byId.set(person.userId, {
      userId: person.userId,
      displayName: person.displayName,
      kind: 'human',
      source: 'people',
    });
  }
  for (const agent of agents) {
    if (agent.archivedAt !== null) continue;
    byId.set(agent.id, {
      userId: agent.id,
      displayName: agent.displayName,
      kind: 'agent',
      source: 'agents',
    });
  }
  return [...byId.values()].sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === 'human' ? -1 : 1;
    return left.displayName.localeCompare(right.displayName, 'zh-CN');
  });
}

export async function fetchDirectoryCandidates(): Promise<DirectoryResult> {
  const [peopleResult, agentsResult] = await Promise.allSettled([
    fetchOrganizationPeople(),
    fetchAgents(),
  ]);

  if (peopleResult.status === 'fulfilled' || agentsResult.status === 'fulfilled') {
    return {
      candidates: mergeCandidates(
        peopleResult.status === 'fulfilled' ? peopleResult.value : [],
        agentsResult.status === 'fulfilled' ? agentsResult.value : [],
      ),
      fallback: false,
    };
  }

  const errors = [peopleResult.reason, agentsResult.reason];
  if (errors.every(isPermissionError)) {
    const contacts = await fetchContacts();
    return {
      candidates: contacts.contacts.map((contact) => ({
        userId: contact.userId,
        displayName: contact.displayName,
        kind: contact.kind,
        source: 'contacts',
      })),
      fallback: true,
    };
  }

  throw errors[0];
}

export const directoryCandidatesQueryOptions = queryOptions({
  queryKey: queryKeys.directory.candidates(),
  queryFn: fetchDirectoryCandidates,
  staleTime: 5 * 60_000,
  retry: false,
});
