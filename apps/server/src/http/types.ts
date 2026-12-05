import type { NetworkPrincipal } from '@webots/network';

export type AppEnv = {
  Variables: {
    requestId: string;
    networkPrincipal: NetworkPrincipal;
  };
};
