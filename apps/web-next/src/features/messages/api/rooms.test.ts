import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { server } from '@/lib/mock/server';
import {
  fetchMentionSuggestions,
  MENTION_SUGGESTIONS_LIMIT,
  mentionSuggestionsQueryOptions,
} from './rooms';

describe('mention suggestions API', () => {
  it('requests the bounded limit and returns the suggestion list', async () => {
    let url = '';
    server.use(
      http.get('*/api/network/rooms/:roomId/mention-suggestions', ({ request }) => {
        url = request.url;
        return HttpResponse.json({
          suggestions: [
            {
              userId: 'agent_peri',
              displayName: 'Peri',
              kind: 'agent',
              count: 4,
              lastMentionedAt: '2026-11-04T08:00:00.000Z',
            },
          ],
        });
      }),
    );

    const suggestions = await fetchMentionSuggestions('room with space');

    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({ userId: 'agent_peri', count: 4 });
    const parsed = new URL(url);
    expect(parsed.pathname).toContain('/api/network/rooms/room%20with%20space/mention-suggestions');
    expect(parsed.searchParams.get('limit')).toBe(String(MENTION_SUGGESTIONS_LIMIT));
  });

  it('shares one query key per room', () => {
    expect(mentionSuggestionsQueryOptions('room_a').queryKey).toEqual([
      'messages',
      'room',
      'room_a',
      'mention-suggestions',
    ]);
  });
});
