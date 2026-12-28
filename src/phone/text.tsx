/** Words and times the pages share. */
import { useTranslation } from 'react-i18next';
import { providerPreset, isAgentProvider } from '../shared/agentProvider';

/** A time of day, with the date when it isn't today. */
export function useTime(): (at: number | string) => string {
  const { i18n } = useTranslation();
  return (at) => {
    const date = new Date(at);
    if (Number.isNaN(date.getTime())) return '';
    const today = date.toDateString() === new Date().toDateString();
    return new Intl.DateTimeFormat(i18n.language, {
      ...(today ? {} : { month: 'numeric', day: 'numeric' }), hour: '2-digit', minute: '2-digit'
    }).format(date);
  };
}

export const engineName = (engine: string): string => (isAgentProvider(engine) ? providerPreset(engine).label : engine);

/** Text that came from the office, shown as it is: never as HTML or Markdown. */
export const Said = ({ children, className }: { children: React.ReactNode; className?: string }) => (
  <span data-office className={className ? `said ${className}` : 'said'}>{children}</span>
);
