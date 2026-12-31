/** What a phone is asked to do: to be used, and to be taken away again. Each step's text is `native.phone.steps.<id>`. */
export type StepId =
  | 'ios.home' | 'ios.open' | 'ios.scan' | 'ios.alerts' | 'ios.alertsOff' | 'ios.removeApp'
  | 'android.open' | 'android.app' | 'android.shortcut' | 'android.alerts' | 'android.alertsOff' | 'android.removeApp';

export const STEPS: Record<'ios' | 'android', { setup: StepId[]; remove: StepId[] }> = {
  ios: { setup: ['ios.home', 'ios.open', 'ios.scan', 'ios.alerts'], remove: ['ios.alertsOff', 'ios.removeApp'] },
  android: { setup: ['android.open', 'android.app', 'android.shortcut', 'android.alerts'], remove: ['android.alertsOff', 'android.removeApp'] }
};
