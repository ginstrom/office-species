import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { soundOf, type Chatter, type SoundSettings as Saved } from '@shared/sound';
import type { HarnessConfig } from '@/store/config';

/** Saved at once, like the language: you set a volume by listening to it. */
const save = (sound: Saved): void => { void window.cth.updateConfig({ sound }); };

function Speaker({ on }: { on: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="square" aria-hidden="true" focusable="false">
      <path d="M2 6h2.5L8 3v10L4.5 10H2z" />
      {on ? <path d="M10.5 6a3 3 0 0 1 0 4M12.5 4a6 6 0 0 1 0 8" /> : <path d="M10.5 6l4 4M14.5 6l-4 4" />}
    </svg>
  );
}

/** Mutes everything, from the title bar. The master mute in the settings is the same switch. */
export function MuteButton({ config, style }: { config: HarnessConfig; style: CSSProperties }) {
  const { t } = useTranslation();
  const { on } = soundOf(config.sound);
  const label = on ? t('sound.mute') : t('sound.unmute');
  return (
    <button className="cth-titlebar-nodrag cth-tip" data-sound={on ? 'on' : 'off'} onClick={() => save({ on: !on })} data-tip={label} aria-label={label} style={style}>
      <Speaker on={on} />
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <Volume of="master" label={t('sound.master')} mute={t(sound.on ? 'sound.mute' : 'sound.unmute')} value={sound.master} muted={!sound.on}
            onVolume={(master) => save({ master, on: true })} onMute={(muted) => save({ on: !muted })} />
          <span style={NOTE}>{t('sound.masterDesc')}</span>
        </div>
        <Volume of="effects" label={t('sound.effects')} mute={t(sound.effectsMuted ? 'sound.unmuteEffects' : 'sound.muteEffects')} value={sound.effects} muted={sound.effectsMuted} disabled={!sound.on}
          onVolume={(effects) => save({ effects, effectsMuted: false })} onMute={(effectsMuted) => save({ effectsMuted })} />
        <Volume of="music" label={t('sound.music')} mute={t(sound.musicMuted ? 'sound.unmuteMusic' : 'sound.muteMusic')} value={sound.music} muted={sound.musicMuted} disabled={!sound.on}
          onVolume={(music) => save({ music, musicMuted: false })} onMute={(musicMuted) => save({ musicMuted })} />
        <label style={{ ...ROW, opacity: sound.on ? 1 : 0.5 }}>
          <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={LABEL}>{t('sound.chatter')}</span>
            <span style={NOTE}>{t('sound.chatterDesc')}</span>
          </span>
          <select data-chatter value={sound.chatter} disabled={!sound.on} onChange={(e) => save({ chatter: e.target.value as Chatter })}
            style={{ width: 160, padding: '4px 6px', fontSize: 13, color: 'var(--cth-ink-900)', background: 'var(--cth-paper-100)', border: '1px solid var(--cth-ink-300)' }}>
            {(['off', 'sometimes', 'often'] as const).map((c) => <option key={c} value={c}>{t(`sound.chatter_${c}`)}</option>)}
          </select>
        </label>
      </div>
    </div>
  );
}

/**
 * A mute, a name and a slider. You set a volume by ear, so a drag is heard as it
 * goes, but saved only every so often. Moving the slider of something muted unmutes it.
 */
function Volume({ of, label, mute, value, muted, disabled = false, onVolume, onMute }: {
  of: string; label: string; mute: string; value: number; muted: boolean; disabled?: boolean;
  onVolume: (v: number) => void; onMute: (muted: boolean) => void;
}) {
  const [shown, setShown] = useState(value);
  const due = useRef<{ send: () => void; timer: ReturnType<typeof setTimeout> } | null>(null);
  const flush = (): void => {
    const last = due.current;
    due.current = null;
    if (last) { clearTimeout(last.timer); last.send(); }
  };
  // What's saved is behind the slider until the drag has been sent.
  useEffect(() => { if (!due.current) setShown(value); }, [value]);
  useEffect(() => flush, []);
  return (
    <div data-volume={of} style={{ ...ROW, opacity: disabled ? 0.5 : 1 }}>
      <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <button type="button" className="cth-tip cth-tip-left" data-muted={muted} disabled={disabled} data-tip={mute} aria-label={mute}
          onClick={() => { flush(); onMute(!muted); }}
          style={{ display: 'flex', padding: 4, border: 'none', background: 'none', cursor: disabled ? 'default' : 'pointer', color: muted ? 'var(--cth-ink-500)' : 'var(--cth-ink-900)' }}>
          <Speaker on={!muted} />
        </button>
        <span style={LABEL}>{label}</span>
      </span>
      <input
        type="range" min={0} max={100} step={5} disabled={disabled} aria-label={label} value={Math.round(shown * 100)} style={{ width: 160, opacity: muted && !disabled ? 0.5 : 1 }}
        onChange={(e) => {
          const next = Number(e.target.value) / 100;
          setShown(next);
          const send = (): void => onVolume(next);
          if (due.current) due.current.send = send;
          else due.current = { send, timer: setTimeout(flush, 100) };
        }}
      />
    </div>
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
