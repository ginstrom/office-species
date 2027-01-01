/** What Settings → スマホ decides by itself. No React, so a test can load it. */
import type { PhoneError, PhoneGlance, PhoneRow, PhoneState } from '@shared/phoneDesk';
import { hasProblem } from '@shared/phoneDesk';
import type { Permission } from '@shared/phone/protocol';
import { PHONE_LIMITS } from '@shared/phone/limits';

/** Whether the 2-minute pairing QR area can be shown. */
export const canShowPairQr = (state: Pick<PhoneState, 'floor' | 'sealing' | 'on' | 'waiting'>): boolean =>
  !state.floor && state.sealing === 'ready' && state.on && !state.waiting;

/** Default `replaceId` for the confirmation selector: required at the phone limit, optional below it. */
export const defaultReplaceId = (
  phones: readonly Pick<PhoneRow, 'id'>[],
  maxPhones: number = PHONE_LIMITS.phones
): string => (phones.length >= maxPhones && phones[0] ? phones[0].id : '');

export interface ReplaceOptions {
  mustReplace: boolean;
  choices: readonly Pick<PhoneRow, 'id' | 'name'>[];
}

export const replaceOptions = (
  phones: readonly Pick<PhoneRow, 'id' | 'name'>[],
  maxPhones: number = PHONE_LIMITS.phones
): ReplaceOptions => ({
  mustReplace: phones.length >= maxPhones,
  choices: phones
});

export const isPairingExpired = (pairing: PhoneState['pairing'], nowMs: number): boolean =>
  pairing !== null && nowMs >= pairing.until;

export const formatVerificationCode = (check: string): string =>
  (check.length === 6 ? `${check.slice(0, 3)} ${check.slice(3)}` : check);

export const problemOf = (answered: PhoneError | null, state: { error?: PhoneError }): PhoneError | null =>
  answered ?? state.error ?? null;

/** An answered problem that the state also had, and no longer does, is over. */
export const staleProblem = (
  answered: PhoneError | null,
  had: PhoneError | undefined,
  has: PhoneError | undefined
): PhoneError | null => (answered !== null && answered === had && has !== answered ? null : answered);

export const canGiveInstructions = (phone: Pick<PhoneRow, 'can'>): boolean =>
  phone.can.includes('command');

export const canAnswerApprovals = (phone: Pick<PhoneRow, 'can'>): boolean =>
  phone.can.includes('command') && phone.can.includes('approve');

export const nextCommandGrant = (enable: boolean): Permission[] =>
  (enable ? ['command'] : []);

export const nextApprovalGrant = (enable: boolean, current: readonly Permission[]): Permission[] => {
  if (!current.includes('command')) return [];
  return enable ? ['command', 'approve'] : ['command'];
};

export const permissionSummaryKey = (
  phone: Pick<PhoneRow, 'can'>
): 'settings.phone.permission.approve' | 'settings.phone.permission.command' | 'settings.phone.row.viewOnly' =>
  (canAnswerApprovals(phone)
    ? 'settings.phone.permission.approve'
    : canGiveInstructions(phone)
      ? 'settings.phone.permission.command'
      : 'settings.phone.row.viewOnly');

/** What a phone's keys let it do, in words. An iPhone can't prove what it says of them. */
export const modeWords = (phone: Pick<PhoneRow, 'kind' | 'mode'>): string[] => [
  `settings.phone.mode.${phone.mode === 'view-only' ? 'viewOnly' : phone.mode}`,
  ...(phone.kind === 'ios' ? ['settings.phone.mode.reported'] : [])
];

/** Why a pairing failed, and what it took with it. `{{names}}` are the phones that were removed to make way. */
export const pairingFailedWords = ({ replaced, codeUsed }: NonNullable<PhoneState['pairingFailed']>): string[] => {
  if (!codeUsed) return [`settings.phone.pairingFailed.${replaced.length > 0 ? 'replaced' : 'alone'}`];
  return ['settings.phone.pairingFailed.codeUsed', ...(replaced.length > 0 ? ['settings.phone.pairingFailed.replacedToo'] : [])];
};

/** How things are, as the title bar's button is told them. */
export const glanceOf = (s: PhoneState): PhoneGlance => ({
  floor: s.floor, on: s.on, problem: hasProblem(s), phones: s.phones.length, connected: s.phones.filter((p) => p.connected).length
});

/** How the button is drawn and what it is called (a key of the language files). */
export function buttonOf({ problem, phones, connected }: PhoneGlance): { mark: 'problem' | 'connected' | 'paired' | 'none'; label: string; count?: number } {
  if (problem) return { mark: 'problem', label: 'phoneButton.problem' };
  if (connected > 0) return { mark: 'connected', label: 'phoneButton.connected', count: connected };
  return phones > 0 ? { mark: 'paired', label: 'phoneButton.phones' } : { mark: 'none', label: 'phoneButton.connect' };
}

/** Is there something to list? With nothing, the button goes to the settings. */
export const opensList = (s: PhoneState): boolean => s.phones.length > 0 || hasProblem(s);

export const canTest = (phone: Pick<PhoneRow, 'alerts'>, on: boolean): boolean => on && !phone.alerts.stopped && phone.alerts.kinds.length > 0;
