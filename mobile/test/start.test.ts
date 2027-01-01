// The entry point: nothing of the app is mounted, so nothing connects or reads storage, before the variant check.
jest.mock('expo', () => ({ ...jest.requireActual('expo'), registerRootComponent: jest.fn() }));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { extra: { variant: { tag: 'p', relayOrigin: 'https://relay.officespecies.com' } } } }
}));
jest.mock('expo-application', () => ({ __esModule: true, applicationId: null }));
jest.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US', languageCode: 'en' }] }));

jest.mock('../App', () => ({ __esModule: true, default: () => null }));
const mockOffice = { start: jest.fn(async () => undefined), subscribe: jest.fn(() => () => undefined), view: jest.fn(), front: jest.fn(), offline: jest.fn() };
const mockOpen = jest.fn((_variant: unknown) => mockOffice);
jest.mock('../src/live', () => ({ openOffice: (variant: unknown) => mockOpen(variant) }));
beforeEach(() => jest.clearAllMocks());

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
  expect(mockOpen).toHaveBeenCalledWith({ tag: 'p', relayOrigin: 'https://relay.officespecies.com' });
  expect(mockOffice.start).toHaveBeenCalledTimes(1);
  // Nor has it the entry that only a development build has.
  const app = (registered.mock.calls[0][0] as () => { props: { Entry?: unknown } })();
  expect(app.props.Entry).toBeUndefined();
});

test.each(['com.officespecies.phone.test', 'com.example.copy'])('the app %s does not start with production settings', (id) => {
  const { registered, error } = start(id);
  expect(String(error)).toMatch(/Office Species can't start/);
  expect(registered).not.toHaveBeenCalled();
  expect(mockOpen).not.toHaveBeenCalled();
});
