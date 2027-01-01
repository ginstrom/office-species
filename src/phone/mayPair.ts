import type { PhonePlatform } from './platform/types';

/** May a code be used here? Any supported phone browser (including iOS Safari before Add to Home Screen) can pair. */
export const mayPair = ({ state }: ReturnType<PhonePlatform['install']>): boolean => state !== 'unsupported';
