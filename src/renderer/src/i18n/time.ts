import type { TFunction } from 'i18next';
import { formatMinute, normalizeWeekly } from '../../../shared/weeklySchedule';

const UNIT: Record<string, string> = { mo: 'months', w: 'weeks', d: 'days', h: 'hours', m: 'minutes', s: 'seconds' };

/** Our short spans, "now", "12m" or "3h 5m", in the language in use. */
export function spanWords(span: string, t: TFunction): string {
  if (span === 'now') return t('interval.now');
  return span.replace(/(\d+)(mo|[wdhms])\b/g, (_, n: string, unit: string) => t(`interval.${UNIT[unit]}`, { n }));
}

/** Sunday first, as Date.getDay() counts. */
export function weekdayNames(language: string, width: 'narrow' | 'short' | 'long'): string[] {
  const { format } = new Intl.DateTimeFormat(language, { weekday: width, timeZone: 'UTC' });
  return Array.from({ length: 7 }, (_, day) => format(Date.UTC(2023, 0, 1 + day))); // a Sunday
}

/** "weekdays at 09:00 (Asia/Tokyo)", "Mon, Thu at 14:30". */
export function weeklyWords(schedule: unknown, t: TFunction, language: string): string {
  const weekly = normalizeWeekly(schedule);
  if (!weekly) return '';
  const time = `${formatMinute(weekly.minute)}${weekly.zone ? ` (${weekly.zone})` : ''}`;
  const set = { '0,1,2,3,4,5,6': 'everyDayAt', '1,2,3,4,5': 'weekdaysAt', '0,6': 'weekendsAt' }[weekly.days.join(',')];
  if (set) return t(`schedulesSection.${set}`, { time });
  const names = weekdayNames(language, 'short');
  const days = new Intl.ListFormat(language, { type: 'conjunction', style: 'narrow' }).format(weekly.days.map((day) => names[day]));
  return t('schedulesSection.daysAt', { days, time });
}
