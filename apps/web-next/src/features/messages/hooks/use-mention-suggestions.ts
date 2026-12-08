import { useQuery } from '@tanstack/react-query';
import { mentionSuggestionsQueryOptions } from '../api';

export function useMentionSuggestions(roomId: string) {
  return useQuery(mentionSuggestionsQueryOptions(roomId));
}
