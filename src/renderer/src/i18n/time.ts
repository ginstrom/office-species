import type { TFunction } from 'i18next';

const UNIT: Record<string, string> = { mo: 'months', w: 'weeks', d: 'days', h: 'hours', m: 'minutes', s: 'seconds' };

/** Our short spans, "now", "12m" or "3h 5m", in the language in use. */
export function spanWords(span: string, t: TFunction): string {
  if (span === 'now') return t('interval.now');
  return span.replace(/(\d+)(mo|[wdhms])\b/g, (_, n: string, unit: string) => t(`interval.${UNIT[unit]}`, { n }));
}
