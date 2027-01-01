/**
 * THE ALERT OUTBOX (contract P11, design 4.7 and 5.8): one alert for each thing
 * that needs you or ended, for each phone that asked for that kind.
 *
 * An alert is written to `<userData>/phone/alerts.json` before it is sent, so
 * that a restart can't send another. Before each try it is checked again: still
 * needed, the phone still paired and wanting it, its app not in front, and you
 * away from the computer. A decision waits out the app being in front; a
 * finished job's alert is dropped then. Nothing in the file or the message is anybody's words:
 * the text is one fixed sentence for each kind.
 *
 * The file isn't sealed. Nothing in it grants anything.
 *
 * Electron free: the office, the clock and the sender are handed in.
 */
import { createECDH, createHash, randomBytes } from 'node:crypto';
import * as dns from 'node:dns';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { Agent as HttpsAgent } from 'node:https';
import { isIP } from 'node:net';
import { join } from 'node:path';
import type { Need } from '../../shared/attention';
import type { Job } from '../../shared/jobs';
import { PHONE_LIMITS } from '../../shared/phone/limits';
import type { AlertKind, FromOffice, FromPhone } from '../../shared/phone/protocol';
import type { DeviceStore, PhoneDevice } from './devices';

export interface AlertOutbox {
  /** Note what is new. Cheap, and writes only when something changed. */
  check(): void;
  /** Send what is due. */
  tick(now: number): Promise<void>;
  /** What a tapped alert was about, to the phone it went to. Empty: it was about several things. */
  opened(device: string, alertId: string): { need?: string; job?: string } | null;
  dropDevice(id: string): void;
  /** One alert because the person asked for it: now, whoever is where, once. Its ID is the caller's, so that a tap
   *  is known even before the send has answered. False: the send didn't succeed. */
  test(device: string, alertId: string): Promise<boolean>;
  /** Are decision alerts on and working? */
  canReach(device: string): boolean;
  /** The folder is about to go: drops what is in memory, and never writes again, whatever a send still answers. */
  close(): void;
}

/** web-push's `sendNotification`, as far as it is used. */
export type SendPush = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  options: {
    vapidDetails: { subject: string; publicKey: string; privateKey: string };
    TTL: number; urgency: 'normal' | 'high'; topic: string; timeout: number;
    agent?: HttpsAgent;
  }
) => Promise<unknown>;

export interface AlertsDeps {
  /** `<userData>/phone`. */
  dir: string;
  store: Pick<DeviceStore, 'list' | 'get' | 'keys' | 'setAlerts'>;
  needs: () => readonly Need[];
  jobs: () => readonly Job[];
  /** phone-13: how long each held request has. */
  approvals?: () => readonly { id: string; until: number }[];
  /** How many need you, for the badge. */
  people: () => number;
  /** The phone says its app is in front. */
  front: (device: string) => boolean;
  /** The computer's lock and how long nobody has touched it. Not given: nobody is there. A throw: somebody is. */
  desk?: () => { locked: boolean; idleMs: number };
  /** Where phones reach the office. */
  origin: () => string | undefined;
  lang: () => string;
  /** `native.phone.<key>`. */
  text: (key: string) => string;
  send: SendPush;
  now?: () => number;
  log?: (line: string) => void;
}

/** Who the push service may write to about these messages. */
const SUBJECT = 'https://github.com/ginstrom/office-species';
const TITLE = 'Office Species';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** When the second and third tries are, counted from the first. */
const TRIES_AT = [0, 30_000, 300_000];
const SEND_TIMEOUT_MS = 10_000;
/** A connection drops and is back within seconds, so an app just seen in front still counts for this long. */
const FRONT_GRACE_MS = 10_000;

/**
 * Apple's or Google's push service, over HTTPS. A phone names the address, so
 * anything else could make this computer send requests elsewhere. Whole host
 * names are compared.
 */
export function pushEndpointAllowed(endpoint: string): boolean {
  let url: URL;
  try { url = new URL(endpoint); } catch { return false; }
  const host = url.hostname;
  return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
    (host === 'fcm.googleapis.com' || host === 'web.push.apple.com' || host.endsWith('.web.push.apple.com'));
}

function isDisallowedIPv4(octets: readonly number[]): boolean {
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function expandIPv6Words(raw: string): number[] | null {
  const zone = raw.indexOf('%');
  const clean = zone >= 0 ? raw.slice(0, zone) : raw;
  const halves = clean.split('::');
  if (halves.length > 2) return null;
  const parseSide = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(':');
    const words: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const octets = tok.split('.').map(Number);
        if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
        words.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(tok)) return null;
        words.push(parseInt(tok, 16));
      }
    }
    return words;
  };
  const left = parseSide(halves[0]);
  const right = halves.length === 2 ? parseSide(halves[1]) : [];
  if (!left || !right) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/** True for loopback, private, link-local, CGNAT, ULA, multicast, or unspecified IPs. */
export function isPrivateOrLocalIp(ip: string): boolean {
  const bare = ip.startsWith('[') && ip.endsWith(']') ? ip.slice(1, -1) : ip;
  const kind = isIP(bare);
  if (kind === 4) {
    return isDisallowedIPv4(bare.split('.').map(Number));
  }
  if (kind === 6) {
    const words = expandIPv6Words(bare);
    if (!words) return true;
    const allZero = words.every((w) => w === 0);
    if (allZero) return true; // ::
    if (words.slice(0, 7).every((w) => w === 0) && words[7] === 1) return true; // ::1
    // IPv4-mapped ::ffff:0:0/96 or IPv4-compatible ::0:0/96
    if (words.slice(0, 5).every((w) => w === 0) && (words[5] === 0xffff || words[5] === 0)) {
      return isDisallowedIPv4([words[6] >> 8, words[6] & 0xff, words[7] >> 8, words[7] & 0xff]);
    }
    if ((words[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((words[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((words[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (words[0] === 0x0100 && words[1] === 0 && words[2] === 0 && words[3] === 0) return true; // 100::/64 discard
    if (words[0] === 0x2001 && words[1] === 0x0db8) return true; // 2001:db8::/32 docs
    return false;
  }
  return true;
}

type LookupFn = (
  hostname: string,
  options: dns.LookupAllOptions | dns.LookupOptions,
  callback: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void
) => void;

/**
 * Wraps `web-push.sendNotification` so every send validates the endpoint allowlist
 * and rejects any DNS resolution to private or local IP addresses before connecting.
 */
export function createSafePushSend(sendImpl: SendPush, deps?: { lookup?: LookupFn }): SendPush {
  const resolveHost: LookupFn = deps?.lookup ?? (dns.lookup as unknown as LookupFn);
  const agent = new HttpsAgent({
    lookup(hostname, options, callback) {
      const done = (typeof options === 'function' ? options : callback) as (
        err: NodeJS.ErrnoException | null,
        address: string | dns.LookupAddress[],
        family?: number
      ) => void;
      const opts = typeof options === 'object' && options !== null ? options : {};
      resolveHost(hostname, { ...opts, all: true }, (err, result) => {
        if (err) return done(err, '');
        const list = Array.isArray(result) ? result : [];
        if (list.length === 0 || list.some((entry) => isPrivateOrLocalIp(entry.address))) {
          return done(new Error('Push destination resolved to a disallowed IP address'), '');
        }
        if ((opts as dns.LookupAllOptions).all) {
          return done(null, list);
        }
        return done(null, list[0].address, list[0].family);
      });
    }
  });
  return (subscription, payload, options) => {
    if (!pushEndpointAllowed(subscription.endpoint)) {
      return Promise.reject(new Error('Push endpoint not allowed'));
    }
    return sendImpl(subscription, payload, { ...options, agent });
  };
}

function normalizePwaOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const isLocalhost = url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
    if (url.protocol !== 'https:' && !isLocalhost) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** A P-256 pair for VAPID, in the form web-push takes. */
export function makePushKeys(): { publicKey: string; privateKey: string } {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  // The private number can be shorter than 32 bytes.
  const key = ecdh.getPrivateKey();
  return {
    publicKey: ecdh.getPublicKey().toString('base64url'),
    privateKey: Buffer.concat([Buffer.alloc(32 - key.length), key]).toString('base64url')
  };
}

/** One event for one phone. */
interface Row {
  device: string;
  kind: AlertKind;
  /** What it is about, the same after a restart. */
  event: string;
  /** The alert's ID. Rows that share one went as one alert. */
  id: string;
  /** When it happened. */
  made: number;
  state: 'wait' | 'done';
  tries: number;
  /** When the first try was, when the next is, and how far off that was when it was set. */
  first?: number;
  next?: number;
  wait?: number;
  need?: string;
  job?: string;
  approval?: string;
}

interface Outbox {
  /** The kinds each phone could be sent when last looked at. */
  on: Record<string, AlertKind[]>;
  rows: Row[];
}

type Event = Pick<Row, 'kind' | 'event' | 'need' | 'job' | 'approval'> & { at: number };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isRow = (v: unknown): v is Row =>
  isRecord(v) && [v.device, v.kind, v.event].every((s) => typeof s === 'string') &&
  // The ID goes into the message's address, and anybody's program can write the file.
  typeof v.id === 'string' && ALERT_ID.test(v.id) &&
  typeof v.made === 'number' && typeof v.tries === 'number' && (v.state === 'wait' || v.state === 'done');

export const newAlertId = (): string => randomBytes(12).toString('base64url');
const ALERT_ID = /^[A-Za-z0-9_-]{16}$/;

/** The kinds this phone can be sent now. */
const reachable = (d: PhoneDevice): AlertKind[] => {
  const { subscription, stopped, kinds } = d.alerts;
  return !stopped && subscription?.endpoint && pushEndpointAllowed(subscription.endpoint) ? kinds : [];
};

/** A need's number is new with each run of the app; a question stays the one it was. */
const eventOfNeed = (need: Need): string => {
  // Stable from one run to the next: the job still waits after a restart.
  if (need.reply) return `reply:${need.job}:${need.since}`;
  // Told once for the job: it comes and goes as the bear does.
  if (need.why === 'not-taken' || need.why === 'office-closed') return `${need.why}:${need.job}`;
  if (!need.question) return `need:${need.id}`;
  const { taskId, ref } = need.question;
  return `question:${createHash('sha256').update(JSON.stringify([taskId, ref.askedAt, ref.nth, ref.q])).digest('base64url')}`;
};

export function createAlertOutbox(deps: AlertsDeps): AlertOutbox {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((line: string) => console.log(line));
  const file = join(deps.dir, 'alerts.json');
  /** Alerts being sent now. */
  const sending = new Set<string>();
  let box: Outbox | null = null;
  let closed = false;
  /** What the file holds. */
  let saved = '';
  let deskUnknown = false;
  /** When each phone's app was last seen in front. */
  const seen = new Map<string, number>();

  function read(): Outbox {
    const empty: Outbox = { on: {}, rows: [] };
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') log('[phone] the alerts could not be read');
      return empty;
    }
    try {
      const v = JSON.parse(text) as unknown;
      if (!isRecord(v) || !isRecord(v.on) || !Array.isArray(v.rows)) throw new Error('not ours');
      saved = text;
      const on = Object.fromEntries(Object.entries(v.on).filter((e): e is [string, AlertKind[]] => Array.isArray(e[1])));
      return { on, rows: v.rows.filter(isRow) };
    } catch {
      // With nothing on record, what is there now counts as seen: nothing is sent twice.
      log('[phone] the alerts file was damaged; it was set aside');
      try { renameSync(file, `${file}.unreadable-${now()}`); } catch { /* left where it is */ }
      return empty;
    }
  }

  const load = (): Outbox => (box ??= read());

  /** False: it is not on disk, so nothing may be sent. */
  function save(): boolean {
    if (closed) return false;
    const text = JSON.stringify(load());
    if (text === saved) return true;
    // Nothing to keep, and nothing kept before.
    if (!saved && box!.rows.length === 0 && Object.keys(box!.on).length === 0) return true;
    const temp = `${file}.tmp`;
    try {
      mkdirSync(deps.dir, { recursive: true, mode: 0o700 });
      rmSync(temp, { force: true });
      const fd = openSync(temp, 'w', 0o600);
      try {
        writeSync(fd, text);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temp, file);
      saved = text;
      return true;
    } catch {
      log('[phone] the alerts could not be saved');
      return false;
    }
  }

  /** What needs you or ended, as things stand. */
  function happening(): Map<string, Event> {
    const events = new Map<string, Event>();
    const add = (e: Event): void => { events.set(`${e.kind} ${e.event}`, e); };
    for (const need of deps.needs()) {
      // A piece still marked as waiting on a question that has been answered has nothing to answer.
      if (need.kind === 'question' && !need.question && !need.reply) continue;
      add({
        kind: 'decision', event: eventOfNeed(need), need: need.id, at: need.since,
        ...(need.job ? { job: need.job } : {}), ...(need.approval ? { approval: need.approval } : {})
      });
    }
    for (const job of deps.jobs()) {
      for (const e of job.events) {
        // Cut off when the app closed counts as not working out, until somebody goes on with it.
        const kind: AlertKind | null = e.kind === 'delivered' ? (job.state === 'delivered' ? 'delivery' : null)
          : e.kind === 'failed' ? (job.state === 'failed' ? 'failure' : null)
            : e.kind === 'stopped' && job.state === 'open' && job.stopped ? 'failure' : null;
        // Another hive folder numbers from 1 again, so the number alone would look like one already sent.
        if (kind) add({ kind, event: `job:${e.seq}:${e.at}`, job: job.id, at: Date.parse(e.at) });
      }
    }
    return events;
  }

  function note(events: Map<string, Event>): void {
    const state = load();
    const rows = new Map(state.rows.map((r) => [`${r.device} ${r.kind} ${r.event}`, r]));
    const phones = deps.store.list();
    for (const phone of phones) {
      const kinds = reachable(phone);
      const was = state.on[phone.id] ?? [];
      for (const e of events.values()) {
        if (!kinds.includes(e.kind)) continue;
        const row = rows.get(`${phone.id} ${e.kind} ${e.event}`);
        if (row) {
          if (e.need) row.need = e.need;
          continue;
        }
        const { at, ...about } = e;
        state.rows.push({
          ...about, device: phone.id, id: newAlertId(), made: Number.isFinite(at) ? Math.min(at, now()) : now(), tries: 0,
          // What was there before this kind was turned on is not news.
          state: was.includes(e.kind) ? 'wait' : 'done'
        });
      }
      if (kinds.length) state.on[phone.id] = [...kinds];
      else delete state.on[phone.id];
    }
    prune(events, new Set(phones.map((p) => p.id)));
  }

  /** A row goes once nothing could bring its event up again. */
  function prune(events: Map<string, Event>, phones: Set<string>): void {
    const state = load();
    const old = now() - PHONE_LIMITS.recordDays * DAY;
    const live = (r: Row): boolean => events.has(`${r.kind} ${r.event}`);
    state.rows = state.rows.filter((r) => phones.has(r.device) && (live(r) || r.made > old));
    let spare = state.rows.length - PHONE_LIMITS.recordMax;
    if (spare > 0) state.rows = state.rows.filter((r) => live(r) || spare-- <= 0);
    for (const id of Object.keys(state.on)) if (!phones.has(id)) delete state.on[id];
  }

  function desk(): { away: boolean; lastInput: number } {
    if (!deps.desk) return { away: true, lastInput: -Infinity };
    try {
      const { locked, idleMs } = deps.desk();
      return { away: locked || idleMs >= PHONE_LIMITS.awayMs, lastInput: now() - idleMs };
    } catch {
      if (!deskUnknown) log('[phone] this computer cannot tell whether you are away, so alerts wait');
      deskUnknown = true;
      return { away: false, lastInput: -Infinity };
    }
  }

  /** How long this is still worth sending, in milliseconds. */
  function lifetime(row: Row, at: number): number {
    if (row.kind !== 'decision') return row.made + DAY - at;
    if (!row.approval) return HOUR;
    return (deps.approvals?.().find((a) => a.id === row.approval)?.until ?? at) - at;
  }

  async function deliver(rows: Row[], at: number): Promise<void> {
    const [first] = rows;
    const phone = deps.store.get(first.device);
    const keys = deps.store.keys().push;
    const origin = normalizePwaOrigin(deps.origin());
    const subscription = phone?.alerts.subscription;
    if (!phone || !subscription?.endpoint || !pushEndpointAllowed(subscription.endpoint) || !subscription.keys || !keys || !origin) return;
    const tries = first.tries + 1;
    const since = first.first ?? at;
    const next = tries < TRIES_AT.length ? since + TRIES_AT[tries] : undefined;
    for (const row of rows) Object.assign(row, { tries, first: since, next: next ?? at, wait: (next ?? at) - at, id: first.id });
    if (!save()) return;

    const payload = JSON.stringify({
      web_push: 8030,
      notification: {
        title: TITLE, body: deps.text(`alerts.${first.kind}`), tag: first.id,
        navigate: `${origin}/#/open/${first.id}`, lang: deps.lang()
      },
      app_badge: deps.people()
    });
    const done = (): void => { for (const row of rows) row.state = 'done'; };
    sending.add(first.id);
    try {
      await deps.send({ endpoint: subscription.endpoint, keys: subscription.keys as { p256dh: string; auth: string } }, payload, {
        vapidDetails: { subject: SUBJECT, ...keys },
        TTL: Math.floor(Math.min(...rows.map((r) => lifetime(r, at))) / 1000),
        urgency: first.kind === 'decision' ? 'high' : 'normal',
        topic: first.id,
        timeout: SEND_TIMEOUT_MS
      });
      done();
    } catch (e) {
      failed(e, phone, rows, at, next);
    } finally {
      sending.delete(first.id);
      save();
    }
  }

  function failed(error: unknown, phone: PhoneDevice, rows: Row[], at: number, next: number | undefined): void {
    const { statusCode: status, headers } = (error ?? {}) as { statusCode?: number; headers?: Record<string, string> };
    // Never the error itself: it names the subscription.
    log(`[phone] an alert could not be sent${status ? ` (${status})` : ''}`);
    if (closed) return;
    if (status === 404 || status === 410) {
      for (const row of rows) row.state = 'done';
      const current = deps.store.get(phone.id);
      // Not one the phone has sent since.
      if (current?.alerts.subscription?.endpoint === phone.alerts.subscription?.endpoint) {
        deps.store.setAlerts(phone.id, { kinds: phone.alerts.kinds, subscription: null, stopped: true });
      }
      return;
    }
    const passing = status === undefined || status === 429 || status >= 500;
    if (!passing || next === undefined) {
      for (const row of rows) row.state = 'done';
      return;
    }
    const asked = retryAfter(headers?.['retry-after'], at);
    if (asked !== undefined) for (const row of rows) Object.assign(row, { next: at + asked, wait: asked });
  }

  /** Not in the outbox: it is about nothing, and is never tried again. */
  async function test(device: string, id: string): Promise<boolean> {
    const phone = deps.store.get(device);
    const keys = deps.store.keys().push;
    const origin = normalizePwaOrigin(deps.origin());
    const subscription = phone?.alerts.subscription;
    if (!phone || !reachable(phone).length || !subscription?.endpoint || !subscription.keys || !keys || !origin) return false;
    const payload = JSON.stringify({
      web_push: 8030,
      notification: { title: TITLE, body: deps.text('alerts.test'), tag: id, navigate: `${origin}/#/open/${id}`, lang: deps.lang() },
      app_badge: deps.people()
    });
    try {
      await deps.send({ endpoint: subscription.endpoint, keys: subscription.keys as { p256dh: string; auth: string } }, payload,
        { vapidDetails: { subject: SUBJECT, ...keys }, TTL: 60, urgency: 'high', topic: id, timeout: SEND_TIMEOUT_MS });
      return true;
    } catch (e) {
      failed(e, phone, [], now(), undefined);
      return false;
    }
  }

  /** The rows that are to be tried now, one list for each alert. */
  function due(events: Map<string, Event>, at: number): Row[][] {
    const state = load();
    const { away, lastInput } = desk();
    for (const phone of deps.store.list()) if (deps.front(phone.id)) seen.set(phone.id, at);
    const groups = new Map<string, Row[]>();
    for (const row of state.rows) {
      if (row.state !== 'wait' || sending.has(row.id)) continue;
      const phone = deps.store.get(row.device);
      const wanted = phone && reachable(phone).includes(row.kind);
      const front = deps.front(row.device);
      const last = seen.get(row.device) ?? -Infinity;
      // Back at its terminal before anything got through. If you leave again, the phone hears of it then, with all its
      // tries. Not if one may have arrived: the app has been opened since.
      if (row.approval && !(row.first !== undefined && last >= row.first) && !deps.approvals?.().some((a) => a.id === row.approval)) {
        row.tries = 0;
        delete row.first;
        delete row.next;
        delete row.wait;
        continue;
      }
      if (
        !wanted || row.tries >= TRIES_AT.length || lifetime(row, at) <= 0 ||
        // Somebody has been at the computer since the job ended, or had the app in front: they have had their
        // chance to see it.
        (row.kind !== 'decision' && (front || lastInput > row.made)) ||
        // The try may have arrived, and the app has been opened since.
        (row.first !== undefined && last >= row.first)
      ) {
        row.state = 'done';
        continue;
      }
      if (!events.has(`${row.kind} ${row.event}`)) {
        // Over, if it has been tried. Untried, it may only be missing from this look (a card half written).
        if (row.tries > 0) row.state = 'done';
        continue;
      }
      // A decision shown in front may still be left unanswered: it waits, and goes once the app is left.
      if (!away || front || at - last < FRONT_GRACE_MS) continue;
      // A time further off than it was set to be means the clock went back.
      if (row.next !== undefined && at < row.next && row.next - at <= (row.wait ?? 0)) continue;
      // Finished jobs that haven't been tried go together. What has been tried stays as it went.
      const key = row.kind === 'decision' || row.tries > 0 ? row.id : `${row.device} ${row.kind}`;
      const group = groups.get(key);
      if (group) group.push(row);
      else groups.set(key, [row]);
    }
    return [...groups.values()];
  }

  return {
    check() {
      note(happening());
      save();
    },
    async tick(at) {
      const groups = due(happening(), at);
      save();
      await Promise.all(groups.map((rows) => deliver(rows, at)));
    },
    opened(device, alertId) {
      const rows = load().rows.filter((r) => r.device === device && r.id === alertId);
      if (rows.length === 0) return null;
      if (rows.length > 1) return {};
      const [{ need, job }] = rows;
      return { ...(need ? { need } : {}), ...(job ? { job } : {}) };
    },
    test,
    dropDevice(id) {
      const state = load();
      state.rows = state.rows.filter((r) => r.device !== id);
      delete state.on[id];
      save();
    },
    canReach(device) {
      const phone = deps.store.get(device);
      return !!phone && reachable(phone).includes('decision');
    },
    close() {
      closed = true;
      box = { on: {}, rows: [] };
    }
  };
}

/**
 * The two things a phone says about alerts: what it wants to hear of and where,
 * which is answered with the new settings, and which alert was tapped.
 */
export function takeAlertMessage(
  { store, outbox, log }: { store: Pick<DeviceStore, 'get' | 'setAlerts'>; outbox: AlertOutbox; log?: (line: string) => void },
  from: { device: string; send(m: FromOffice): void },
  m: Extract<FromPhone, { t: 'alerts' | 'opened' }>
): void {
  if (m.t === 'opened') return from.send({ t: 'open', alert: m.alert, ...outbox.opened(from.device, m.alert) });
  const device = store.get(from.device);
  if (!device) return;
  const { kinds, subscription } = m;
  const to = subscription?.endpoint && pushEndpointAllowed(subscription.endpoint) ? subscription : null;
  const refused = !!subscription && !to;
  if (refused) (log ?? console.log)('[phone] a phone asked for alerts at an address that is not a push service');
  store.setAlerts(from.device, {
    kinds: refused ? [] : [...new Set(kinds)],
    subscription: to,
    // Stopped lasts until there is a new place to send to.
    stopped: !to && !refused && kinds.length > 0 && device.alerts.stopped
  });
  // Now, so that only what comes after this counts.
  outbox.check();
}

/** `Retry-After`: seconds, or a date. In milliseconds from `now`. */
function retryAfter(header: string | undefined, now: number): number | undefined {
  if (!header) return undefined;
  const ms = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now;
  return Number.isFinite(ms) && ms >= 0 ? Math.min(ms, DAY) : undefined;
}
