/** Who made what. The two projects we borrow from come first. */
import { useTranslation } from 'react-i18next';
import license from '../../../../LICENSE?raw';
import assetsLicense from '../../../../LICENSE-ASSETS?raw';
import upstreamLicense from '../../../../LICENSE-UPSTREAM?raw';
import fontsLicense from '@/assets/fonts/LICENSE.txt?raw';
import japaneseFontLicense from '../../../locales/ja/fonts/LICENSE.txt?raw';
import './credits.css';

const PROJECTS = [
  { id: 'munderDifflin', name: 'Munder Difflin', license: 'MIT', url: 'https://github.com/HarnessMD/munder-difflin' },
  { id: 'theOffice', name: 'the-office', license: 'ISC', url: 'https://github.com/shahar061/the-office' },
  { id: 'ours', name: 'Office Species', license: 'MIT', url: 'https://github.com/ginstrom/office-species' }
] as const;

/** The notices themselves, word for word, so never translated. */
const NOTICES = [
  { id: 'upstream', text: upstreamLicense },
  { id: 'ours', text: license },
  { id: 'assets', text: assetsLicense },
  { id: 'fonts', text: `${fontsLicense}\n\n${japaneseFontLicense}` }
] as const;

export function Credits() {
  const { t } = useTranslation();
  return (
    <div className="cth-credits">
      <p>{t('credits.intro')}</p>
      <ul>
        {PROJECTS.map(({ id, name, license: terms, url }) => (
          <li key={id} data-credit={id}>
            <h3>{name}</h3>
            <small>{t(`credits.${id}.by`)} · {terms}</small>
            <p>{t(`credits.${id}.what`)}</p>
            <a href={url} onClick={(e) => { e.preventDefault(); void window.cth.openExternal(url); }}>{url.replace('https://', '')}</a>
          </li>
        ))}
      </ul>
      <p>{t('credits.voices')}</p>
      <p>{t('credits.fonts')}</p>
      <p>{t('credits.parody')}</p>
      {NOTICES.map(({ id, text }) => (
        <details key={id} data-notice={id}>
          <summary>{t(`credits.notices.${id}`)}</summary>
          <pre lang="en">{text}</pre>
        </details>
      ))}
    </div>
  );
}
