export type PrincipalKind = 'human' | 'agent';

/**
 * The authenticated caller shared by human web sessions and agent bearer
 * tokens. Authorization still re-checks project/room/task membership.
 */
export interface ActorPrincipal {
  readonly userId: string;
  readonly organizationId: string;
  readonly kind: PrincipalKind;
  readonly scopes: readonly string[];
}
