/**
 * Is somebody at this computer? Holding a permission request leaves a terminal
 * without a prompt, so only a clear "nobody" counts: a locked screen, or two
 * minutes without a touch. An error, or an answer that can't be right, means
 * somebody is there.
 */
import { PHONE_LIMITS } from '../shared/phone/limits';

/** What the system says. `read` throws when it can't. */
export interface DeskReading { locked: boolean; idleMs: number }

export interface Away {
  away(now: number): boolean;
  /** The screen was unlocked: somebody is back, whatever the idle time says. */
  unlocked(now: number): void;
  /** False when this computer has no way to know, as far as was seen. */
  tells(): boolean;
}

/** An idle time that stays 0 through this many looks, over this long, isn't one. A hand on the mouse rests sooner. */
const STUCK_LOOKS = 300;
const STUCK_MS = 10 * 60_000;

/**
 * Under Wayland Electron's idle time is always 0, or stands still while other
 * windows are used (docs/architecture/phone-spike-s3.md).
 */
export const isWayland = (platform: string, env: Record<string, string | undefined>): boolean =>
  platform === 'linux' && (env.XDG_SESSION_TYPE === 'wayland' || !!env.WAYLAND_DISPLAY);

export function createAway({ read, blind = false }: { read: () => DeskReading; blind?: boolean }): Away {
  let failing = false;
  let wasLocked = false;
  let backAt = -Infinity;
  let zero: { since: number; looks: number } | undefined;
  let stuck = false;

  function look(): DeskReading | undefined {
    try {
      const r = read();
      if (typeof r.locked === 'boolean' && Number.isFinite(r.idleMs) && r.idleMs >= 0) return r;
    } catch { /* below */ }
    return undefined;
  }

  return {
    away(now) {
      if (blind) return false;
      const seen = look();
      failing = !seen;
      if (!seen) return false;
      if (seen.locked) return (wasLocked = true);
      if (wasLocked) {
        wasLocked = false;
        backAt = now;
      }
      if (seen.idleMs > 0) {
        zero = undefined;
        stuck = false;
      } else {
        zero ??= { since: now, looks: 0 };
        if (++zero.looks >= STUCK_LOOKS && now - zero.since >= STUCK_MS) stuck = true;
      }
      return seen.idleMs >= PHONE_LIMITS.awayMs && now - backAt >= PHONE_LIMITS.awayMs;
    },
    unlocked(now) {
      wasLocked = false;
      backAt = now;
    },
    tells: () => !blind && !failing && !stuck
  };
}
