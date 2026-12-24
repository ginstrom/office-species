/**
 * Messages that main writes in English and the window shows: refusals, git's
 * answers, why the breaker tripped. Main keeps upstream's words, so none of
 * those lines conflict in a sync. They're put into the language in use here, at
 * the moment they're shown.
 *
 * The English text in app.json (native.known) is the pattern: its placeholders
 * match anything and are carried over. test/locales.test.cjs fails when a
 * pattern no longer matches anything in the source. A message with no entry, such as an
 * error from the system or from git itself, is shown as it is.
 */
import { native as english } from '../locales/en/app.json';

type Translate = (key: string, vars: Record<string, string>) => string;

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function patternOf(text: string): RegExp {
  const parts = text.split(/\{\{(\w+)\}\}/).map((part, i) => (i % 2 ? `(?<${part}>[\\s\\S]+?)` : escaped(part)));
  return new RegExp(`^${parts.join('')}$`);
}

let patterns: Array<[string, RegExp]> | null = null;

export function knownText(message: string, t: Translate): string {
  // The fuller text first, so that a short pattern can't swallow a longer message.
  patterns ??= Object.entries(english.known)
    .sort(([, a], [, b]) => b.replace(/\{\{\w+\}\}/g, '').length - a.replace(/\{\{\w+\}\}/g, '').length)
    .map(([key, text]) => [key, patternOf(text)]);
  for (const [key, pattern] of patterns) {
    const hit = pattern.exec(message);
    if (hit) return t(`native.known.${key}`, { ...hit.groups });
  }
  return message;
}
