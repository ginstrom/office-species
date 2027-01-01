/** A LiveOffice that only writes down what it is asked. */
import type { PhoneView } from '../../../src/shared/phoneClient/connection';
import type { Live } from '../../src/follow';
import { officeOf } from './source';

export interface FakeLive extends Live { calls: string[]; staged: unknown[]; change(more: Partial<PhoneView>): void }

export function liveOf(start: PhoneView): FakeLive {
  const { send: _, ...office } = officeOf(start);
  const calls: string[] = [];
  const staged: unknown[] = [];
  const noted = (name: string) => () => { calls.push(name); };
  return {
    ...office, calls, staged,
    stageInvitation: (i) => { calls.push('stage'); staged.push(i); },
    confirmConnect: noted('connect'), cancelPairing: noted('cancel'), offline: noted('offline'),
    front: (visible) => { calls.push(`front ${visible}`); },
    forget: async () => { calls.push('forget'); }
  };
}
