/** Which of the two apps this is, as app.config.ts built it. */
import Constants from 'expo-constants';

export interface Variant {
  /** The invitations this app takes: `p` production, `s` staging. */
  tag: 'p' | 's';
  relayOrigin: string;
}

export function appVariant(): Variant {
  const v = (Constants.expoConfig?.extra as { variant?: Partial<Variant> } | undefined)?.variant;
  if ((v?.tag !== 'p' && v?.tag !== 's') || !v.relayOrigin) throw new Error('This build has no variant. See app.config.ts');
  return { tag: v.tag, relayOrigin: v.relayOrigin };
}
