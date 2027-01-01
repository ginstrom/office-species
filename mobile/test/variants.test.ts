import configFor from '../app.config';
import { appVariant } from '../src/variant';

jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: null } }));
const constants = jest.requireMock('expo-constants').default as { expoConfig: unknown };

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

test.each([
  ['staging', 'Office Species Test', 'com.officespecies.phone.test', 's', 'https://relay-staging.officespecies.com'],
  ['production', 'Office Species', 'com.officespecies.phone', 'p', 'https://relay.officespecies.com']
])('the %s app has its own name, identifier, tag and relay', (variant, name, id, tag, relayOrigin) => {
  const config = build(variant);
  expect(config.name).toBe(name);
  expect(config.ios?.bundleIdentifier).toBe(id);
  expect(config.android?.package).toBe(id);
  constants.expoConfig = config;
  expect(appVariant()).toEqual({ tag, relayOrigin });
});

test('a build that asks for nothing is the staging one', () => {
  expect(build().android?.package).toBe('com.officespecies.phone.test');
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

test('Android backs nothing up, and the app asks for no permission it does not need', () => {
  const config = build('production');
  expect(config.android?.allowBackup).toBe(false);
  expect(config.plugins).toContain('expo-secure-store');
  expect(config.android?.blockedPermissions).toEqual([
    'android.permission.SYSTEM_ALERT_WINDOW', 'android.permission.VIBRATE',
    'android.permission.READ_EXTERNAL_STORAGE', 'android.permission.WRITE_EXTERNAL_STORAGE'
  ]);
});

test('the app refuses to run without its variant', () => {
  constants.expoConfig = { extra: {} };
  expect(() => appVariant()).toThrow();
});
