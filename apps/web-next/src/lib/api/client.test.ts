import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { server } from '@/lib/mock/server';
import { apiRequest } from './client';
import { readCsrfToken } from './csrf';
import { ApiError } from './types';

describe('apiRequest CSRF', () => {
  it('reads and URL-decodes the double-submit cookie', () => {
    document.cookie = 'webots_csrf=abc%20def; path=/';
    expect(readCsrfToken()).toBe('abc def');
  });

  it('does not send the CSRF header on GET', async () => {
    let header: string | null = 'unset';
    server.use(
      http.get('*/api/echo', ({ request }) => {
        header = request.headers.get('x-csrf-token');
        return HttpResponse.json({ ok: true });
      }),
    );

    await apiRequest('/api/echo');
    expect(header).toBeNull();
  });

  it('sends the decoded token on unsafe methods', async () => {
    document.cookie = 'webots_csrf=abc%20def; path=/';
    let header: string | null = null;
    server.use(
      http.post('*/api/echo', ({ request }) => {
        header = request.headers.get('x-csrf-token');
        return HttpResponse.json({ ok: true });
      }),
    );

    await apiRequest('/api/echo', { method: 'POST', body: JSON.stringify({ hello: 'world' }) });
    expect(header).toBe('abc def');
  });

  it('fails fast when the CSRF cookie is missing', async () => {
    document.cookie = 'webots_csrf=; path=/; max-age=0';
    await expect(
      apiRequest('/api/echo', { method: 'POST', body: JSON.stringify({}) }),
    ).rejects.toMatchObject({ status: 403, code: 'CSRF_MISSING' });
  });

  it('refreshes the cookie and retries once after a CSRF rejection', async () => {
    let calls = 0;
    server.use(
      http.post('*/api/echo', () => {
        calls += 1;
        if (calls === 1) {
          return HttpResponse.json(
            { error: { code: 'FORBIDDEN', message: 'CSRF validation failed' } },
            { status: 403 },
          );
        }
        return HttpResponse.json({ ok: true });
      }),
    );

    await expect(
      apiRequest('/api/echo', { method: 'POST', body: JSON.stringify({}) }),
    ).resolves.toEqual({ ok: true });
    expect(calls).toBe(2);
  });

  it('parses the error envelope', async () => {
    server.use(
      http.get('*/api/echo', () =>
        HttpResponse.json(
          { error: { code: 'CONFLICT', message: '已经存在', details: [{ reason: 'duplicate' }] } },
          { status: 409 },
        ),
      ),
    );

    await expect(apiRequest('/api/echo')).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
      message: '已经存在',
    });
    await expect(apiRequest('/api/echo')).rejects.toBeInstanceOf(ApiError);
  });

  it('returns undefined for a 204 response without a body', async () => {
    server.use(http.delete('*/api/echo', () => new HttpResponse(null, { status: 204 })));

    await expect(apiRequest('/api/echo', { method: 'DELETE' })).resolves.toBeUndefined();
  });
});
