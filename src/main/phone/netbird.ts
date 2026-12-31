/**
 * Is NetBird on this computer, and which address did it give it? The phone setup
 * uses that address without asking (docs/designs/phone-setup.md, 5.1).
 *
 * Only `netbird status --json` is run, from a fixed path and never through a
 * shell or the person's PATH. Its answer names the person's other devices too:
 * two fields are read, and the rest is dropped here. Electron free.
 */
import type { NetBird } from '../../shared/phoneDesk';

/** Runs a program and gives what it printed. A throw: it failed, took too long or said too much. */
export type RunFile = (file: string, args: string[]) => Promise<string>;

const PLACES: Partial<Record<string, string[]>> = {
  darwin: ['/usr/local/bin/netbird', '/opt/homebrew/bin/netbird', '/Applications/NetBird.app/Contents/MacOS/netbird'],
  linux: ['/usr/bin/netbird', '/usr/local/bin/netbird', '/home/linuxbrew/.linuxbrew/bin/netbird']
};

export async function lookForNetBird(o: { platform: string; exists: (file: string) => boolean; run: RunFile }): Promise<NetBird> {
  const file = PLACES[o.platform]?.find((place) => o.exists(place));
  if (!file) return { state: 'missing' };
  try {
    const { daemonStatus, netbirdIp } = JSON.parse(await o.run(file, ['status', '--json'])) as Record<string, unknown>;
    // NetBird gives it with its mask: 100.x.y.z/16.
    const address = typeof netbirdIp === 'string' ? netbirdIp.split('/')[0] : '';
    if (daemonStatus === 'Connected' && address) return { state: 'connected', address };
  } catch { /* it isn't running, or says something else */ }
  return { state: 'installed' };
}
