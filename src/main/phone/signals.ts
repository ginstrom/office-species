/**
 * How far a phone has got with the setup, from what it asked this computer for
 * (docs/designs/phone-setup.md, 5.2). It moves the setup's screens and nothing
 * else: no phone is let in and nothing is permitted because of a signal.
 */
import type { GuideSignal } from '../../shared/phoneDesk';

export interface Signals {
  /** The setup has been opened. What was seen before doesn't count. */
  open(): void;
  close(): void;
  note(signal: GuideSignal, address: string): void;
  seen(): GuideSignal[];
}

/** An IPv4 address the way Node gives it on a socket that takes both. */
const plain = (address: string): string => address.replace(/^::ffff:/, '');

/** `paired`: a phone that is let in is connected from this address, so it isn't the new one. */
export function createSignals({ paired, changed }: { paired: (address: string) => boolean; changed: () => void }): Signals {
  let opened = false;
  /** The phone that opened the setup page. */
  let from: string | null = null;
  let seen: GuideSignal[] = [];
  return {
    open() {
      opened = true;
      from = null;
      seen = [];
    },
    close() {
      opened = false;
      from = null;
      seen = [];
    },
    note(signal, socket) {
      const address = plain(socket);
      if (!opened || paired(address)) return;
      if (signal === 'page' && from !== address) {
        // Another phone, or the first: it starts from here.
        from = address;
        seen = [];
      } else if (from !== null && from !== address) return;
      if (seen.includes(signal)) return;
      seen = [...seen, signal];
      changed();
    },
    seen: () => seen
  };
}
export { plain as plainAddress };
