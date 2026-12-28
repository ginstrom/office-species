/**
 * What an iPhone is asked to do, and the profile it downloads: the office's root
 * and nothing else. iOS calls it unverified, because it isn't signed. Installing
 * it isn't enough either: full trust is a second switch (`ios.trust`).
 *
 * The phone app loads this too, so it uses nothing of Node's.
 */
import type { TrustSteps } from './trust';

/**
 * A UUID that follows from the root. iOS replaces a profile that has the same
 * identifier, so two offices need different ones, and one office the same one
 * each time. It only tells profiles apart: nothing is trusted for its sake.
 */
function uuid(root: Uint8Array, what: string): string {
  let hex = '';
  // Four FNV-1a hashes of 32 bits each, started differently.
  for (let part = 0; part < 4; part++) {
    let hash = 0x811c9dc5 ^ part;
    for (const byte of [...new TextEncoder().encode(what), ...root]) hash = Math.imul(hash ^ byte, 0x01000193);
    hex += (hash >>> 0).toString(16).padStart(8, '0');
  }
  return hex.toUpperCase().replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
}

function profile(root: Uint8Array): Uint8Array {
  const id = `dev.office-species.phone.${uuid(root, 'identifier').slice(0, 8)}`;
  const payload = (type: string, identifier: string, what: string, rest: string): string => `
  <key>PayloadType</key><string>${type}</string>
  <key>PayloadVersion</key><integer>1</integer>
  <key>PayloadIdentifier</key><string>${identifier}</string>
  <key>PayloadUUID</key><string>${uuid(root, what)}</string>
  <key>PayloadDisplayName</key><string>Office Species</string>${rest}
`;
  const certificate = payload('com.apple.security.root', `${id}.root`, 'root', `
  <key>PayloadCertificateFileName</key><string>office-species.cer</string>
  <key>PayloadContent</key><data>${btoa(String.fromCharCode(...root))}</data>`);
  return new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>${payload('Configuration', id, 'profile', `
  <key>PayloadContent</key><array><dict>${certificate}</dict></array>`)}</dict></plist>
`);
}

export const iosTrust: TrustSteps = {
  file: { name: 'office-species.mobileconfig', type: 'application/x-apple-aspen-config', body: profile },
  steps: ['ios.download', 'ios.install', 'ios.trust', 'ios.home', 'ios.open', 'ios.scan', 'ios.alerts'],
  removeSteps: ['ios.alertsOff', 'ios.removeApp', 'ios.removeTrust']
};
