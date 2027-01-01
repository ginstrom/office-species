/**
 * Which of our apps this is: the one whose identifier is installed. The configuration built into it must
 * agree. The identifier is fixed by prebuild, and the configuration is read again at every native build.
 */
import * as Application from 'expo-application';
import Constants from 'expo-constants';
import type { RelayTag } from '../../src/shared/phone/relayProtocol';
import variants from '../variants.json';

export interface Variant {
  /** The invitations this app takes: `p` production, `s` staging, `d` a stand-in relay on the computer that runs the simulator. */
  tag: RelayTag;
  relayOrigin: string;
}

/** Throws unless the installed app is one of ours, built with its own settings. */
export function appVariant(): Variant {
  const id = Application.applicationId;
  const own = Object.values(variants).find((v) => v.id === id);
  if (!own) throw new Error(`Office Species can't start: "${id}" isn't one of its app IDs. See variants.json`);
  const built = (Constants.expoConfig?.extra as { variant?: Partial<Variant> } | undefined)?.variant;
  if (built?.tag !== own.tag || built.relayOrigin !== own.relayOrigin) {
    throw new Error(`Office Species can't start: this is ${own.name} (${id}), built with another app's settings. Run prebuild and the build with the same APP_VARIANT`);
  }
  return { tag: own.tag as Variant['tag'], relayOrigin: own.relayOrigin };
}
