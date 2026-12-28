import { nativeText } from '../../shared/language';

/** The words the phone parts show, in the office's language: `native.phone.<key>`. */
export const phoneText = (key: string): string => nativeText(`native.phone.${key}`);
