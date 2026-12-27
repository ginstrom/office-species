/** What a phone is asked to do to trust the computer. The setup page and the phone app both show these steps. */

/** Each step's text is `native.phone.steps.<id>`. */
export type StepId =
  | 'ios.download' | 'ios.install' | 'ios.trust' | 'ios.home' | 'ios.open' | 'ios.scan' | 'ios.alerts' | 'ios.alertsOff' | 'ios.removeApp' | 'ios.removeTrust'
  | 'android.download' | 'android.install' | 'android.warning' | 'android.open' | 'android.app' | 'android.shortcut' | 'android.alerts' | 'android.alertsOff' | 'android.removeApp' | 'android.removeTrust';
export interface TrustSteps {
  /** The certificate as the phone downloads it, made from the root's DER. */
  file: { name: string; type: string; body(root: Uint8Array): Uint8Array };
  steps: StepId[];
  removeSteps: StepId[];
}
