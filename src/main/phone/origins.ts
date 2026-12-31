/**
 * WHICH RELAY AND PHONE APP THE DESKTOP USES. The pairing QR code opens the
 * phone app's origin with the pairing secret in it, and an agent on this
 * computer may be able to set the app's environment. So a packaged app has its
 * origins built in, and only a development run (the demos) takes others.
 * No electron import.
 */
export interface PhoneOrigins {
  relayOrigin: string;
  pwaOrigin: string;
  /** These are the only ones: a registration saved with others, by a development run, is dropped. */
  builtIn?: true;
}

const PRODUCTION: PhoneOrigins = { relayOrigin: 'https://relay.officespecies.com', pwaOrigin: 'https://phone.officespecies.com' };
const STAGING: PhoneOrigins = { relayOrigin: 'https://relay-staging.officespecies.com', pwaOrigin: 'https://phone-staging.officespecies.com' };

/** The origin of an https: address, or of an http: one on this computer. Null for anything else. */
function allowed(address: string | undefined): string | null {
  if (!address || !URL.canParse(address)) return null;
  const { protocol, hostname, origin } = new URL(address);
  const loopback = hostname === 'localhost' || hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(hostname);
  return protocol === 'https:' || (protocol === 'http:' && loopback) ? origin : null;
}

/** An override that isn't allowed counts as none: staging is used. */
export function phoneOrigins(packaged: boolean, env: Readonly<Record<string, string | undefined>>): PhoneOrigins {
  if (packaged) return { ...PRODUCTION, builtIn: true };
  return {
    relayOrigin: allowed(env.OFFICE_SPECIES_RELAY_ORIGIN) ?? STAGING.relayOrigin,
    pwaOrigin: allowed(env.OFFICE_SPECIES_PWA_ORIGIN) ?? STAGING.pwaOrigin
  };
}
