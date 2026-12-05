import type { WorkerConfig } from './config.ts';

export interface WorkerToken {
  readonly accessToken: string;
  readonly expiresInSeconds: number | null;
}

/**
 * Client-credentials token for one Worker identity. The response body and the
 * credentials are never logged; callers only receive the access token.
 */
export async function fetchWorkerToken(
  config: Pick<
    WorkerConfig,
    'tokenEndpoint' | 'resource' | 'organizationId' | 'appId' | 'appSecret' | 'scopes'
  >,
): Promise<WorkerToken> {
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    resource: config.resource,
    organization_id: config.organizationId,
    scope: config.scopes.join(' '),
  });
  const response = await fetch(config.tokenEndpoint, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(
        `${config.appId}:${config.appSecret}`,
        'utf8',
      ).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    },
    body,
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Logto token endpoint returned ${response.status}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new Error('Logto token response is not JSON');
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Logto token response is invalid');
  }
  const record = parsed as Record<string, unknown>;
  const accessToken = record.access_token;
  if (typeof accessToken !== 'string' || accessToken.length < 20) {
    throw new Error('Logto token response has no access_token');
  }
  const expiresIn =
    typeof record.expires_in === 'number' && Number.isFinite(record.expires_in)
      ? record.expires_in
      : null;
  return { accessToken, expiresInSeconds: expiresIn };
}
