import type { ExpoConfig } from 'expo/config';

/** The two apps. Each has one relay, fixed here: nothing at run time can point it anywhere else. */
const VARIANTS = {
  staging: {
    name: 'Office Species Test', id: 'com.officespecies.phone.test', tag: 's', relayOrigin: 'https://relay-staging.officespecies.com'
  },
  production: {
    name: 'Office Species', id: 'com.officespecies.phone', tag: 'p', relayOrigin: 'https://relay.officespecies.com'
  }
} as const;

/** `APP_VARIANT=production` builds the real app. Without it, the staging one. */
export default function config(): ExpoConfig {
  const asked: string = process.env.APP_VARIANT ?? 'staging';
  if (asked !== 'staging' && asked !== 'production') throw new Error(`APP_VARIANT is "staging" or "production", not "${asked}"`);
  const { name, id, tag, relayOrigin } = VARIANTS[asked];
  return {
    name,
    slug: 'office-species',
    version: '0.0.1',
    orientation: 'portrait',
    platforms: ['ios', 'android'],
    ios: { bundleIdentifier: id, deploymentTarget: '16.4' },
    android: {
      package: id,
      // Android 12 and later still copy an app to a new phone: expo-secure-store's rules leave its entries and all files out of that.
      allowBackup: false,
      // Expo's template and expo-file-system ask for these. The app needs none.
      blockedPermissions: ['SYSTEM_ALERT_WINDOW', 'VIBRATE', 'READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE'].map((p) => `android.permission.${p}`)
    },
    plugins: [
      ['@sbaiahmed1/react-native-biometrics', { faceIDPermission: "Confirm that it's you before the office acts on your answer." }],
      'expo-secure-store',
      ['expo-build-properties', { android: { minSdkVersion: 30 } }]
    ],
    extra: { variant: { tag, relayOrigin } }
  };
}
