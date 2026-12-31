/**
 * Which screen of the phone setup comes next (docs/designs/phone-setup.md). No
 * React, so a test can load it. What is true always wins over what was saved.
 */
import type { GuideSignal, GuideStep, NetBird, PhoneGuide, PhoneState } from '@shared/phoneDesk';
import type { StepId } from '@shared/phone/trust';

export type Known = Pick<PhoneState, 'on' | 'address' | 'own' | 'vpn' | 'phones' | 'waiting' | 'signals'>;

const STEPS: GuideStep[] = ['phone', 'network', 'certificate', 'pair', 'permissions', 'alerts', 'limit', 'done'];
const AFTER_PAIRING: GuideStep[] = ['permissions', 'alerts', 'limit', 'done'];

/** From the settings file, which may hold anything. */
export function readGuide(saved: unknown): PhoneGuide | null {
  if (typeof saved !== 'object' || saved === null) return null;
  const { step, kind, phone } = saved as Record<string, unknown>;
  if (!STEPS.includes(step as GuideStep)) return null;
  return {
    step: step as GuideStep,
    ...(kind === 'ios' || kind === 'android' ? { kind } : {}),
    ...(typeof phone === 'string' ? { phone } : {})
  };
}

/** Does the office's address come from NetBird? Only then is there a rule to make there. */
export const onNetBird = (state: Pick<PhoneState, 'address'>, netbird: NetBird | null): boolean =>
  netbird?.state === 'connected' && netbird.address === state.address;

/** The screens this setup has, in order. */
export function stepsFor(state: Known, netbird: NetBird | null): GuideStep[] {
  return STEPS.filter((step) => {
    if (step === 'network') return !state.on;
    if (step === 'certificate') return !state.own;
    if (step === 'limit') return onNetBird(state, netbird);
    return true;
  });
}

/** "Step 3 of 8". The network counts though it's done, and NetBird's rule until it's known not to come, so that the numbers don't jump. */
export function progress(step: GuideStep, state: Known, netbird: NetBird | null): { step: number; count: number } {
  const counted = STEPS.filter((s) => (s === 'certificate' ? !state.own : s === 'limit' ? !state.on || onNetBird(state, netbird) : true));
  return { step: counted.indexOf(step) + 1, count: counted.length };
}

/** Where a saved setup can really go on. */
export function placeOf(guide: PhoneGuide | null, state: Known): PhoneGuide {
  if (!guide?.kind) return { step: 'phone' };
  const { kind } = guide;
  const at = (step: GuideStep): PhoneGuide => ({ step, kind });
  if (guide.step === 'phone') return at('phone');
  if (!state.on) return at('network');
  // Turned on meanwhile, from the settings: there is an address already.
  if (guide.step === 'network') return at(state.own ? 'pair' : 'certificate');
  if (AFTER_PAIRING.includes(guide.step)) {
    return state.phones.some((p) => p.id === guide.phone) ? guide : at(state.own ? 'pair' : 'certificate');
  }
  return at(guide.step === 'certificate' && state.own ? 'pair' : guide.step);
}

export function after(guide: PhoneGuide, state: Known, netbird: NetBird | null): GuideStep {
  const next = STEPS.slice(STEPS.indexOf(guide.step) + 1);
  const shown = stepsFor(state, netbird);
  return next.find((step) => shown.includes(step)) ?? 'done';
}

/** Null: there is no way back. A paired phone isn't paired again by going back. */
export function before(guide: PhoneGuide, state: Known, netbird: NetBird | null): GuideStep | null {
  const shown = stepsFor(state, netbird);
  const earlier = STEPS.slice(0, STEPS.indexOf(guide.step)).filter((step) => shown.includes(step));
  const to = earlier.at(-1) ?? null;
  return to && AFTER_PAIRING.includes(guide.step) && !AFTER_PAIRING.includes(to) ? null : to;
}

/** The parts of the certificate step, one at a time. */
export type Part = 'scan' | 'download' | 'file' | 'install' | 'trust' | 'check';
export function partsFor(kind: 'ios' | 'android', vpn: boolean): Part[] {
  return [...(vpn ? ['scan', 'download'] as const : ['file'] as const), 'install', ...(kind === 'ios' ? ['trust'] as const : []), 'check'];
}
export const stepOf = (kind: 'ios' | 'android', part: Part): StepId | null =>
  part === 'download' ? `${kind}.download` : part === 'install' ? `${kind}.install` : part === 'trust' ? 'ios.trust' : null;

/** The part to show, given the one the person is at: what the phone did can take it further, never back. */
export function shownPart(kind: 'ios' | 'android', vpn: boolean, at: Part, signals: readonly GuideSignal[]): Part {
  const parts = partsFor(kind, vpn);
  const reached: Part = signals.includes('file') ? 'install' : signals.includes('page') ? 'download' : parts[0];
  return parts[Math.max(parts.indexOf(at), parts.indexOf(reached))];
}

/** What the setup says when the phone is taking long. */
export type Trouble = 'not-opened' | 'not-trusted' | null;
export const OPEN_MS = 60_000;
export const TRUST_MS = 10_000;
/** `reachedFor`: how long ago the phone came to the office's page, if it did. `waited`: how long this part has shown. */
export function troubleAt(part: Part, signals: readonly GuideSignal[], waited: number, reachedFor: number | null): Trouble {
  if (part === 'scan' && !signals.includes('page') && waited >= OPEN_MS) return 'not-opened';
  if (part !== 'check' || signals.includes('trusted')) return null;
  if (reachedFor !== null) return reachedFor >= TRUST_MS ? 'not-trusted' : null;
  return waited >= OPEN_MS ? 'not-opened' : null;
}

/** The ports NetBird has to let through. */
export function portsOf(url: string | undefined, setupPort: number): string {
  let office = '';
  try { office = url ? new URL(url).port : ''; } catch { /* none */ }
  return [office, String(setupPort)].filter(Boolean).join(', ');
}
