export interface UserSummary {
  readonly id: string;
  readonly displayName: string;
  readonly avatarUrl: string | null;
}

export interface OrganizationSummary {
  readonly id: string;
  readonly name: string;
  readonly roles: readonly string[];
}

export interface MeResponse {
  readonly user: UserSummary;
  readonly organization: OrganizationSummary | null;
  readonly organizations: readonly OrganizationSummary[];
  readonly scopes: readonly string[];
}

export interface ProjectSummary {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly status: string;
  readonly role: string;
  readonly updatedAt: string;
}

export interface ProjectsResponse {
  readonly organizationId: string | null;
  readonly projects: readonly ProjectSummary[];
}

export interface ApiErrorDetail {
  readonly field?: string;
  readonly reason: string;
}

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: readonly ApiErrorDetail[];

  constructor(
    status: number,
    code: string,
    message: string,
    details: readonly ApiErrorDetail[] = [],
  ) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      credentials: 'same-origin',
      headers: {
        accept: 'application/json',
        ...(init?.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...init?.headers,
      },
    });
  } catch (error) {
    if (typeof window !== 'undefined' && !(error instanceof DOMException && error.name === 'AbortError')) {
      window.dispatchEvent(new Event('webots:network-error'));
    }
    throw error;
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('webots:network-ok'));
  }

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as
      | {
          error?: {
            code?: string;
            message?: string;
            details?: readonly ApiErrorDetail[];
          };
        }
      | null;
    throw new ApiError(
      response.status,
      body?.error?.code ?? 'UNAVAILABLE',
      body?.error?.message ?? '请求失败',
      body?.error?.details ?? [],
    );
  }
  return (await response.json()) as T;
}

export async function fetchMe(): Promise<MeResponse | null> {
  try {
    return await request<MeResponse>('/api/me');
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

export function fetchProjects(): Promise<ProjectsResponse> {
  return request<ProjectsResponse>('/api/projects');
}

export function switchOrganization(organizationId: string): Promise<MeResponse> {
  const csrf = readCsrfToken();
  if (csrf === null) throw new ApiError(403, 'FORBIDDEN', '缺少 CSRF 令牌，请刷新页面');
  return request<MeResponse>('/api/org/switch', {
    method: 'POST',
    headers: { 'x-csrf-token': csrf },
    body: JSON.stringify({ organizationId }),
  });
}

export function readCsrfToken(): string | null {
  const match = document.cookie.match(/(?:^|;\s*)webots_csrf=([^;]+)/);
  return match?.[1] === undefined ? null : decodeURIComponent(match[1]);
}
