import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import configFor from '../app.config';
import { appVariant } from '../src/variant';

jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: null } }));
jest.mock('expo-application', () => ({ __esModule: true, applicationId: null }));
const constants = jest.requireMock('expo-constants').default as { expoConfig: unknown };
const installed = jest.requireMock('expo-application') as { applicationId: string | null };

const STAGING = { name: 'Office Species Test', id: 'com.officespecies.phone.test', tag: 's', relayOrigin: 'https://relay-staging.officespecies.com' };
const PRODUCTION = { name: 'Office Species', id: 'com.officespecies.phone', tag: 'p', relayOrigin: 'https://relay.officespecies.com' };

const asked = process.env.APP_VARIANT;
afterEach(() => {
  if (asked === undefined) delete process.env.APP_VARIANT;
  else process.env.APP_VARIANT = asked;
});
const build = (variant?: string) => {
  if (variant === undefined) delete process.env.APP_VARIANT;
  else process.env.APP_VARIANT = variant;
  return configFor();
};

test.each([['staging', STAGING], ['production', PRODUCTION]])('the %s app has its own name, identifier, tag and relay', (variant, own) => {
  const config = build(variant);
  expect(config.name).toBe(own.name);
  expect(config.ios?.bundleIdentifier).toBe(own.id);
  expect(config.android?.package).toBe(own.id);
  expect(config.extra?.variant).toEqual({ tag: own.tag, relayOrigin: own.relayOrigin });
});

test.each([
  ['staging', 'staging', STAGING, STAGING],
  ['production', 'production', PRODUCTION, PRODUCTION]
])('the installed %s app with the %s configuration runs', (_app, variant, app, own) => {
  installed.applicationId = app.id;
  constants.expoConfig = build(variant);
  expect(appVariant()).toEqual({ tag: own.tag, relayOrigin: own.relayOrigin });
});

test.each([
  ['staging', 'production', STAGING],
  ['production', 'staging', PRODUCTION]
])('the installed %s app with the %s configuration refuses to run', (_app, variant, app) => {
  installed.applicationId = app.id;
  constants.expoConfig = build(variant);
  expect(() => appVariant()).toThrow(/can't start.*another app's settings/);
});

test.each(['com.officespecies.phone.other', null])('an app with the identifier %s refuses to run', (id) => {
  installed.applicationId = id;
  constants.expoConfig = build('production');
  expect(() => appVariant()).toThrow(/can't start.*isn't one of its app IDs/);
});

test('the app refuses to run without its variant', () => {
  installed.applicationId = STAGING.id;
  constants.expoConfig = { extra: {} };
  expect(() => appVariant()).toThrow(/can't start/);
});

describe('a native build, which reads the configuration again', () => {
  const argv = process.argv;
  let project: string;
  beforeEach(() => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'native-'));
    jest.spyOn(process, 'cwd').mockReturnValue(project);
  });
  afterEach(() => {
    process.argv = argv;
    jest.restoreAllMocks();
    fs.rmSync(project, { recursive: true, force: true });
  });
  const generated = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    fs.writeFileSync(path.join(project, file), text);
  };
  const building = (platform: string) => {
    process.argv = ['node', '/x/expo-constants/scripts/getAppConfig.js', project, project, platform];
  };
  const NATIVE = {
    android: (id: string) => generated('android/app/build.gradle', `android {\n  defaultConfig {\n    applicationId '${id}'\n  }\n}\n`),
    ios: (id: string) => generated('ios/OfficeSpecies.xcodeproj/project.pbxproj', `\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = ${id};\n`)
  };

  test.each(['android', 'ios'] as const)('stops on %s when the generated project is the other app', (platform) => {
    NATIVE[platform](STAGING.id);
    building(platform);
    expect(() => build('production')).toThrow(/prebuild/);
    expect(() => build('staging')).not.toThrow();
  });

  test('is not stopped outside a native build, so that prebuild can change the app', () => {
    NATIVE.android(STAGING.id);
    expect(() => build('production')).not.toThrow();
  });
});

test('a build that asks for nothing is the staging one', () => {
  expect(build().android?.package).toBe(STAGING.id);
});

test('a misspelled variant stops the build', () => {
  expect(() => build('prod')).toThrow(/APP_VARIANT/);
});

test('the oldest systems are iOS 16.4 and Android 11, with no cleartext traffic and no notifications', () => {
  const config = build('production');
  expect(config.ios?.deploymentTarget).toBe('16.4');
  expect(config.plugins).toContainEqual(['expo-build-properties', { android: { minSdkVersion: 30 } }]);
  expect(JSON.stringify(config)).not.toMatch(/notification|cleartext|googleServices/i);
});

test.each(['staging', 'production'])('the %s iPhone app may use plain HTTP nowhere, not on the local network either', (variant) => {
  // Written out, since Expo's template allows the local network.
  expect(build(variant).ios?.infoPlist?.NSAppTransportSecurity).toEqual({ NSAllowsArbitraryLoads: false, NSAllowsLocalNetworking: false });
});

test('Android backs nothing up, and the app asks for no permission it does not need', () => {
  const config = build('production');
  expect(config.android?.allowBackup).toBe(false);
  expect(config.plugins).toContain('expo-secure-store');
  expect(config.android?.blockedPermissions).toEqual([
    'android.permission.SYSTEM_ALERT_WINDOW', 'android.permission.VIBRATE',
    'android.permission.READ_EXTERNAL_STORAGE', 'android.permission.WRITE_EXTERNAL_STORAGE',
    // expo-application's install referrer library asks for it, and the app never reads a referrer.
    'com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE'
  ]);
});

test('only a development build may use plain HTTP, for the relay on this computer, and it is an app of its own', () => {
  const config = build('development');
  expect(config.android?.package).toBe('com.officespecies.phone.dev');
  expect(config.extra?.variant).toEqual({ tag: 'd', relayOrigin: 'http://127.0.0.1:8787' });
  expect(config.ios?.infoPlist?.NSAppTransportSecurity).toEqual({ NSAllowsArbitraryLoads: false, NSAllowsLocalNetworking: true });
  expect(config.plugins).toContainEqual(['expo-build-properties', { android: { minSdkVersion: 30, usesCleartextTraffic: true } }]);
  for (const variant of ['staging', 'production']) expect(JSON.stringify(build(variant))).not.toMatch(/cleartext|127\.0\.0\.1/i);
});

test('the camera comes without the microphone', () => {
  expect(build('production').plugins).toContainEqual(['expo-camera', expect.objectContaining({ microphonePermission: false, recordAudioAndroid: false })]);
});
