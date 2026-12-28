/**
 * What an Android phone needs to trust the computer. The file is the root itself:
 * installed from Settings under "CA certificate", not "VPN and app user
 * certificate" or "Wi-Fi certificate".
 */
import type { TrustSteps } from './trust';

export const androidTrust: TrustSteps = {
  file: { name: 'office-species.crt', type: 'application/x-x509-ca-cert', body: (root) => root },
  // The warning is read before the step that brings it up.
  steps: ['android.download', 'android.warning', 'android.install', 'android.open', 'android.app', 'android.shortcut', 'android.alerts'],
  removeSteps: ['android.alertsOff', 'android.removeApp', 'android.removeTrust']
};
