/**
 * The faces a language asks for in its locale.json. They go after our Latin
 * faces and before the general stack, which names Chinese fonts first: without
 * this, kanji such as 直 and 骨 can come out in their Chinese forms.
 */
import type { LocaleInfo } from '@shared/locales';

const FILES = import.meta.glob<string>('../../../locales/*/fonts/*.woff2', { eager: true, query: '?url', import: 'default' });

let mono: string[] = [];
let ui: string[] = [];

const quoted = (names: readonly string[]): string => names.map((name) => `"${name.replace(/["\\]/g, '')}"`).join(', ');

export function useLocaleFonts(info: LocaleInfo): void {
  mono = info.fonts?.mono ?? [];
  ui = info.fonts?.ui ?? [];
  const root = document.documentElement.style;
  for (const [slot, names] of [['ui', ui], ['mono', mono], ['pixel', info.fonts?.pixel ?? []]] as const) {
    if (names.length) root.setProperty(`--cth-locale-${slot}`, quoted(names));
    else root.removeProperty(`--cth-locale-${slot}`);
  }

  document.getElementById('cth-locale-fonts')?.remove();
  if (!info.bundledFonts?.length) return;
  const style = document.createElement('style');
  style.id = 'cth-locale-fonts';
  style.textContent = info.bundledFonts.map((font) => {
    const url = FILES[`../../../locales/${info.code}/fonts/${font.file}`];
    return `@font-face { font-family: "${font.family}"; src: url("${url}") format("woff2"); font-display: swap;${font.sizeAdjust ? ` size-adjust: ${font.sizeAdjust};` : ''} }`;
  }).join('\n');
  document.head.appendChild(style);
}

/** For terminals and Monaco, which measure the font and can't take a CSS variable. */
export function monoStack(): string {
  return ['"JetBrains Mono"', '"SF Mono"', 'Menlo', ...(mono.length ? [quoted(mono)] : []), 'monospace'].join(', ');
}

/** For text drawn on the office floor, which can't either. Latin stays in the
 *  system's monospace face, which upstream chose for legibility at this size. */
export function floorStack(): string {
  return ui.length ? `Menlo, "DejaVu Sans Mono", ${quoted(ui)}, monospace` : 'monospace';
}
