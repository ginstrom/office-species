/**
 * Who may register and connect, and what a day's use allows. Pure, so the Worker and the local
 * stand-in (local/standin.mjs) decide the same way.
 */
export const ADMISSION = {
  /** Per route for the desktop and for pairing, per channel for a phone. Each accepted one writes a row. */
  handshakes: {
    desktop: { perMinute: 20, perDay: 1440 },
    pair: { perMinute: 20, perDay: 200 },
    phone: { perMinute: 20, perDay: 500 }
  },
  /** All phone channels of a route together: 5 phones' worth, however often channels are made anew. */
  phoneHandshakesPerDay: 2500,
  /**
   * Sockets of the pair slot or of one phone that the relay has not closed. A new one replaces the last, so this
   * is a backstop. A client that never closes back keeps its closed ones: counting those would let it keep others
   * out, so only the handshakes above bound them. The desktop has no such cap, so it can always replace its own.
   */
  channelSockets: 6,
  /** Per route: new phone channels and new renewal hashes together. A revoke is never refused. */
  routeChangesPerDay: 50,
  revokedChannelsKept: 20,
  /** Defaults of the wrangler vars, see readLimits. */
  registrationsPerDay: 200,
  registrationsPerHour: 5,
  registrationsPerAddressPerDay: 20,
  registrationsPerNetworkPerDay: 40,
  framesPerRoutePerDay: 20_000,
  /** Frames both ways. Five phones and pairing together stay under the route's, so none locks out the others. */
  framesPerPhonePerDay: 3_500,
  framesPerPairingPerDay: 500,
  /** Per route, apart from its changes: using those up must not keep anyone from a reset. */
  resetsPerRoutePerDay: 50,
  requestsPerDay: 100_000,
  rowsPerDay: 100_000,
  warnAtPercent: [50, 75, 90],
  throttleAtPercent: 75,
  closeAtPercent: 90,
  /** One request, or row written, in this many reports itself, and stands for all of them. */
  sampleEvery: 50,
  /** Cloudflare counts this many incoming WebSocket messages as one object request. */
  messagesPerRequest: 20,
  /** A route writes down its frames in steps of so many, one row each. */
  framesPerCount: 500,
  /** The same for the frames of one channel. */
  channelFramesPerCount: 100
} as const;

const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** How long a desktop's registration lasts after it last asked for a ticket, to within a day. */
export const DESKTOP_TOKEN_TTL_MS = 180 * DAY_MS;

export type RefusalError =
  | 'registration_rate_limited'
  | 'registration_daily_limit'
  | 'registration_budget'
  | 'registration_unavailable'
  | 'route_handshake_limit'
  | 'route_socket_limit'
  | 'route_change_limit'
  | 'route_reset_limit'
  | 'route_frame_limit'
  | 'pairing_disabled';

export interface Refusal {
  status: 429 | 503;
  error: RefusalError;
  retryAfterSec: number;
}

export interface AdmissionLimits {
  registrationsPerDay: number;
  /** Per address. */
  registrationsPerHour: number;
  registrationsPerAddressPerDay: number;
  /** Per IPv6 /48. */
  registrationsPerNetworkPerDay: number;
  framesPerRoutePerDay: number;
  framesPerPhonePerDay: number;
  framesPerPairingPerDay: number;
  resetsPerRoutePerDay: number;
  requestsPerDay: number;
  rowsPerDay: number;
}

export interface Usage {
  /** Worker requests, object requests and object rows written. */
  worker: number;
  object: number;
  rows: number;
}

interface ChannelCounts {
  role: 'desktop' | 'pair' | 'phone';
  channelId: string;
  /** When its minute began, and the handshakes in it. */
  startedAt: number;
  minute: number;
  today: number;
  /** Frames today, both ways. Absent in counts stored before there was a cap. */
  frames?: number;
}

/** What one route has used. Kept as a single row, so that counting a handshake writes one. */
export interface RouteCounts {
  day: string;
  changes: number;
  resets: number;
  frames: number;
  channels: readonly ChannelCounts[];
}

export const NO_COUNTS: RouteCounts = { day: '', changes: 0, resets: 0, frames: 0, channels: [] };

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
  REGISTRATION_HOURLY_LIMIT_PER_ADDRESS?: string;
  REGISTRATION_DAILY_LIMIT_PER_ADDRESS?: string;
  REGISTRATION_DAILY_LIMIT_PER_IPV6_48?: string;
  ROUTE_DAILY_FRAME_LIMIT?: string;
  PHONE_DAILY_FRAME_LIMIT?: string;
  PAIRING_DAILY_FRAME_LIMIT?: string;
  ROUTE_DAILY_RESET_LIMIT?: string;
  DAILY_REQUEST_ALLOWANCE?: string;
  DAILY_ROWS_WRITTEN_ALLOWANCE?: string;
}): AdmissionLimits {
  return {
    registrationsPerDay: wholeNumber(vars.REGISTRATION_DAILY_LIMIT, 0, ADMISSION.registrationsPerDay),
    registrationsPerHour: wholeNumber(vars.REGISTRATION_HOURLY_LIMIT_PER_ADDRESS, 1, ADMISSION.registrationsPerHour),
    registrationsPerAddressPerDay: wholeNumber(
      vars.REGISTRATION_DAILY_LIMIT_PER_ADDRESS, 1, ADMISSION.registrationsPerAddressPerDay
    ),
    registrationsPerNetworkPerDay: wholeNumber(
      vars.REGISTRATION_DAILY_LIMIT_PER_IPV6_48, 1, ADMISSION.registrationsPerNetworkPerDay
    ),
    framesPerRoutePerDay: wholeNumber(vars.ROUTE_DAILY_FRAME_LIMIT, 1, ADMISSION.framesPerRoutePerDay),
    framesPerPhonePerDay: wholeNumber(vars.PHONE_DAILY_FRAME_LIMIT, 1, ADMISSION.framesPerPhonePerDay),
    framesPerPairingPerDay: wholeNumber(vars.PAIRING_DAILY_FRAME_LIMIT, 1, ADMISSION.framesPerPairingPerDay),
    resetsPerRoutePerDay: wholeNumber(vars.ROUTE_DAILY_RESET_LIMIT, 1, ADMISSION.resetsPerRoutePerDay),
    requestsPerDay: wholeNumber(vars.DAILY_REQUEST_ALLOWANCE, 1, ADMISSION.requestsPerDay),
    rowsPerDay: wholeNumber(vars.DAILY_ROWS_WRITTEN_ALLOWANCE, 1, ADMISSION.rowsPerDay)
  };
}

/** Worker requests, object requests and rows written have an allowance each: the one nearest its end counts. */
export function usedPercent(usage: Usage, limits: AdmissionLimits): number {
  return Math.max(
    (usage.worker / limits.requestsPerDay) * 100,
    (usage.object / limits.requestsPerDay) * 100,
    (usage.rows / limits.rowsPerDay) * 100
  );
}

/** The thresholds reached and not yet warned of today. `warned` is the highest one that was. */
export function warningsDue(percent: number, warned: number): number[] {
  return ADMISSION.warnAtPercent.filter((at) => percent >= at && at > warned);
}

export function decideRegistration(input: {
  now: number;
  /** When this address registered today (UTC), in any order. */
  fromAddress: readonly number[];
  /** How many its IPv6 /48 registered today; 0 for an IPv4 address. */
  fromNetwork: number;
  registrationsToday: number;
  usage: Usage;
  limits: AdmissionLimits;
}): Refusal | null {
  const { now, fromAddress, fromNetwork, registrationsToday, limits } = input;
  const nextDay = secondsToNextDay(now);

  if (
    fromAddress.length >= limits.registrationsPerAddressPerDay ||
    fromNetwork >= limits.registrationsPerNetworkPerDay
  ) {
    return { status: 429, error: 'registration_rate_limited', retryAfterSec: nextDay };
  }
  const lastHour = fromAddress.filter((at) => at > now - HOUR_MS).sort((a, b) => b - a);
  if (lastHour.length >= limits.registrationsPerHour) {
    const freesAt = lastHour[limits.registrationsPerHour - 1] + HOUR_MS;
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

type Counted = { ok: true; counts: RouteCounts } | { ok: false; refusal: Refusal };

/** The counts as they stand at `now`. A new day keeps only the minutes still running. */
function countsAt(counts: RouteCounts, now: number): RouteCounts {
  const day = utcDay(now);
  if (counts.day === day) return counts;
  const running = counts.channels.filter((c) => now >= c.startedAt && now < c.startedAt + MINUTE_MS);
  return { day, changes: 0, resets: 0, frames: 0, channels: running.map((c) => ({ ...c, today: 0, frames: 0 })) };
}

/** Counts a handshake of a channel, or refuses it and counts nothing. */
export function takeHandshake(
  before: RouteCounts,
  role: 'desktop' | 'pair' | 'phone',
  channelId: string,
  now: number
): Counted {
  const refuse = (retryAfterSec: number): Counted => ({
    ok: false,
    refusal: { status: 429, error: 'route_handshake_limit', retryAfterSec }
  });
  const limit = ADMISSION.handshakes[role];
  const counts = countsAt(before, now);
  const own = counts.channels.find((c) => c.channelId === channelId) ?? { role, channelId, startedAt: now, minute: 0, today: 0 };
  const phonesToday = counts.channels.reduce((sum, c) => sum + (c.role === 'phone' ? c.today : 0), 0);
  if (own.today >= limit.perDay || (role === 'phone' && phonesToday >= ADMISSION.phoneHandshakesPerDay)) {
    return refuse(secondsToNextDay(now));
  }
  const running = now >= own.startedAt && now < own.startedAt + MINUTE_MS;
  if (running && own.minute >= limit.perMinute) return refuse(secondsUntil(own.startedAt + MINUTE_MS, now));
  const taken: ChannelCounts = {
    ...own,
    startedAt: running ? own.startedAt : now,
    minute: running ? own.minute + 1 : 1,
    today: own.today + 1
  };
  return { ok: true, counts: { ...counts, channels: [...counts.channels.filter((c) => c !== own), taken] } };
}

/** Counts a change to what the route stores, or refuses it and counts nothing. */
export function takeChange(before: RouteCounts, now: number): Counted {
  const counts = countsAt(before, now);
  if (counts.changes >= ADMISSION.routeChangesPerDay) {
    return { ok: false, refusal: { status: 429, error: 'route_change_limit', retryAfterSec: secondsToNextDay(now) } };
  }
  return { ok: true, counts: { ...counts, changes: counts.changes + 1 } };
}

/** Counts a reset, or refuses it and counts nothing. */
export function takeReset(before: RouteCounts, limits: AdmissionLimits, now: number): Counted {
  const counts = countsAt(before, now);
  if (counts.resets >= limits.resetsPerRoutePerDay) {
    return { ok: false, refusal: { status: 429, error: 'route_reset_limit', retryAfterSec: secondsToNextDay(now) } };
  }
  return { ok: true, counts: { ...counts, resets: counts.resets + 1 } };
}

export function takeFrames(before: RouteCounts, frames: number, now: number): RouteCounts {
  const counts = countsAt(before, now);
  return { ...counts, frames: counts.frames + frames };
}

/** Once a route has used its frames, nothing of it may connect until the next UTC day. */
export function frameRefusal(counts: RouteCounts, limits: AdmissionLimits, now: number): Refusal | null {
  if (countsAt(counts, now).frames < limits.framesPerRoutePerDay) return null;
  return { status: 429, error: 'route_frame_limit', retryAfterSec: secondsToNextDay(now) };
}

/** Counts frames of one phone or of pairing, whichever end sent them. */
export function takeChannelFrames(
  before: RouteCounts,
  role: 'pair' | 'phone',
  channelId: string,
  frames: number,
  now: number
): RouteCounts {
  const counts = countsAt(before, now);
  const own = counts.channels.find((c) => c.channelId === channelId) ?? { role, channelId, startedAt: now, minute: 0, today: 0 };
  const taken: ChannelCounts = { ...own, frames: (own.frames ?? 0) + frames };
  return { ...counts, channels: [...counts.channels.filter((c) => c !== own), taken] };
}

/** Once a phone, or pairing, has used its frames, it alone gets no ticket or connection until the next UTC day. */
export function channelFrameRefusal(
  counts: RouteCounts,
  limits: AdmissionLimits,
  role: 'desktop' | 'pair' | 'phone',
  channelId: string,
  now: number
): Refusal | null {
  if (role === 'desktop') return null;
  const used = countsAt(counts, now).channels.find((c) => c.channelId === channelId)?.frames ?? 0;
  if (used < (role === 'pair' ? limits.framesPerPairingPerDay : limits.framesPerPhonePerDay)) return null;
  return { status: 429, error: 'route_frame_limit', retryAfterSec: secondsToNextDay(now) };
}

/** `open` counts the sockets of the one channel, without those the relay has closed. */
export function socketRefusal(role: 'desktop' | 'pair' | 'phone', open: number): Refusal | null {
  if (role === 'desktop' || open < ADMISSION.channelSockets) return null;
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

/** The /48 of an IPv6 address, which is what a site or a tunnel broker's customer can get; null for any other address. */
export function networkBucket(address: string | null | undefined): string | null {
  const bucket = addressBucket(address);
  return bucket.endsWith('::/64') ? `${bucket.split(':').slice(0, 3).join(':')}::/48` : null;
}

/** The new expiry for a desktop token in use, or null when the last one is less than a day old: each is a row written. */
export function extendedExpiry(expiresAt: number, now: number): number | null {
  const next = now + DESKTOP_TOKEN_TTL_MS;
  return next - expiresAt >= DAY_MS ? next : null;
}

/** When to look at a registration again, or null when it can be deleted: a day past its expiry, with no socket open. */
export function nextExpiryCheck(expiresAt: number, now: number, socketOpen: boolean): number | null {
  const due = expiresAt + DAY_MS;
  if (now < due) return due;
  return socketOpen ? now + 7 * DAY_MS : null;
}

/** The text whose HMAC stands for an address or a network. The day is in it, so the same address can't be followed from one to the next. */
export function bucketMessage(bucket: string, now: number): string {
  return `registration-address:${utcDay(now)}:${bucket}`;
}
