import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { soundOf, type Chatter, type SoundSettings as Saved } from '@shared/sound';
import type { HarnessConfig } from '@/store/config';
import { PixelButton } from './PixelButton';

/** Saved at once, like the language: you set a volume by listening to it. */
const save = (sound: Saved | undefined, change: Saved): void => { void window.cth.updateConfig({ sound: { ...sound, ...change } }); };

/** The one control that mutes everything, for the title bar. */
export function MuteButton({ config, style }: { config: HarnessConfig; style: CSSProperties }) {
  const { t } = useTranslation();
  const { on } = soundOf(config.sound);
  const label = on ? t('sound.mute') : t('sound.unmute');
  return (
    <button className="cth-titlebar-nodrag cth-tip" data-sound={on ? 'on' : 'off'} onClick={() => save(config.sound, { on: !on })} data-tip={label} aria-label={label} style={style}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="square" aria-hidden="true" focusable="false">
        <path d="M2 6h2.5L8 3v10L4.5 10H2z" />
        {on ? <path d="M10.5 6a3 3 0 0 1 0 4M12.5 4a6 6 0 0 1 0 8" /> : <path d="M10.5 6l4 4M14.5 6l-4 4" />}
      </svg>
    </button>
  );
}

const ROW: CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 };
const LABEL: CSSProperties = { fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-900)' };
const NOTE: CSSProperties = { fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' };

export function SoundSettings({ config, head }: { config: HarnessConfig; head: CSSProperties }) {
  const { t } = useTranslation();
  const sound = soundOf(config.sound);
  return (
    <div>
      <div style={head}>{t('sound.title')}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={ROW}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={LABEL}>{t('sound.play')}</span>
            <span style={NOTE}>{t('sound.playDesc')}</span>
          </div>
          <PixelButton variant={sound.on ? 'primary' : 'secondary'} size="sm" onClick={() => save(config.sound, { on: !sound.on })}>
            {sound.on ? t('common.on') : t('common.off')}
          </PixelButton>
        </div>
        <Volume label={t('sound.music')} value={sound.music} disabled={!sound.on} onChange={(music) => save(config.sound, { music })} />
        <Volume label={t('sound.effects')} value={sound.effects} disabled={!sound.on} onChange={(effects) => save(config.sound, { effects })} />
        <label style={{ ...ROW, opacity: sound.on ? 1 : 0.5 }}>
          <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={LABEL}>{t('sound.chatter')}</span>
            <span style={NOTE}>{t('sound.chatterDesc')}</span>
          </span>
          <select data-chatter value={sound.chatter} disabled={!sound.on} onChange={(e) => save(config.sound, { chatter: e.target.value as Chatter })}
            style={{ width: 160, padding: '4px 6px', fontSize: 13, color: 'var(--cth-ink-900)', background: 'var(--cth-paper-100)', border: '1px solid var(--cth-ink-300)' }}>
            {(['off', 'sometimes', 'often'] as const).map((c) => <option key={c} value={c}>{t(`sound.chatter_${c}`)}</option>)}
          </select>
        </label>
      </div>
    </div>
  );
}

function Volume({ label, value, disabled, onChange }: { label: string; value: number; disabled: boolean; onChange: (v: number) => void }) {
  const [shown, setShown] = useState(value);
  useEffect(() => setShown(value), [value]);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <label style={{ ...ROW, opacity: disabled ? 0.5 : 1 }}>
      <span style={LABEL}>{label}</span>
      <input
        type="range" min={0} max={100} step={5} disabled={disabled} value={Math.round(shown * 100)} style={{ width: 160 }}
        onChange={(e) => {
          const next = Number(e.target.value) / 100;
          setShown(next);
          // A drag is one change to the file, not twenty.
          clearTimeout(timer.current);
          timer.current = setTimeout(() => onChange(next), 150);
        }}
      />
    </label>
  );
}

/** Asked on the first screen, with no answer filled in. Nothing plays until there is one. */
export function SoundQuestion({ answer, onAnswer }: { answer: boolean | undefined; onAnswer: (on: boolean) => void }) {
  const { t } = useTranslation();
  return (
    <div role="group" aria-label={t('sound.ask')} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontFamily: 'var(--cth-font-display)', fontSize: 10, color: 'var(--cth-ink-700)' }}>{t('sound.ask')}</div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        {([[true, 'sound.yes'], [false, 'sound.no']] as const).map(([on, words]) => {
          const chosen = answer === on;
          return (
            <button key={words} type="button" aria-pressed={chosen} onClick={() => onAnswer(on)} style={{
              padding: '8px 12px', border: 'none', cursor: 'pointer', textAlign: 'left', fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-900)',
              background: chosen ? 'var(--cth-mint-light)' : 'var(--cth-paper-100)',
              boxShadow: `inset 0 0 0 ${chosen ? 2 : 1}px ${chosen ? 'var(--cth-mint)' : 'var(--cth-ink-300)'}`
            }}>{t(words)}</button>
          );
        })}
      </div>
      <div style={NOTE}>{t('sound.askNote')}</div>
    </div>
  );
}
