import { act, render, screen } from '@testing-library/react-native';
import App from '../App';
import { speak, startI18n } from '../src/i18n';

jest.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US', languageCode: 'en' }] }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

// The native header draws the title, so it is a prop of the tree and not a text.
const header = () => JSON.stringify(screen.toJSON());

test('the only screen is the placeholder, in the language the app speaks', async () => {
  startI18n();
  await render(<App />);
  expect(header()).toContain('"title":"Connect to your computer"');
  expect(screen.getByText(/open Settings, then Phone/)).toBeOnTheScreen();

  await act(() => speak('ja'));
  expect(header()).toContain('"title":"パソコンとつなぐ"');
  expect(screen.getByText(/コンピューター|パソコン/)).toBeOnTheScreen();
  expect(screen.queryByText(/open Settings, then Phone/)).toBeNull();
});
