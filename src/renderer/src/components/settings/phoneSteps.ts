/** What Settings → スマホ decides by itself. No React, so a test can load it. */
import type { OwnCertificateChoice, PhoneError, PhoneState } from '@shared/phoneDesk';

export type Step = 'address' | 'trust' | 'pair' | 'confirm';
export const STEPS: Step[] = ['address', 'trust', 'pair', 'confirm'];

/** What the address step holds. `name` starts as the name of the certificate in use. */
export interface AddressForm { address: string | undefined; name: string; chainFile: string; keyFile: string; drop: boolean }

export interface AddressChoice {
  /** Not said keeps your certificate, null drops it. */
  own: OwnCertificateChoice | null | undefined;
  /** Some of a certificate was given, not all of it: it isn't used as it is. */
  half: boolean;
  /** Phones would reach the office by another name. */
  changes: boolean;
  /** And there are phones to remove, so ask first. */
  removes: boolean;
}

export function addressChoice(state: Pick<PhoneState, 'address' | 'own'> & { phones: readonly unknown[] }, form: AddressForm): AddressChoice {
  const name = form.name.trim();
  const given = !form.drop && (form.chainFile !== '' || form.keyFile !== '' || name !== (state.own?.name ?? ''));
  const whole = name !== '' && form.chainFile !== '' && form.keyFile !== '';
  const own = form.drop ? null : given && whole ? { name, chainFile: form.chainFile, keyFile: form.keyFile } : undefined;
  const before = state.own?.name ?? state.address;
  const after = (own === null ? undefined : own?.name ?? state.own?.name) ?? form.address;
  const changes = before !== undefined && before !== after;
  return { own, half: given && !whole, changes, removes: changes && state.phones.length > 0 };
}

/** A phone that has entered the code is what the person looks at next. */
export const shownStep = (step: Step | null, waiting: unknown): Step | null => (waiting ? 'confirm' : step);
/** A code lives only while the person can see it, or the phone that used it. */
export const showsCode = (step: Step | null): boolean => step === 'pair' || step === 'confirm';
/** After "they differ": where the new code is shown. */
export const STEP_AFTER_DECLINE: Step = 'pair';

export const problemOf = (answered: PhoneError | null, state: { error?: PhoneError }): PhoneError | null => answered ?? state.error ?? null;

/** An answered problem that the state also had, and no longer does, is over. */
export const staleProblem = (answered: PhoneError | null, had: PhoneError | undefined, has: PhoneError | undefined): PhoneError | null =>
  (answered !== null && answered === had && has !== answered ? null : answered);
