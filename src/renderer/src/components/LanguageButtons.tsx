import { useTranslation } from 'react-i18next';
import { OFFERED_LANGUAGES, setLanguage } from '@/i18n';

/** The languages as buttons, each named in itself, for the first screen: someone
 *  who can't read the language it opened in can still find their own. */
export function LanguageButtons() {
  const { t, i18n } = useTranslation();
  if (OFFERED_LANGUAGES.length < 2) return null;
  return (
    <div role="group" aria-label={t('settings.general.language')} style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      {OFFERED_LANGUAGES.map((l) => {
        const chosen = l.code === i18n.language;
        return (
          <button
            key={l.code}
            type="button"
            lang={l.code}
            aria-pressed={chosen}
            onClick={() => setLanguage(l.code)}
            style={{
              padding: '3px 8px', border: 'none', cursor: 'pointer', fontSize: 12, lineHeight: '18px',
              color: 'var(--cth-ink-900)',
              background: chosen ? 'var(--cth-mint-light)' : 'var(--cth-paper-100)',
              boxShadow: `inset 0 0 0 ${chosen ? 2 : 1}px ${chosen ? 'var(--cth-mint)' : 'var(--cth-ink-300)'}`
            }}
          >{l.label}</button>
        );
      })}
    </div>
  );
}
