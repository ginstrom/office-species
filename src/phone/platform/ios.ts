/** The iPhone (and iPad): what differs from a plain browser. */
import { browser } from './browser';
import type { PhonePlatform } from './types';
import './ios.css';

/** Added to the Home Screen, not a Safari tab. The two don't share storage, so pairing depends on it. */
const onHomeScreen = (): boolean =>
  (navigator as { standalone?: boolean }).standalone === true || window.matchMedia('(display-mode: standalone)').matches;

/**
 * A page inside another app (a chat or social app's own browser) has no Add to
 * Home Screen. Safari, and Chrome, Firefox and Edge since iOS 16.4, have it, and
 * each names itself with `Safari/`, which a plain web view doesn't. The apps
 * listed are those that borrow that word too. The Home Screen app names no
 * browser either, so it's asked about first.
 */
const inAnotherApp = (): boolean => {
  const agent = navigator.userAgent ?? '';
  return !agent.includes('Safari/') || /Line\/|FBAN|FBAV|Instagram|MicroMessenger/.test(agent);
};

const install: PhonePlatform['install'] = () => (onHomeScreen()
  ? { state: 'ready', steps: [] }
  // The same steps for both: they start in Safari.
  : { state: inAnotherApp() ? 'unsupported' : 'needs-install', steps: ['ios.home', 'ios.open', 'ios.scan'] });

/**
 * A line that arrives or goes higher up on an approval's page must not move the
 * buttons under a finger. WebKit's own anchoring can't be relied on: before iOS
 * 27 it has none, and there it has sent the page to its end when a line above the
 * buttons went. So ios.css turns it off, and the buttons' place on the screen is
 * noted, and scrolled back to after the page changes.
 */
function keepButtonsStill(): () => void {
  if (typeof MutationObserver === 'undefined') return () => {};
  const row = (): Element | null => {
    const deny = document.querySelector('[data-deny]');
    return deny && (deny.closest('.actions') ?? deny);
  };
  /** Where the buttons were: down the document, and on the screen. */
  let was: { page: string; top: number; seen: number; height: number } | null = null;
  const note = (): void => {
    const box = row()?.getBoundingClientRect();
    was = box ? { page: location.hash, top: box.top + window.scrollY, seen: box.top, height: box.bottom - box.top } : null;
  };
  // Before it is painted. Not by how far they moved: a page that got shorter has had its scroll pulled back already.
  const keep = (): void => {
    const box = row()?.getBoundingClientRect();
    if (box && was && was.page === location.hash && was.seen < window.innerHeight && was.seen + was.height > 0) {
      const top = box.top + window.scrollY;
      if (top !== was.top) window.scrollTo(window.scrollX, top - was.seen);
    }
    note();
  };
  const changes = new MutationObserver(keep);
  changes.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(keep);
  sizes?.observe(document.body);
  window.addEventListener('scroll', note, { passive: true });
  note();
  return () => {
    changes.disconnect();
    sizes?.disconnect();
    window.removeEventListener('scroll', note);
  };
}

export const ios: PhonePlatform = {
  ...browser,
  kind: 'ios',
  install,
  // Called once, as the app starts, and only on an iPhone: where its own page behavior begins.
  onFront(cb) {
    const stopStill = keepButtonsStill();
    const stopFront = browser.onFront(cb);
    return () => { stopStill(); stopFront(); };
  },
  async askForAlerts(vapidKey) {
    const { state, steps } = install();
    if (state === 'needs-install' || state === 'unsupported') return { ok: false, why: state, steps };
    const answer = await browser.askForAlerts(vapidKey);
    return !answer.ok && answer.why === 'denied' ? { ...answer, steps: ['ios.alerts'] } : answer;
  }
};
