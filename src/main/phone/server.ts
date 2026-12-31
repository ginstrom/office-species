/**
 * THE SERVER PHONES TALK TO (design 5.3 and 5.5): the phone app's files over
 * HTTPS, a WebSocket at `/office`, and the setup page beside them. Off means no
 * open port. It listens on one chosen address and never on all of them. What a
 * connection may say is `./sessions`.
 *
 * Electron free: the store, the folder of files, the interfaces and the clock are
 * handed in. `check()` does everything that happens by itself (heartbeats,
 * deadlines, a changed address or certificate) and runs once a second.
 */
import type { GuideSignal } from '../../shared/phoneDesk';
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer, type Server } from 'node:https';
import type { Socket } from 'node:net';
import { networkInterfaces } from 'node:os';
import { extname, join } from 'node:path';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { PHONE_LIMITS } from '../../shared/phone/limits';
import type { PhoneSnapshot } from '../../shared/phone/protocol';
import { canServeOn, hasAddress, isVpnAddress, type Interfaces } from './addresses';
import { daysLeft, makeChain, readOwnCertificate, renewServer } from './cert';
import type { DeviceStore, PhoneKeys } from './devices';
import { createSessions, type ByeWhy, type PhoneRequest, type PhoneSession } from './sessions';
import { openSetupPage, type SetupPage } from './setupPage';

export type { PhoneSession } from './sessions';

/** A certificate you made yourself, for the name your phones use. */
export interface OwnCertificate { name: string; chainFile: string; keyFile: string }
export type StartError = 'no-address' | 'port' | 'certificate';
export interface OpenSetup {
  url: string;
  until: number;
  /** The port it is on, when the usual one was taken. */
  movedTo?: number;
}

export interface PhoneServer {
  /** Without `port`: 47820 or the next free one, which the caller keeps and passes from then on. */
  start(o: { address: string; bind?: string; port?: number; own?: OwnCertificate }): Promise<{ port: number } | { error: StartError }>;
  stop(why: 'quit' | 'sleep' | 'off'): Promise<void>;
  /** Null: closed, or not on offer (off, your own certificate, not a VPN address). */
  setup(open: boolean): Promise<OpenSetup | null>;
  sessions(): PhoneSession[];
  onMessage(cb: (s: PhoneSession, m: PhoneRequest) => void): () => void;
  onSessions(cb: () => void): () => void;
  /** A pairing request started or stopped waiting. */
  onPairing(cb: () => void): () => void;
  status(): { state: 'off' | 'on' | 'waiting-for-address' | 'error'; url?: string; error?: StartError };
  check(): Promise<void>;
}

export interface PhoneServerDeps {
  store: DeviceStore;
  /** The office's ID, kept between runs. */
  office: () => string;
  /** The built phone app. Read once at each start. */
  files: string;
  lang: () => string;
  /** `native.phone.<key>`. */
  text: (key: string) => string;
  snapshotFor: (session: PhoneSession) => { n: number; snapshot: PhoneSnapshot };
  interfaces?: () => Interfaces;
  now?: () => number;
  log?: (line: string) => void;
  /** Something the setup can go by (./signals). */
  seen?: (what: GuideSignal, address: string) => void;
  firstPort?: number;
  /** The setup page's port. 0: any. */
  setupPort?: number;
}

const PORTS = 20;
const RENEW_DAYS = 30;
const RENEW_AGAIN_MS = 3_600_000;
const CHECK_MS = 1000;
/** What a phone is given to close by itself. */
const CLOSE_MS = 1000;
const STOP_MS = 500;
/** For a refusal to be read before the connection is cut. */
const REFUSED_MS = 500;
/** A browser uses six or so. Without a limit, one address could hold them all. */
const PER_ADDRESS = 32;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8'
};
/** The build puts files with a hash in their name under `assets/`. */
const HASHED = /^\/assets\/.*-[A-Za-z0-9_-]{8,}\.\w+$/;

interface AppFile { body: Buffer; type: string; cache: string }

/** The exact list of what is served. Links are left out, so nothing outside the folder gets in. */
function readApp(folder: string): Map<string, AppFile> {
  const files = new Map<string, AppFile>();
  const walk = (dir: string, at: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = `${at}/${entry.name}`;
      if (entry.isDirectory()) walk(join(dir, entry.name), path);
      else if (entry.isFile()) {
        files.set(path, {
          body: readFileSync(join(dir, entry.name)),
          type: TYPES[extname(entry.name).toLowerCase()] ?? 'application/octet-stream',
          cache: HASHED.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache'
        });
      }
    }
  };
  walk(folder, '');
  const index = files.get('/index.html');
  if (index) files.set('/', index);
  return files;
}

interface Tls { cert: string; key: string }

/** One `start`, until the `stop` or the next `start`. */
interface Run {
  bind: string;
  /** The name phones use. */
  name: string;
  port?: number;
  own?: OwnCertificate;
  ownStamp?: string;
  tls: Tls;
  files: Map<string, AppFile>;
  /** Present while the port is open. */
  server?: Server;
  sockets: Set<Socket>;
}

const bracket = (name: string): string => (name.includes(':') ? `[${name}]` : name);
const originOf = (run: Run): string => new URL(`https://${bracket(run.name)}:${run.port ?? PHONE_LIMITS.port}`).origin;
const stampOf = (own: OwnCertificate): string => [own.chainFile, own.keyFile].map((file) => {
  try {
    const s = statSync(file, { bigint: true });
    return `${s.mtimeNs}:${s.size}`;
  } catch {
    return '';
  }
}).join();

export function createPhoneServer(deps: PhoneServerDeps): PhoneServer {
  const { store } = deps;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((line: string) => console.log(line));
  const interfaces = deps.interfaces ?? networkInterfaces;
  // No automatic pong: answers to a flood of pings would pile up in memory.
  const wss = new WebSocketServer({ noServer: true, maxPayload: PHONE_LIMITS.fromPhoneBytes, perMessageDeflate: false, autoPong: false });

  let run: Run | null = null;
  /** Rises at each start and stop, so that one still waiting knows it is too late. */
  let generation = 0;
  let error: StartError | undefined;
  let timer: NodeJS.Timeout | null = null;
  let detach: (() => void) | null = null;
  let setupPage: { until: number; ready: Promise<SetupPage | null> } | null = null;
  let checking: Promise<void> = Promise.resolve();
  let renewedAt = -Infinity;
  let unreadable = false;

  /** Null: they can't be read just now. */
  function readInterfaces(): Interfaces | null {
    try {
      const got = interfaces();
      unreadable = false;
      return got;
    } catch {
      if (!unreadable) log('[phone] the network interfaces could not be read');
      unreadable = true;
      return null;
    }
  }

  const sessions = createSessions({
    store, office: deps.office, run: randomBytes(16).toString('base64url'), origin: () => (run ? originOf(run) : ''),
    lang: deps.lang, snapshotFor: deps.snapshotFor, now, log
  });

  // ── Certificates ───────────────────────────────────────────────────────────

  /** New keys count only once they are saved. */
  function keep(chain: NonNullable<PhoneKeys['chain']>): Tls | null {
    store.setKeys({ ...store.keys(), chain });
    return store.keys().chain?.server === chain.server ? tlsOf(chain) : null;
  }
  const tlsOf = (chain: NonNullable<PhoneKeys['chain']>): Tls => ({ cert: chain.server + chain.intermediate, key: chain.serverKey });

  async function newChain(address: string, current: () => boolean): Promise<Tls | null> {
    const made = await makeChain(address, now());
    return current() ? keep({ address, ...made, root: Buffer.from(made.root).toString('base64') }) : null;
  }

  /** The app's own certificate for this address: kept, renewed or made. */
  async function ownChain(address: string, current: () => boolean): Promise<Tls | null> {
    if (store.state() !== 'ready') return null;
    const chain = store.keys().chain;
    if (!chain || chain.address !== address || daysLeft(chain.intermediate, now()) < 0) return newChain(address, current);
    if (daysLeft(chain.server, now()) >= RENEW_DAYS) return tlsOf(chain);
    renewedAt = now();
    try {
      const next = await renewServer(chain, address, now());
      if (!current()) return null;
      const kept = keep({ ...chain, ...next });
      if (kept) return kept;
    } catch { /* reported below */ }
    log('[phone] the certificate could not be renewed');
    // A new chain has to be trusted on every phone again, so only when this one is no use.
    return daysLeft(chain.server, now()) >= 0 ? tlsOf(chain) : newChain(address, current);
  }

  function yourChain(own: OwnCertificate): Tls | null {
    const read = readOwnCertificate(own, now());
    if ('error' in read) {
      log(`[phone] your certificate could not be used: ${read.error}`);
      return null;
    }
    return { cert: read.chain, key: read.key };
  }

  async function refreshCertificate(r: Run): Promise<void> {
    let next: Tls | null = null;
    if (r.own) {
      const stamp = stampOf(r.own);
      if (stamp === r.ownStamp) return;
      r.ownStamp = stamp;
      next = yourChain(r.own);
    } else {
      const chain = store.keys().chain;
      if (!chain || chain.address !== r.name || daysLeft(chain.server, now()) >= RENEW_DAYS) return;
      if (now() - renewedAt < RENEW_AGAIN_MS) return;
      next = await ownChain(r.name, () => run === r);
    }
    if (!next || run !== r) return;
    // Connections that are open keep the old one.
    r.server?.setSecureContext({ ...next, minVersion: 'TLSv1.3' });
    r.tls = next;
  }

  // ── Listening ──────────────────────────────────────────────────────────────

  const addressedHere = (r: Run, req: IncomingMessage): boolean => req.headers.host?.toLowerCase() === new URL(originOf(r)).host;

  function serve(r: Run, req: IncomingMessage, res: ServerResponse): void {
    try {
      const { origin } = req.headers;
      const file = req.method === 'GET' && addressedHere(r, req) && (origin === undefined || origin === originOf(r))
        ? r.files.get((req.url ?? '').split('?')[0])
        : undefined;
      const path = (req.url ?? '').split('?')[0];
      if (file && path === '/') deps.seen?.('reached', req.socket.remoteAddress ?? '');
      if (file && path === '/sw.js') deps.seen?.('trusted', req.socket.remoteAddress ?? '');
      const socket = `wss://${new URL(originOf(r)).host}`;
      res.writeHead(file ? 200 : 404, {
        'Content-Type': file?.type ?? 'text/plain',
        'Cache-Control': file?.cache ?? 'no-store',
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; " +
          `media-src 'self' blob:; manifest-src 'self'; worker-src 'self'; connect-src 'self' ${socket}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin'
      });
      res.end(file?.body ?? 'Not found');
    } catch {
      log('[phone] a request could not be answered');
      res.destroy();
    }
  }

  function connect(ws: WebSocket, address: string): void {
    const connection = sessions.connect(address, {
      send: (text) => { if (ws.readyState === ws.OPEN) ws.send(text); },
      end: () => {
        ws.close(1000);
        setTimeout(() => ws.terminate(), CLOSE_MS).unref();
      },
      drop: () => ws.terminate(),
      buffered: () => ws.bufferedAmount
    });
    // A browser can't send a ping, so whoever does is not a phone.
    ws.on('ping', () => ws.terminate());
    ws.on('message', (data, binary) => (binary ? connection.broke() : connection.receive(data.toString())));
    ws.on('error', () => connection.broke());
    ws.on('close', () => connection.closed());
  }

  function upgrade(r: Run, req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => socket.destroy());
    const turnAway = (status: string): void => {
      // Cut, not only ended: the other side may never close its half.
      socket.once('finish', () => socket.destroy());
      setTimeout(() => socket.destroy(), REFUSED_MS).unref();
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    try {
      // A connection opened before the port closed can still ask.
      if (run !== r || !r.server) return turnAway('503 Service Unavailable');
      if ((req.url ?? '').split('?')[0] !== '/office' || !addressedHere(r, req) || req.headers.origin !== originOf(r)) return turnAway('404 Not Found');
      const address = (socket as Socket).remoteAddress ?? '';
      if (!sessions.admit(address)) return turnAway('429 Too Many Requests');
      wss.handleUpgrade(req, socket, head, (ws) => connect(ws, address));
    } catch {
      log('[phone] a phone could not connect');
      socket.destroy();
    }
  }

  function listenOn(r: Run, port: number): Promise<boolean> {
    const server = createServer(
      { ...r.tls, minVersion: 'TLSv1.3', handshakeTimeout: 10_000, headersTimeout: 10_000, requestTimeout: 20_000 },
      (req, res) => serve(r, req, res)
    );
    server.maxConnections = 100;
    server.on('connection', (socket: Socket) => {
      if ([...r.sockets].filter((s) => s.remoteAddress === socket.remoteAddress).length >= PER_ADDRESS) return void socket.destroy();
      r.sockets.add(socket);
      socket.on('close', () => r.sockets.delete(socket));
    });
    server.on('upgrade', (req, socket, head) => upgrade(r, req, socket, head));
    server.on('clientError', (_, socket) => socket.destroy());
    server.on('tlsClientError', (_, socket) => socket.destroy());
    return new Promise((resolve) => {
      server.once('error', () => resolve(false));
      server.listen({ host: r.bind, port, exclusive: true }, () => {
        const address = server.address();
        if (run !== r || !address || typeof address === 'string') {
          server.close();
          return resolve(false);
        }
        server.on('error', () => log('[phone] the server reported an error'));
        r.server = server;
        r.port = address.port;
        resolve(true);
      });
    });
  }

  /** The kept port, or the first free one from 47820. */
  async function open(r: Run): Promise<boolean> {
    const first = deps.firstPort ?? PHONE_LIMITS.port;
    const ports = r.port !== undefined ? [r.port] : Array.from({ length: PORTS }, (_, i) => first + i);
    for (const port of ports) {
      if (run !== r) break;
      if (await listenOn(r, port)) return true;
    }
    return false;
  }

  /** Closes the port. Phones have `graceMs` to close by themselves. */
  async function shut(r: Run, graceMs: number): Promise<void> {
    const { server } = r;
    r.server = undefined;
    server?.close();
    const until = Date.now() + graceMs;
    while (r.sockets.size > 0 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 10));
    for (const socket of r.sockets) socket.destroy();
  }

  // ── The setup page ─────────────────────────────────────────────────────────

  function closeSetup(): void {
    const page = setupPage;
    setupPage = null;
    void page?.ready.then((s) => s?.close());
  }

  function offersSetup(r: Run): boolean {
    const known = readInterfaces();
    return Boolean(r.server) && !r.own && known !== null && isVpnAddress(r.bind, known);
  }

  const setupPort = deps.setupPort ?? PHONE_LIMITS.setupPort;
  const setupPorts = (): number[] => (setupPort === 0 ? [0] : Array.from({ length: PORTS }, (_, i) => setupPort + i));

  async function openSetup(wanted: boolean): Promise<OpenSetup | null> {
    const r = run;
    const root = store.keys().chain?.root;
    if (!wanted || !r || !root || !offersSetup(r)) {
      closeSetup();
      return null;
    }
    if (!setupPage || now() >= setupPage.until) {
      closeSetup();
      setupPage = {
        until: now() + PHONE_LIMITS.setupMs,
        ready: openSetupPage({ bind: r.bind, name: r.name, root: Buffer.from(root, 'base64'), lang: deps.lang, text: deps.text, log, seen: deps.seen, ports: setupPorts() })
      };
    }
    const mine = setupPage;
    const page = await mine.ready;
    if (!page && setupPage === mine) setupPage = null;
    if (!page || setupPage !== mine) return null;
    const moved = setupPort !== 0 && page.port !== setupPort;
    return { url: `http://${bracket(r.name)}:${page.port}/`, until: mine.until, ...(moved ? { movedTo: page.port } : {}) };
  }

  async function setup(wanted: boolean): Promise<OpenSetup | null> {
    try {
      return await openSetup(wanted);
    } catch {
      log('[phone] the setup page could not be opened');
      return null;
    }
  }

  // ── On, off and in between ─────────────────────────────────────────────────

  async function checkNow(): Promise<void> {
    const r = run;
    if (!r) return;
    sessions.tick();
    if (setupPage && (now() >= setupPage.until || !offersSetup(r))) closeSetup();
    await refreshCertificate(r);
    if (run !== r) return;
    const known = readInterfaces();
    if (!known) return;
    if (!hasAddress(r.bind, known)) {
      error = undefined;
      if (!r.server) return;
      log('[phone] the address went away; waiting for it');
      closeSetup();
      sessions.end('off');
      await shut(r, 0);
    } else if (!r.server) {
      const opened = await open(r);
      if (run === r) error = opened ? undefined : 'port';
    }
  }

  function check(): Promise<void> {
    checking = checking.then(checkNow).catch(() => log('[phone] the server\'s check failed'));
    return checking;
  }

  async function stop(why: ByeWhy): Promise<void> {
    generation++;
    const r = run;
    error = undefined;
    if (timer) clearInterval(timer);
    timer = null;
    closeSetup();
    detach?.();
    detach = null;
    sessions.end(why);
    run = null;
    if (r) await shut(r, STOP_MS);
  }

  async function start(o: Parameters<PhoneServer['start']>[0]): Promise<{ port: number } | { error: StartError }> {
    // Counted before waiting, so that a stop called meanwhile is seen.
    const stopping = stop('off');
    const mine = ++generation;
    await stopping;
    const current = (): boolean => generation === mine;
    const fail = (why: StartError): { error: StartError } => {
      if (current()) {
        void stop('off');
        error = why;
      }
      return { error: why };
    };
    const bind = o.bind ?? o.address;
    if (!canServeOn(bind)) return fail('no-address');

    let tls: Tls | null = null;
    const ownStamp = o.own && stampOf(o.own);
    try {
      tls = o.own ? yourChain(o.own) : await ownChain(o.address, current);
    } catch {
      log('[phone] no certificate could be made');
    }
    if (!current()) return { error: 'certificate' };
    if (!tls) return fail('certificate');

    let files = new Map<string, AppFile>();
    try {
      files = readApp(deps.files);
    } catch {
      log('[phone] the phone app\'s files could not be read');
    }
    const r: Run = { bind, name: o.own?.name ?? o.address, port: o.port, own: o.own, ownStamp, tls, files, sockets: new Set() };
    run = r;
    const follow = sessions.attach();
    const closeWhenPaired = store.onChange((e) => { if (e.what === 'added') closeSetup(); });
    detach = () => {
      follow();
      closeWhenPaired();
    };
    timer = setInterval(() => void check(), CHECK_MS);
    timer.unref();

    // The port is opened by a check, so that two never open it at once.
    await check();
    if (!current()) return { error: 'port' };
    if (r.server) return { port: r.port as number };
    return hasAddress(bind, readInterfaces() ?? {}) ? fail('port') : { error: 'no-address' };
  }

  return {
    start,
    stop,
    setup,
    sessions: () => sessions.list(),
    onMessage: sessions.onMessage,
    onSessions: sessions.onSessions,
    onPairing: sessions.onPairing,
    status() {
      if (error) return { state: 'error', error };
      if (!run) return { state: 'off' };
      return { state: run.server ? 'on' : 'waiting-for-address', url: originOf(run) };
    },
    check
  };
}
