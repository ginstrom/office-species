import type { InstallationDO } from './installationDo';

export interface RelayEnv {
  INSTALLATION: DurableObjectNamespace<InstallationDO>;
  ALLOWED_PWA_ORIGIN: string;
  PAIRING_KILL_SWITCH?: string;
  TICKET_SIGNING_KEY: string;
  BETA_INVITE_CODES?: string;
}

declare global {
  namespace Cloudflare {
    interface Env extends RelayEnv {}
  }
}
