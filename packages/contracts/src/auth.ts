export type PrincipalKind = 'human' | 'agent';

/**
 * Present only on a Coordinator capability token. The Coordinator acts as its
 * own user, but every resource check is intersected with the requesting user's
 * access and every write event records `on_behalf_of_user_id`.
 */
export interface RepresentativeScope {
  readonly bindingId: string;
  readonly projectId: string;
  readonly requestingUserId: string;
  readonly coordinatorUserId: string;
  readonly organizationId: string;
  readonly directRoomId: string;
}

/**
 * The authenticated caller shared by human web sessions and agent bearer
 * tokens. Authorization still re-checks project/room/task membership.
 */
export interface ActorPrincipal {
  readonly userId: string;
  readonly organizationId: string;
  readonly kind: PrincipalKind;
  readonly scopes: readonly string[];
  readonly representative?: RepresentativeScope;
}
