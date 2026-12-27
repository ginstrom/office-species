/** How temps' levels, models, times and costs are said on screen. */
import type { TFunction } from 'i18next';
import { findModel, type CatalogAnswer } from '@shared/levels';
import type { CostLine } from '@shared/tempScreens';

export function relAge(ms: number): string {
  if (ms < 1000) return '0s';
  const s = Math.round(ms / 1000);
  if (s < 90) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

export function fmtTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

/** The engine's name for a model, or the ID where no list has it. */
export function modelLabel(catalogs: readonly CatalogAnswer[], id: string): string {
  for (const catalog of catalogs) {
    const found = findModel(catalog, id);
    if (found) return found.label;
  }
  return id;
}

/** US dollars in every language, written the locale's way. */
export function dollars(language: string, usd: number): string {
  return new Intl.NumberFormat(language, { style: 'currency', currency: 'USD' }).format(usd);
}

export function costWords(line: CostLine, t: TFunction, language: string): string {
  const amount = dollars(language, line.usd);
  const cent = dollars(language, 0.01);
  switch (line.kind) {
    case 'exact': return amount;
    case 'under': return t('levels.finished.underCent', { amount: cent });
    case 'unknown': return t('levels.finished.priceUnknown');
    case 'atLeast': return t('levels.finished.atLeast', { amount, count: line.unknown });
    default: return t('levels.finished.atLeastUnder', { amount: cent, count: line.unknown });
  }
}
