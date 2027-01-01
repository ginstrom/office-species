/** Words and times both apps share. */
import { isAgentProvider, providerPreset } from '../agentProvider';

/** A time of day, with the date when it isn't today. */
export function timeText(at: number | string, language: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  const today = date.toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat(language, {
    ...(today ? {} : { month: 'numeric', day: 'numeric' }), hour: '2-digit', minute: '2-digit'
  }).format(date);
}

export const engineName = (engine: string): string => (isAgentProvider(engine) ? providerPreset(engine).label : engine);
