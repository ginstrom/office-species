/**
 * PERMISSION REQUESTS HELD FOR A PHONE (design 4.5). Somebody at the desk sees
 * what is asked, exactly, and can take it to the terminal. There is no allow or
 * deny here: the terminal is where you answer at the desk. Only for Codex and
 * sub agents, whose terminals show nothing meanwhile. Claude Code's main agent is
 * asking in its own already, and a card would lie over the question.
 */
import { useEffect, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { Held } from '@shared/approval';
import { providerPreset } from '@shared/agentProvider';
import { hasRtl, showAction, showText, type Line } from '@shared/showAction';
import { useStore } from '@/store/store';
import { PixelButton } from './PixelButton';

/** How long the line about a request that went back stays. */
const SAID_MS = 30_000;

const BOX: CSSProperties = {
  padding: 12, display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 480, width: 'min(480px, 90vw)', pointerEvents: 'auto',
  background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1.5px var(--cth-ink-500), inset 0 0 0 4px var(--cth-coral), 4px 4px 0 0 var(--cth-ink-900)',
  fontFamily: 'var(--cth-font-ui)', fontSize: 16, lineHeight: 1.7, color: 'var(--cth-ink-900)', overflowWrap: 'anywhere'
};
/** In the order it's written, with every space, and nothing drawn as something it isn't. */
const CODE: CSSProperties = {
  fontFamily: 'var(--cth-font-mono)', direction: 'ltr', unicodeBidi: 'bidi-override', whiteSpace: 'break-spaces', textAlign: 'left',
  fontVariantLigatures: 'none', hyphens: 'none', background: 'var(--cth-cream-100)', padding: '2px 6px'
};
const CP: CSSProperties = { border: '1px solid var(--cth-ink-900)', background: 'var(--cth-coral-light)', padding: '0 2px' };

function Code({ lines }: { lines: Line[] }) {
  return (
    <div dir="ltr" style={CODE}>
      {lines.map((line, i) => (
        <div key={i} style={{ display: 'flex', gap: 8 }}>
          {lines.length > 1 && <span aria-hidden style={{ minWidth: '2em', textAlign: 'right', userSelect: 'none', opacity: 0.6 }}>{i + 1}</span>}
          {/* Nothing paints outside its own line. */}
          <span style={{ flex: 1, minWidth: 0, unicodeBidi: 'bidi-override', overflow: 'hidden' }}>
            {line.map((part, j) => ('code' in part ? <span key={j} style={CP}>{part.code}</span> : <span key={j}>{part.text}</span>))}
            {!line.length && <br />}
          </span>
        </div>
      ))}
    </div>
  );
}

export function HeldCard({ held, name, answer }: { held: Held; name: string; answer: () => void }) {
  const { t } = useTranslation();
  const shown = showAction(held);
  const title = t('phone.approval.card.title', { agent: held.helper ? t('phone.approval.helperOf', { agent: name }) : name });
  return (
    <section data-approval-card={held.id} style={BOX} aria-label={title}>
      <strong role="alert">{title}</strong>
      <div style={{ maxHeight: '40vh', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div>{providerPreset(held.engine).label}</div>
        <Code lines={showText(held.cwd)} />
        {shown ? (
          <>
            <Code lines={shown.tool} />
            {shown.fields.map((field, i) => (
              <div key={i}>
                {field.known ? <div>{t(`phone.approval.field.${field.known}`)}</div> : <Code lines={field.name} />}
                {field.literal && <div>{t('phone.approval.literal')}</div>}
                {field.empty ? <div>{t('phone.approval.empty')}</div> : <Code lines={field.value} />}
              </div>
            ))}
            {(shown.rtl || hasRtl(held.cwd)) && <div>{t('phone.approval.rtl')}</div>}
            {shown.reason && <div><div>{t('phone.approval.agentSays')}</div><Code lines={shown.reason} /></div>}
          </>
        ) : <div>{t('phone.approval.cannotShow')}</div>}
      </div>
      <div><PixelButton variant="primary" style={{ minHeight: 44 }} onClick={answer}>{t('phone.approval.card.terminal')}</PixelButton></div>
    </section>
  );
}

/** Of those that went back to their terminals, the agents' that have asked nothing new since. */
export const stillAsking = (returned: Held[], held: Held[]): Held[] => returned.filter((r) => !held.some((h) => h.agent === r.agent));

/** What main holds and has dropped, as it changes. */
function useHeld(): { held: Held[]; returned: Held[]; dropped: Held[]; forget: (id: string) => void } {
  const [held, setHeld] = useState<Held[]>([]);
  const [returned, setReturned] = useState<Held[]>([]);
  // Main's own list: a line stays until it's closed or its reason goes, and a reload gets it back.
  const [dropped, setDropped] = useState<Held[]>([]);
  useEffect(() => {
    let told = false;
    const off = window.cth.onApprovalsChanged?.((list) => {
      told = true;
      setHeld(list);
      // A new request: the line about the terminal would be about an older one.
      setReturned((back) => stillAsking(back, list));
    });
    // After a reload of the window.
    void window.cth.approvalList?.().then((list) => { if (!told) setHeld(list); }).catch(() => {});
    const offReturned = window.cth.onApprovalReturned?.((one) => {
      setReturned((list) => [...list.filter((h) => h.agent !== one.agent), one]);
      setTimeout(() => setReturned((list) => list.filter((h) => h.id !== one.id)), SAID_MS);
    });
    let toldDropped = false;
    const offDropped = window.cth.onApprovalsDropped?.((list) => { toldDropped = true; setDropped(list); });
    void window.cth.approvalDropped?.().then((list) => { if (!toldDropped) setDropped(list); }).catch(() => {});
    return () => { off?.(); offReturned?.(); offDropped?.(); };
  }, []);
  return { held, returned, dropped, forget: (id) => setReturned((list) => list.filter((h) => h.id !== id)) };
}

/** Does its terminal show nothing while a phone has the request? */
const silent = (h: Held): boolean => h.engine !== 'claude' || !!h.helper;

export function ApprovalCard(): JSX.Element | null {
  const { t } = useTranslation();
  const all = useHeld();
  const { dropped, forget } = all;
  const held = all.held.filter(silent);
  const returned = all.returned.filter(silent);
  const agents = useStore((s) => s.agents);
  if (!held.length && !returned.length && !dropped.length) return null;
  const nameOf = (id: string): string => agents.find((a) => a.id === id)?.name ?? id;
  const toTerminal = (one: Held): void => {
    void window.cth.approvalRelease(one.id);
    const s = useStore.getState();
    s.select(one.agent);
    if (s.agents.find((a) => a.id === one.agent)?.isGod) s.requestCommandCenterTab('terminal');
    // Shows the terminal without changing how the app opens next time.
    s.refocusFullscreen(one.agent);
    window.dispatchEvent(new CustomEvent('cth:show-terminal'));
  };
  return (
    <div data-approval-cards style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: '80vh', overflow: 'auto' }}>
      {held.map((one) => <HeldCard key={one.id} held={one} name={nameOf(one.agent)} answer={() => toTerminal(one)} />)}
      {returned.map((one) => (
        <div key={one.id} data-approval-returned role="status" style={{ ...BOX, flexDirection: 'row', alignItems: 'center' }}>
          <span style={{ flex: 1 }}>{t('phone.approval.card.returned', { agent: nameOf(one.agent) })}</span>
          <PixelButton variant="ghost" size="sm" style={{ minWidth: 44, minHeight: 44 }} title={t('common.close')} onClick={() => forget(one.id)}>✕</PixelButton>
        </div>
      ))}
      {dropped.map((one) => (
        <div key={one.id} data-approval-dropped role="status" style={{ ...BOX, flexDirection: 'row', alignItems: 'center' }}>
          <span style={{ flex: 1 }}>{t('phone.approval.card.dropped', { agent: nameOf(one.agent) })}</span>
          <PixelButton variant="ghost" size="sm" style={{ minWidth: 44, minHeight: 44 }} title={t('common.close')} onClick={() => void window.cth.approvalForget(one.id)}>✕</PixelButton>
        </div>
      ))}
    </div>
  );
}
