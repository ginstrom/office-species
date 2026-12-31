/**
 * Who may register and connect, and what a day's use allows. Pure, so the Worker and the local
 * stand-in (local/standin.mjs) decide the same way.
 */
export const ADMISSION = {
  registrationsPerHour: 5,
  registrationsPerAddressPerDay: 20,
  desktopHandshakesPerMinute: 20,
  phoneHandshakesPerMinute: 60,
  /** Per route, sockets still closing included: a desktop, a pairing and 5 phones, three times over. */
  routeSockets: 21,
  /** Defaults of the wrangler vars REGISTRATION_DAILY_LIMIT and DAILY_REQUEST_ALLOWANCE. */
  registrationsPerDay: 200,
  requestsPerDay: 100_000,
  warnAtPercent: [50, 75, 90],
  throttleAtPercent: 75,
  closeAtPercent: 90,
  /** One request in this many reports itself, and stands for all of them. */
  sampleEvery: 50,
  /** Cloudflare counts this many incoming WebSocket messages as one object request. */
  messagesPerRequest: 20
} as const;

const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export type RefusalError =
  | 'registration_rate_limited'
  | 'registration_daily_limit'
  | 'registration_budget'
  | 'registration_unavailable'
  | 'route_handshake_limit'
  | 'route_socket_limit'
  | 'pairing_disabled';

export interface Refusal {
  status: 429 | 503;
  error: RefusalError;
  retryAfterSec: number;
}

export interface AdmissionLimits {
  registrationsPerDay: number;
  requestsPerDay: number;
}

export interface Usage {
  worker: number;
  object: number;
}

export interface HandshakeWindow {
  startedAt: number;
  count: number;
}

export const UNAVAILABLE: Refusal = { status: 503, error: 'registration_unavailable', retryAfterSec: 60 };
export const PAIRING_DISABLED: Refusal = { status: 503, error: 'pairing_disabled', retryAfterSec: 3600 };

export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function secondsUntil(at: number, now: number): number {
  return Math.max(1, Math.ceil((at - now) / SECOND_MS));
}

function secondsToNextDay(now: number): number {
  return secondsUntil((Math.floor(now / DAY_MS) + 1) * DAY_MS, now);
}

function wholeNumber(raw: string | undefined, least: number, fallback: number): number {
  if (raw === undefined || !/^\d{1,12}$/.test(raw.trim())) return fallback;
  const value = Number(raw);
  return value >= least ? value : fallback;
}

/** Reads the wrangler vars. One that isn't a whole number counts as absent. */
export function readLimits(vars: {
  REGISTRATION_DAILY_LIMIT?: string;
  DAILY_REQUEST_ALLOWANCE?: string;
}): AdmissionLimits {
  return {
    registrationsPerDay: wholeNumber(vars.REGISTRATION_DAILY_LIMIT, 0, ADMISSION.registrationsPerDay),
    requestsPerDay: wholeNumber(vars.DAILY_REQUEST_ALLOWANCE, 1, ADMISSION.requestsPerDay)
  };
}

/** Worker and object requests have an allowance each: the one nearer its end counts. */
export function usedPercent(usage: Usage, limits: AdmissionLimits): number {
  return (Math.max(usage.worker, usage.object) / limits.requestsPerDay) * 100;
}

/** The thresholds reached and not yet warned of today. `warned` is the highest one that was. */
export function warningsDue(percent: number, warned: number): number[] {
  return ADMISSION.warnAtPercent.filter((at) => percent >= at && at > warned);
}

export function decideRegistration(input: {
  now: number;
  /** When this address registered today (UTC), in any order. */
  fromAddress: readonly number[];
  registrationsToday: number;
  usage: Usage;
  limits: AdmissionLimits;
}): Refusal | null {
  const { now, fromAddress, registrationsToday, limits } = input;
  const nextDay = secondsToNextDay(now);

  if (fromAddress.length >= ADMISSION.registrationsPerAddressPerDay) {
    return { status: 429, error: 'registration_rate_limited', retryAfterSec: nextDay };
  }
  const lastHour = fromAddress.filter((at) => at > now - HOUR_MS).sort((a, b) => b - a);
  if (lastHour.length >= ADMISSION.registrationsPerHour) {
    const freesAt = lastHour[ADMISSION.registrationsPerHour - 1] + HOUR_MS;
    return { status: 429, error: 'registration_rate_limited', retryAfterSec: secondsUntil(freesAt, now) };
  }

  if (registrationsToday >= limits.registrationsPerDay) {
    return { status: 503, error: 'registration_daily_limit', retryAfterSec: nextDay };
  }
  const percent = usedPercent(input.usage, limits);
  const overBudget =
    percent >= ADMISSION.closeAtPercent ||
    (percent >= ADMISSION.throttleAtPercent && registrationsToday >= Math.floor(limits.registrationsPerDay / 4));
  return overBudget ? { status: 503, error: 'registration_budget', retryAfterSec: nextDay } : null;
}

/** Counts a handshake into its minute, or refuses it and leaves the count alone. */
export function takeHandshake(
  current: HandshakeWindow | null,
  role: 'desktop' | 'pair' | 'phone',
  now: number
): { ok: true; window: HandshakeWindow } | { ok: false; refusal: Refusal } {
  const limit = role === 'desktop' ? ADMISSION.desktopHandshakesPerMinute : ADMISSION.phoneHandshakesPerMinute;
  if (!current || now >= current.startedAt + MINUTE_MS || now < current.startedAt) {
    return { ok: true, window: { startedAt: now, count: 1 } };
  }
  if (current.count >= limit) {
    const retryAfterSec = secondsUntil(current.startedAt + MINUTE_MS, now);
    return { ok: false, refusal: { status: 429, error: 'route_handshake_limit', retryAfterSec } };
  }
  return { ok: true, window: { startedAt: current.startedAt, count: current.count + 1 } };
}

export function socketRefusal(openOrClosing: number): Refusal | null {
  if (openOrClosing < ADMISSION.routeSockets) return null;
  return { status: 429, error: 'route_socket_limit', retryAfterSec: 10 };
}

/**
 * What an address counts as: an IPv4 address by itself, an IPv6 one by its /64, which is what one
 * customer gets. Anything else shares a bucket.
 */
export function addressBucket(address: string | null | undefined): string {
  const text = (address ?? '').trim().toLowerCase().replace(/%.*$/, '');
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (v4) return v4[1];
  if (!/^[0-9a-f:.]+$/.test(text) || !text.includes(':')) return 'unknown';
  const [head, tail] = text.split('::');
  const groups = head ? head.split(':') : [];
  if (tail !== undefined) {
    const after = tail ? tail.split(':') : [];
    // A dotted IPv4 tail takes the room of two groups.
    const width = after.length + (tail.includes('.') ? 1 : 0);
    while (groups.length + width < 8) groups.push('0');
    groups.push(...after);
  }
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/** The text whose HMAC stands for an address. The day is in it, so the same address can't be followed from one to the next. */
export function addressMessage(address: string | null | undefined, now: number): string {
  return `registration-address:${utcDay(now)}:${addressBucket(address)}`;
}
