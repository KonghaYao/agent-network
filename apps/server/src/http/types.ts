import type { ActorPrincipal } from '@webots/contracts';
import type { NetworkPrincipal } from '@webots/network';

export type AppEnv = {
  Variables: {
    requestId: string;
    principal: ActorPrincipal;
    networkPrincipal: NetworkPrincipal;
  };
};
