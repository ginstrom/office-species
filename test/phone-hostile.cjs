'use strict';
// A relay in the hands of an attacker, between the real desktop client and real phone clients, in one process and on one
// mocked clock. It keeps everything it is sent and sends. A test changes what it does through `up`, `down`, `http`,
// `desktopAsks` and the sockets themselves; `honest()` makes it a good relay again.

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const loadTs = require('./load-ts.cjs');
const { RELAY, START, answer, desktopEnd, fakeClock, memoryStorage, phone, settled, snapshot } = require('./phone-parts.cjs');
const { softwareKeys } = require('./phone-keys.cjs');
const { scan } = require('./phone-pairing.cjs');
const relayProto = loadTs('src/shared/phone/relayProtocol.ts');
const noise = loadTs('src/shared/phone/noise.ts');

const MINUTE = 60_000;
const copy = (frame) => ({ ...frame, ...(frame.payload ? { payload: Uint8Array.from(frame.payload) } : {}) });

function hostileRelay(clock) {
  const r = {
    /** Every frame, as it reached the relay: `{ way: 'up' | 'down', channelId, connection, kind, payload }`. Up is to the desktop. */
    frames: [],
    /** Everything else it saw: addresses, subprotocols, headers, and what was asked and answered. */
    texts: [],
    /** The phones' sockets, in the order they were opened: `{ socket, channelId, connection, closed }`. */
    lines: [],
    desktop: null,
    /** What goes on instead of a frame, in this order. */
    up: null,
    down: null,
    /** `(path, body, good)`: an answer in place of the good one. */
    http: null
  };
  const tickets = new Map();
  let numbers = 0;

  r.honest = () => { r.up = r.down = (frame) => [frame]; r.http = (_path, _body, good) => good(); };
  r.honest();

  /** Straight to the desktop, or to whichever phone has this connection, with nobody's leave. */
  r.toDesktop = (frame) => r.desktop?.emit('message', relayProto.encodeRelayFrame(frame), true);
  r.toPhone = (frame) => {
    const line = r.lines.find((x) => x.connection === frame.connection && !x.closed);
    if (!line) return;
    if (frame.kind === 'close') r.hangUp(line, 1000);
    else if (frame.payload) line.socket.onmessage({ data: Uint8Array.from(frame.payload).buffer });
  };
  /** Ends a phone's socket with any code. `quiet`: the desktop isn't told. */
  r.hangUp = (line, code, { quiet = false } = {}) => {
    if (line.closed) return;
    line.closed = true;
    if (!quiet) r.toDesktop({ channelId: line.channelId, connection: line.connection, kind: 'close' });
    line.socket.onclose?.({ code, reason: '' });
  };
  r.line = (p) => r.lines.findLast((x) => p.sockets.includes(x.socket));
  r.sent = (way, line) => r.frames.filter((f) => f.way === way && (!line || f.connection === line.connection));

  const passes = (way, frame) => {
    r.frames.push({ way, ...copy(frame) });
    for (const f of r[way](copy(frame))) (way === 'up' ? r.toDesktop : r.toPhone)(f);
  };

  r.connectSocket = (url, headers) => {
    r.texts.push(url, JSON.stringify(headers));
    const ws = Object.assign(new EventEmitter(), {
      readyState: 1,
      bufferedAmount: 0,
      send(data) {
        if (typeof data === 'string') return void r.texts.push(data);
        passes('down', relayProto.decodeRelayFrame(new Uint8Array(data)));
      },
      close(code) { ws.terminate(code); },
      terminate(code = 1006) {
        if (ws.readyState === 3) return;
        ws.readyState = 3;
        if (r.desktop === ws) r.desktop = null;
        ws.emit('close', code);
      }
    });
    queueMicrotask(() => {
      if (ws.readyState !== 1) return;
      r.desktop = ws;
      ws.emit('open');
    });
    return ws;
  };

  r.onSocket = (socket, url) => {
    r.texts.push(url, ...socket.protocols);
    const channelId = tickets.get(socket.protocols.find((x) => x.startsWith('ticket.'))?.slice(7));
    const line = { socket, channelId, connection: ++numbers, closed: false };
    socket.send = (data) => {
      const bytes = new Uint8Array(data);
      socket.sent.push(data);
      if (!line.closed) passes('up', { channelId, connection: line.connection, kind: 'data', payload: bytes });
    };
    socket.close = () => {
      socket.closed = true;
      if (line.closed) return;
      line.closed = true;
      passes('up', { channelId, connection: line.connection, kind: 'close' });
    };
    queueMicrotask(() => {
      if (line.closed) return;
      if (!channelId) return r.hangUp(line, 1006, { quiet: true });
      // As the real relay: the newest socket of a channel takes the place of the one before.
      const before = r.lines.find((x) => x.channelId === channelId && !x.closed);
      if (before) r.hangUp(before, 4001, { quiet: true });
      r.lines.push(line);
      socket.onopen();
      passes('up', { channelId, connection: line.connection, kind: 'open' });
    });
  };

  r.fetch = async (url, init = {}) => {
    const { pathname } = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    r.texts.push(url, JSON.stringify(init.headers ?? {}), init.body ?? '');
    const res = await r.http(pathname, body, () => {
      if (pathname === '/v1/register') return answer({ routeId: 'route_test_01', desktopToken: 'desktop_token_01' }, 201);
      if (pathname !== '/v1/tickets') return answer({});
      const ticket = r.ticket(body.role === 'phone' ? body.channelId : body.role);
      return answer({ ticket, expiresAt: clock.now() + 3_600_000, renewalToken: `renewal_token_${ticket}` });
    });
    r.texts.push(await res.clone().text());
    return res;
  };
  /** A good ticket for any channel: the relay makes them. */
  r.ticket = (channelId) => {
    const ticket = `ticket_test_${tickets.size + 1}`;
    tickets.set(ticket, channelId);
    return ticket;
  };
  return r;
}

/** The desktop, connected to a hostile relay, and no phone yet. */
async function world(t, { office = snapshot('Office 0') } = {}) {
  await noise.readyNoise();
  const clock = fakeClock();
  const relay = hostileRelay(clock);
  const w = { clock, relay, office, n: 0, heard: [] };
  Object.assign(w, desktopEnd(t, {
    clock, fetch: relay.fetch, connectSocket: relay.connectSocket, snapshotFor: () => ({ n: w.n, snapshot: w.office })
  }));
  w.sessions.onMessage((s, m) => {
    // A quiet phone asks whether the desktop is still there. The office's alerts answer, as to one it doesn't know.
    if (m.t === 'opened') s.send({ t: 'open', alert: m.alert });
    else w.heard.push([s.device, m]);
  });
  assert.ok((await w.client.register({ relayOrigin: RELAY })).ok);
  await w.client.start();
  await settled();
  assert.equal(w.client.status(), 'connected');

  /** The devices the desktop has in a session. */
  w.inSession = () => w.sessions.list().map((s) => s.device);
  /** An update of the office to every phone that is in. */
  w.update = async (name) => {
    w.office = { ...w.office, office: { ...w.office.office, name } };
    w.n++;
    for (const s of w.sessions.list()) s.send({ t: 'update', n: w.n, change: { office: w.office.office } });
    await settled();
  };

  /** A phone app. `record` starts it with a pairing, which may be stolen. */
  w.app = async ({ record = null, hardware = softwareKeys(), ...rest } = {}) => {
    const storage = memoryStorage(record && structuredClone(record));
    const p = await phone(t, {
      paired: false, clock, hardware, fetch: relay.fetch, onSocket: relay.onSocket, ports: () => ({ storage, keys: hardware }), ...rest
    });
    p.record = () => storage.pairing();
    /** What its person sees: the link and the office's name. */
    p.shows = () => [p.view().link, p.view().snapshot?.office.name ?? null];
    /** Says something the desktop's listeners hear: that it wants these alerts, which it doesn't have. */
    p.say = async (kinds = ['decision']) => { p.connection.setAlerts(kinds, null); await settled(); };
    return p;
  };

  /** Scans a new QR code and goes on until something needs a person again. */
  w.scans = async (p) => {
    const { url } = await w.client.createInvitation('en');
    p.qr = url;
    p.connection.stageInvitation(scan(url));
    p.connection.confirmConnect();
    await settled();
    await settled();
    return p.view().pairing;
  };
  /** Both ends show the same digits, and the person says so at the desktop. */
  w.pairs = async (p, name = 'Phone') => {
    const step = await w.scans(p);
    const waiting = w.store.waiting();
    assert.deepEqual(step, { step: 'check', check: waiting?.check }, 'both ends show the same digits');
    const device = w.store.confirm(waiting.request, name);
    await settled();
    await settled();
    assert.equal(p.view().link, 'connected');
    p.id = device.id;
    return p;
  };
  w.phone = async (name) => w.pairs(await w.app(), name);

  /**
   * The relay is good again. Within a minute, and with nobody doing anything, these phones are in, see the office as it
   * is now and are heard.
   */
  w.recovers = async (...phones) => {
    relay.honest();
    for (let s = 0; s < 60 && !phones.every((p) => p.view().link === 'connected' && w.inSession().includes(p.id)); s++) await clock.advance(1000);
    const name = `Office ${w.n + 1}`;
    await w.update(name);
    for (const p of phones) {
      assert.deepEqual(p.shows(), ['connected', name], 'the next honest connection shows the office');
      const from = w.heard.length;
      await p.say();
      assert.deepEqual(w.heard.slice(from).map(([device, m]) => [device, m.t]), [[p.id, 'alerts']], 'and the desktop hears the phone');
    }
  };
  return w;
}

module.exports = { MINUTE, START, hostileRelay, world };
