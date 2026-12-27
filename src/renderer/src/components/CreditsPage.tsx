/** Who made what. The two projects we borrow from come first. */
import { useTranslation } from 'react-i18next';
import license from '../../../../LICENSE?raw';
import assetsLicense from '../../../../LICENSE-ASSETS?raw';
import upstreamLicense from '../../../../LICENSE-UPSTREAM?raw';
import fontsLicense from '@/assets/fonts/LICENSE.txt?raw';
import japaneseFontLicense from '../../../locales/ja/fonts/LICENSE.txt?raw';
import x509License from '../../../../node_modules/@peculiar/x509/LICENSE?raw';
import asn1X509License from '../../../../node_modules/@peculiar/asn1-x509/LICENSE?raw';
import asn1SchemaLicense from '../../../../node_modules/@peculiar/asn1-schema/LICENSE?raw';
import reflectLicense from '../../../../node_modules/reflect-metadata/LICENSE?raw';
import webPushLicense from '../../../../node_modules/web-push/LICENSE?raw';
import mplText from '../../../../LICENSE-MPL-2.0?raw';
import qrcodeLicense from '../../../../node_modules/qrcode/license?raw';
import jsqrLicense from '../../../../node_modules/jsqr/LICENSE?raw';
import { NAMES, PACKAGES, PROJECTS } from './credits';
import './credits.css';

/** The notices themselves, word for word, so never translated. */
const NOTICES = [
  { id: 'upstream', text: upstreamLicense },
  { id: 'ours', text: license },
  { id: 'assets', text: assetsLicense },
  { id: 'fonts', text: `${fontsLicense}\n\n${japaneseFontLicense}` }
] as const;

const PACKAGE_LICENSES: Record<(typeof PACKAGES)[number]['name'], string> = {
  '@peculiar/x509': x509License,
  '@peculiar/asn1-x509': asn1X509License,
  '@peculiar/asn1-schema': asn1SchemaLicense,
  'reflect-metadata': reflectLicense,
  'web-push': `${webPushLicense}\n${mplText}`,
  qrcode: qrcodeLicense,
  jsqr: jsqrLicense
};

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
            <p>{t(`credits.${id}.what`, NAMES)}</p>
            <a href={url} onClick={(e) => { e.preventDefault(); void window.cth.openExternal(url); }}>{url.replace('https://', '')}</a>
          </li>
        ))}
      </ul>
      <p>{t('credits.voices')}</p>
      <p>{t('credits.fonts')}</p>
      <p>{t('credits.parody', NAMES)}</p>
      {NOTICES.map(({ id, text }) => (
        <details key={id} data-notice={id}>
          <summary>{t(`credits.notices.${id}`, NAMES)}</summary>
          <pre lang="en">{text}</pre>
        </details>
      ))}
      {PACKAGES.map(({ name, license: terms, source }) => (
        <details key={name} data-package={name}>
          <summary><code>{name} · {terms}</code></summary>
          <a href={source} onClick={(e) => { e.preventDefault(); void window.cth.openExternal(source); }}>{source.replace('https://', '')}</a>
          <pre lang="en">{PACKAGE_LICENSES[name]}</pre>
        </details>
      ))}
    </div>
  );
}
