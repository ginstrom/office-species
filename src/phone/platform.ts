/** Which phone this is. The marker on `<html>` is what each track's stylesheet goes by. */
import { android } from './platform/android';
import { browser } from './platform/browser';
import { ios } from './platform/ios';
import type { PhonePlatform } from './platform/types';

function pick(): PhonePlatform {
  const agent = navigator.userAgent;
  // An iPad says it's a Mac, but a Mac has no touch.
  if (/iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1)) return ios;
  return /Android/.test(agent) ? android : browser;
}

export const platform = pick();
document.documentElement.dataset.platform = platform.kind;
