/**
 * WHICH RELAY THE DESKTOP USES. Whoever runs it can hold up or drop a phone's
 * connection, and an agent on this computer may be able to set the app's
 * environment. So a packaged app has its relay built in, and only a development
 * run (the demos) takes another. No electron import.
 */
import type { RelayTag } from '../../shared/phone/relayProtocol';

export interface PhoneOrigins {
  relayOrigin: string;
  /** This is the only one: a registration saved with another, by a development run, is dropped. */
  builtIn?: true;
}

const PRODUCTION = 'https://relay.officespecies.com';
const STAGING = 'https://relay-staging.officespecies.com';

/** The origin of an https: address, or of an http: one on this computer. Null for anything else. */
function allowed(address: string | undefined): string | null {
  if (!address || !URL.canParse(address)) return null;
  const { protocol, hostname, origin } = new URL(address);
  const loopback = hostname === 'localhost' || hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(hostname);
  return protocol === 'https:' || (protocol === 'http:' && loopback) ? origin : null;
}

/** An override that isn't allowed counts as none: staging is used. */
export function phoneOrigins(packaged: boolean, env: Readonly<Record<string, string | undefined>>): PhoneOrigins {
  if (packaged) return { relayOrigin: PRODUCTION, builtIn: true };
  return { relayOrigin: allowed(env.OFFICE_SPECIES_RELAY_ORIGIN) ?? STAGING };
}

/** What a QR code says of the relay that the desktop is registered with. */
export const relayTag = (relayOrigin: string): RelayTag =>
  (relayOrigin === PRODUCTION ? 'p' : relayOrigin === STAGING ? 's' : 'd');
