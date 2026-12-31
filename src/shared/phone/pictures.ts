/**
 * Small drawings of the phone's own screens, for the steps where people look for
 * the right row. The setup on the computer and the page on the phone draw the
 * same ones. Drawn, not photographed: the words come from the language files
 * (`native.phone.labels`), so each language has its own, and nothing of Apple's
 * or Google's is in them.
 */
import type { StepId } from './trust';

export type Label =
  | 'allow' | 'keep' | 'settings' | 'profile' | 'trustSettings' | 'addToHome' | 'caCertificate' | 'office';
/** `tap`: press it. `on`: a switch, turned on. `null`: something else is there. */
export type PictureRow = { label: Label; mark: 'tap' | 'on' } | null;
export interface PhonePicture { title?: Label; rows: PictureRow[] }

const tap = (label: Label): PictureRow => ({ label, mark: 'tap' });

export const PICTURES: Partial<Record<StepId, PhonePicture>> = {
  'ios.download': { rows: [null, tap('allow')] },
  'ios.install': { title: 'settings', rows: [null, tap('profile'), null, null] },
  'ios.trust': { title: 'trustSettings', rows: [null, null, { label: 'office', mark: 'on' }] },
  'ios.home': { rows: [null, null, tap('addToHome'), null] },
  'android.download': { rows: [null, tap('keep')] },
  'android.install': { title: 'settings', rows: [tap('caCertificate'), null, null] }
};
