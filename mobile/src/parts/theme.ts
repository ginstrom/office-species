/** The app's colors and sizes, all of them. The light ones are the old web page's. */
import { useColorScheme } from 'react-native';

export interface Palette {
  paper: string; card: string; ink: string; quiet: string; line: string;
  /** Behind a tag, and the text on it. */
  mark: string; onMark: string;
  good: string;
}

export const palettes: Record<'light' | 'dark', Palette> = {
  light: { paper: '#f6efe0', card: '#fffaf0', ink: '#2b2620', quiet: '#4a4238', line: '#8d8272', mark: '#ffe08a', onMark: '#2b2620', good: '#1a5230' },
  dark: { paper: '#1f1b16', card: '#2b2620', ink: '#f6efe0', quiet: '#cfc5b4', line: '#8d8272', mark: '#ffe08a', onMark: '#2b2620', good: '#8fd6a5' }
};

/** How much of a page is left when it may be out of date. It can still be read. */
export const DIM = 0.8;

/** Text sizes grow with the phone's own setting, so nothing here is the height of something with text in it. */
export const sizes = { gap: 8, page: 16, touch: 48, corner: 4, edge: 2, title: 22, heading: 19, body: 17, small: 15 } as const;

/** How far text in the bar at the top can grow: the system sets the bar's height. */
export const BAR_GROWS = 1.4;
/** The title's size there. iOS doesn't make it grow with the phone's text size, and Android does, without an end. */
export const titleSize = (os: string, fontScale: number): number => {
  const grown = Math.min(fontScale, BAR_GROWS);
  return os === 'android' ? 20 * grown / fontScale : 17 * grown;
};

export const useColors = (): Palette => palettes[useColorScheme() === 'dark' ? 'dark' : 'light'];
