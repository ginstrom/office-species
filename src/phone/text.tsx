/** Words and times the pages share. */
import { useTranslation } from 'react-i18next';
import { engineName, timeText } from '../shared/phoneClient/text';

/** `timeText` in the page's language. */
export function useTime(): (at: number | string) => string {
  const { i18n } = useTranslation();
  return (at) => timeText(at, i18n.language);
}

export { engineName };

/** Text that came from the office, shown as it is: never as HTML or Markdown. */
export const Said = ({ children, className }: { children: React.ReactNode; className?: string }) => (
  <span data-office className={className ? `said ${className}` : 'said'}>{children}</span>
);
