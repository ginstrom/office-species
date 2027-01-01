// The entry point: nothing of the app is mounted, so nothing connects or reads storage, before the variant check.
jest.mock('expo', () => ({ ...jest.requireActual('expo'), registerRootComponent: jest.fn() }));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { extra: { variant: { tag: 'p', relayOrigin: 'https://relay.officespecies.com' } } } }
}));
jest.mock('expo-application', () => ({ __esModule: true, applicationId: null }));
jest.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US', languageCode: 'en' }] }));

function start(applicationId: string) {
  let registered = jest.fn();
  let error: unknown;
  jest.isolateModules(() => {
    (jest.requireMock('expo-application') as { applicationId: string }).applicationId = applicationId;
    registered = jest.requireMock('expo').registerRootComponent;
    registered.mockClear();
    try {
      require('../index');
    } catch (thrown) {
      error = thrown;
    }
  });
  return { registered, error };
}

test('the app starts when its settings are its own', () => {
  const { registered, error } = start('com.officespecies.phone');
  expect(error).toBeUndefined();
  expect(registered).toHaveBeenCalledTimes(1);
});

test.each(['com.officespecies.phone.test', 'com.example.copy'])('the app %s does not start with production settings', (id) => {
  const { registered, error } = start(id);
  expect(String(error)).toMatch(/Office Species can't start/);
  expect(registered).not.toHaveBeenCalled();
});
