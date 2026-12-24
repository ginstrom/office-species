// Text drawn on the office floor, for the language in use.
import { CanvasTextMetrics } from 'pixi.js';
import { cutBubble, mayBreakBetween } from '@shared/bubble';
import { localeInfo } from '@/i18n';

/** For a language whose locale.json doesn't say. */
const DEFAULT_COLUMNS = 150;

// Pixi asks this for every pair of letters in a word that may be split.
CanvasTextMetrics.canBreakChars = (char, nextChar, token, _index, breakWords) =>
  breakWords && mayBreakBetween(char, nextChar, token);

export function fitBubble(text: string): string {
  return cutBubble(text, localeInfo().bubble?.columns ?? DEFAULT_COLUMNS);
}

export { floorStack as bubbleFont } from '@/i18n/localeFonts';
