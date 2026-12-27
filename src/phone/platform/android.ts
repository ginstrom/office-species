/** Android: Chrome is the browser it's made for. A tab can pair and get alerts, so installing is optional. */
import type { StepId } from '../../shared/phone/trust';
import { browser } from './browser';
import type { PhonePlatform } from './types';
import './android.css';

/**
 * Not to be used at all: Firefox isn't supported, and a browser inside another
 * app (`wv`) has no alerts and keeps what it saves to that app.
 */
const UNUSABLE = /Firefox\/|; wv\)/;

/** Opened from the Home screen. A shortcut looks the same as an installed app, and serves as well. */
const asAnApp = (): boolean => typeof window !== 'undefined' && window.matchMedia('(display-mode: standalone)').matches;

/** Samsung Internet keeps "Add to Home screen" somewhere else, and has no "Install app" in that menu. */
const inTab = (agent: string): StepId[] =>
  (agent.includes('SamsungBrowser/') ? ['android.shortcut'] : ['android.app', 'android.shortcut']);

function install(): ReturnType<PhonePlatform['install']> {
  const agent = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  if (UNUSABLE.test(agent)) return { state: 'unsupported', steps: ['android.open'] };
  if (asAnApp()) return { state: 'ready', steps: [] };
  return { state: 'optional', steps: inTab(agent) };
}

export const android: PhonePlatform = {
  ...browser,
  kind: 'android',
  install,
  async askForAlerts(vapidKey) {
    const answer = await browser.askForAlerts(vapidKey);
    return !answer.ok && answer.why === 'denied' ? { ...answer, steps: ['android.alerts'] } : answer;
  }
};
