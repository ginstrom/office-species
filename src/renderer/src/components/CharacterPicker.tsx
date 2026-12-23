import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { SpritePortrait } from './SpritePortrait';
import { HIREABLE_CAST, PORTRAIT_H, PORTRAIT_W, castMemberFor, type OfficeCharacterName } from '@/scene/office/castRoster';
import type { AccentColorName } from '@/design/tokens';

export interface CharacterPickerProps {
  value: OfficeCharacterName;
  /** `displayName` is the name the picker suggests for the agent. */
  onPick: (character: OfficeCharacterName, displayName?: string) => void;
  accent: AccentColorName;
  /** Pixels per sprite pixel on the tiles. */
  scale?: number;
}

/**
 * The character picker, for Add Agent and Edit Agent. It offers the animals
 * that can be hired. Upstream also offers custom avatars and generated presets
 * here, but both draw people, so they're left out until they can draw animals.
 */
export function CharacterPicker({ value, onPick, accent, scale = 2 }: CharacterPickerProps) {
  const { t } = useTranslation();
  const current = castMemberFor(value);
  // The bear isn't for hire, but his own edit screen has to show him.
  const cast = current && !HIREABLE_CAST.includes(current) ? [current, ...HIREABLE_CAST] : HIREABLE_CAST;

  return (
    <Group title={t('avatars.picker.cast')}>
      {cast.map((c) => (
        <Tile
          key={c.name}
          accent={accent}
          scale={scale}
          active={current?.name === c.name}
          character={c.name}
          label={c.displayName}
          title={`${c.displayName}: ${c.blurb}`}
          onClick={() => onPick(c.name, c.displayName)}
        />
      ))}
    </Group>
  );
}

// ─── pieces ──────────────────────────────────────────────────────────────────

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <span style={{ fontFamily: 'var(--cth-font-ui)', fontSize: 11, color: 'var(--cth-ink-500)' }}>{title}</span>
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{children}</div>
    </div>
  );
}

interface TileProps {
  active: boolean;
  accent: AccentColorName;
  scale: number;
  character: OfficeCharacterName;
  label: string;
  title: string;
  onClick: () => void;
}

/** One selectable sprite. The markup and the tokens are the ones the two
 *  modals used for the cast, so the cast looks exactly as it did. */
function Tile({ active, accent, scale, character, label, title, onClick }: TileProps) {
  const boxW = Math.round(PORTRAIT_W * scale) + 8, boxH = Math.round(PORTRAIT_H * scale);
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      style={{
        padding: 4,
        background: active ? `var(--cth-${accent}-light)` : 'var(--cth-cream-100)',
        boxShadow: active ? 'inset 0 0 0 1.5px var(--cth-ink-500)' : 'inset 0 0 0 1px var(--cth-ink-100)',
        cursor: 'pointer', border: 'none', width: boxW + 28,
        display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4
      }}
    >
      <div style={{ width: boxW, height: boxH, display: 'flex', alignItems: 'flex-end', justifyContent: 'center', overflow: 'hidden' }}>
        <SpritePortrait character={character} scale={scale} />
      </div>
      <span style={{
        fontSize: scale >= 2 ? 11 : 10, color: 'var(--cth-ink-700)', maxWidth: boxW + 20,
        textAlign: 'center', lineHeight: 1.2, overflowWrap: 'anywhere'
      }}>{label}</span>
    </button>
  );
}
