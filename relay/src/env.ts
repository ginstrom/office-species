import type { AdmissionDO } from './admissionDo';
import type { InstallationDO } from './installationDo';

export interface RelayEnv {
  INSTALLATION: DurableObjectNamespace<InstallationDO>;
  ADMISSION: DurableObjectNamespace<AdmissionDO>;
  ALLOWED_PWA_ORIGIN: string;
  PAIRING_KILL_SWITCH?: string;
  TICKET_SIGNING_KEY: string;
  REGISTRATION_DAILY_LIMIT?: string;
  REGISTRATION_HOURLY_LIMIT_PER_ADDRESS?: string;
  REGISTRATION_DAILY_LIMIT_PER_ADDRESS?: string;
  REGISTRATION_DAILY_LIMIT_PER_IPV6_48?: string;
  ROUTE_DAILY_FRAME_LIMIT?: string;
  PHONE_DAILY_FRAME_LIMIT?: string;
  PAIRING_DAILY_FRAME_LIMIT?: string;
  ROUTE_DAILY_RESET_LIMIT?: string;
  DAILY_REQUEST_ALLOWANCE?: string;
  DAILY_ROWS_WRITTEN_ALLOWANCE?: string;
}

declare global {
  namespace Cloudflare {
    interface Env extends RelayEnv {}
  }
}
