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

export interface StoredSession {
  readonly id: string;
  readonly userId: string;
  readonly userDisplayName: string;
  readonly userAvatarUrl: string | null;
  readonly issuer: string;
  readonly subject: string;
  readonly activeOrganizationId: string | null;
  readonly refreshTokenEnc: Uint8Array;
  readonly refreshTokenExpiresAt: Date | null;
  readonly scopes: readonly string[];
  readonly scopeExpiresAt: Date | null;
  readonly expiresAt: Date;
}

export interface OrganizationProjectionInput {
  readonly id: string;
  readonly name: string;
  readonly roles: readonly string[];
}

export interface LoginStart {
  readonly url: string;
  readonly cookieValue: string;
  readonly cookieMaxAge: number;
}

export interface LoginCompletion {
  readonly sessionId: string;
  readonly redirectTo: string;
}

export interface CompleteLoginInput {
  readonly code: string;
  readonly state: string;
  readonly loginCookie: string;
  readonly userAgent: string | undefined;
  readonly ip: string | undefined;
}

export interface AuthService {
  startLogin(returnTo: string): Promise<LoginStart>;
  completeLogin(input: CompleteLoginInput): Promise<LoginCompletion>;
  logout(sessionId: string | undefined): Promise<string>;
  getMe(sessionId: string): Promise<MeResponse | null>;
  listProjects(sessionId: string): Promise<readonly ProjectSummary[]>;
  switchOrganization(sessionId: string, organizationId: string): Promise<MeResponse>;
}
