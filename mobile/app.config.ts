import type { ExpoConfig } from 'expo/config';
import fs from 'node:fs';
import path from 'node:path';
/** The two apps. Each has one relay, fixed there: nothing at run time can point it anywhere else. */
import variants from './variants.json';

/**
 * `expo prebuild` writes the app's identifier into android/ and ios/. A native build reads this file again, from
 * its own environment and .env files, so stop it when the two no longer agree. The app checks again when it starts.
 */
function checkNativeProject(id: string) {
  const [, script, , , platform] = process.argv;
  if (!script?.endsWith('getAppConfig.js')) return;
  const root = process.cwd();
  const files = platform === 'android'
    ? [path.join(root, 'android/app/build.gradle')]
    : fs.readdirSync(path.join(root, 'ios')).filter((f) => f.endsWith('.xcodeproj')).map((f) => path.join(root, 'ios', f, 'project.pbxproj'));
  const pattern = platform === 'android' ? /applicationId\s+["']([^"']+)["']/g : /PRODUCT_BUNDLE_IDENTIFIER = "?([^";]+)"?;/g;
  const other = files.flatMap((file) => [...fs.readFileSync(file, 'utf8').matchAll(pattern)]).find((found) => found[1] !== id);
  if (other) throw new Error(`The ${platform} project is ${other[1]}, and this build's settings are for ${id}. Run expo prebuild with the same APP_VARIANT`);
}

/** `APP_VARIANT=production` builds the real app. Without it, the staging one. */
export default function config(): ExpoConfig {
  const asked: string = process.env.APP_VARIANT ?? 'staging';
  if (asked !== 'staging' && asked !== 'production') throw new Error(`APP_VARIANT is "staging" or "production", not "${asked}"`);
  const { name, id, tag, relayOrigin } = variants[asked];
  checkNativeProject(id);
  return {
    name,
    slug: 'office-species',
    version: '0.0.1',
    orientation: 'portrait',
    userInterfaceStyle: 'automatic',
    platforms: ['ios', 'android'],
    ios: {
      bundleIdentifier: id,
      deploymentTarget: '16.4',
      // Expo's template allows plain HTTP on the local network, for Metro. prebuild can't tell a debug build from a
      // release one, so it is off in both: a debug build on iOS has to carry its JavaScript.
      infoPlist: { NSAppTransportSecurity: { NSAllowsArbitraryLoads: false, NSAllowsLocalNetworking: false } }
    },
    android: {
      package: id,
      // Android 12 and later still copy an app to a new phone: expo-secure-store's rules leave its entries and all files out of that.
      allowBackup: false,
      // Expo's template and expo-file-system ask for these. The app needs none.
      // The last is asked for by expo-application's install referrer library. The app never reads a referrer.
      blockedPermissions: [
        ...['SYSTEM_ALERT_WINDOW', 'VIBRATE', 'READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE'].map((p) => `android.permission.${p}`),
        'com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE'
      ]
    },
    plugins: [
      ['@sbaiahmed1/react-native-biometrics', { faceIDPermission: "Confirm that it's you before the office acts on your answer." }],
      'expo-secure-store',
      ['expo-build-properties', { android: { minSdkVersion: 30 } }]
    ],
    extra: { variant: { tag, relayOrigin } }
  };
}
