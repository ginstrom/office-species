#!/usr/bin/env node
'use strict';
// THE PHONE FIXTURE (phone-08, contract P12): the desktop's real relay client, pairing, view and protocol around a
// made-up office (office.cjs), over the stand-in relay (relay/local/standin.mjs). See README.md. It needs no Electron, no agent and no model.

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const { setTimeout: wait } = require('node:timers/promises');
const { parseArgs } = require('node:util');
const loadTs = require('../../test/load-ts.cjs');

const ROOT = path.resolve(__dirname, '../..');
const STANDIN = path.join(ROOT, 'relay/local/standin.mjs');
const HOST = '127.0.0.1';
/** Where the app looks for its relay when its own page is on loopback (`deriveRelayOrigin`). */
const RELAY_PORT = 8787;
const APP_PORT = 8788;
const CONTROL_PORT = 47900;
const CONNECT_MS = 10_000;
const SILENCE_MS = 35_000;
const BODY_MAX = 65536;
/** The gate's seven points, which `delay` and `halt-at` name. */
const STAGES = ['known', 'check', 'target', 'save', 'ack', 'run', 'outcome'];

// Standard output is for the one line that says it's ready.
console.log = console.error;

// ── Dropping and silencing connections ──────────────────────────────────────
// The stand-in relay can't fall silent, so its sockets are held on to as it makes them. It may have a `ws` of its own.

const { WebSocketServer } = createRequire(STANDIN)('ws');

const links = new Set();
let silence = null;

const upgrade = WebSocketServer.prototype.handleUpgrade;
WebSocketServer.prototype.handleUpgrade = function (req, socket, head, cb) {
  upgrade.call(this, req, socket, head, (ws, ...rest) => {
    const link = { ws, held: [], send: ws.send.bind(ws) };
    ws.send = (...args) => (silence ? link.held.push(args) : link.send(...args));
    links.add(link);
    ws.on('close', () => links.delete(link));
    if (silence) ws.pause();
    cb(ws, ...rest);
  });
};

/** What was held arrives, as over a network that stalled. */
function speak() {
  if (!silence) return;
  clearTimeout(silence);
  silence = null;
  for (const link of links) {
    for (const args of link.held.splice(0)) if (link.ws.readyState === link.ws.OPEN) link.send(...args);
    link.ws.resume();
  }
}

function quiet(ms) {
  speak();
  silence = setTimeout(speak, ms);
  for (const link of links) link.ws.pause();
}

// ── The run ─────────────────────────────────────────────────────────────────

class Refused extends Error {
  constructor(message, status = 409) {
    super(message);
    this.status = status;
  }
}

function options() {
  const { values } = parseArgs({
    options: {
      'relay-port': { type: 'string' }, 'app-port': { type: 'string' }, control: { type: 'string' },
      lang: { type: 'string', default: 'ja' }, 'auto-pair': { type: 'boolean', default: false }, 'push-to': { type: 'string' }
    }
  });
  const port = (name, usual) => {
    if (values[name] === undefined) return usual;
    const n = Number(values[name]);
    if (!/^\d+$/.test(values[name]) || n > 65535) throw new Error(`--${name} is not a port`);
    return n;
  };
  if (values.lang !== 'ja' && values.lang !== 'en') throw new Error('--lang is ja or en');
  return {
    relayPort: port('relay-port', RELAY_PORT), appPort: port('app-port', APP_PORT), control: port('control', CONTROL_PORT),
    lang: values.lang, autoPair: values['auto-pair'], pushTo: values['push-to']
  };
}

/** `native.phone.<key>` of the app's text, or the key while there is none (phone-09 writes it). */
function textOf(lang) {
  const all = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales', lang, 'app.json'), 'utf8')).native?.phone ?? {};
  return (key) => {
    const [first, ...rest] = key.split('.');
    const found = all[first]?.[rest.join('.')] ?? rest.reduce((at, part) => at?.[part], all[first]);
    return typeof found === 'string' ? found : key;
  };
}

/** The built phone app, or one page that says it isn't built. */
function appFiles(temp) {
  const built = path.join(ROOT, 'out/phone');
  if (fs.existsSync(path.join(built, 'index.html'))) return built;
  const folder = path.join(temp, 'app');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'index.html'),
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Phone fixture</title></head><body><h1>The phone app is not built yet</h1><p>phone-09 builds it into out/phone.</p></body></html>');
  return folder;
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.wasm': 'application/wasm', '.woff2': 'font/woff2'
};

/** The headers the app is deployed with (`_headers`), allowing this relay in place of the deployed one. */
function appHeaders(files, relayOrigin) {
  const file = path.join(files, '_headers');
  if (!fs.existsSync(file)) return {};
  const headers = Object.fromEntries([...fs.readFileSync(file, 'utf8').matchAll(/^ +([\w-]+): (.+)$/gm)].map(([, name, value]) => [name, value]));
  const policy = headers['Content-Security-Policy'];
  if (policy) {
    headers['Content-Security-Policy'] = policy.replace(/connect-src [^;]*/, `connect-src 'self' ${relayOrigin} ${relayOrigin.replace(/^http/, 'ws')}`);
  }
  return headers;
}

/** Serves the app's files, and nothing outside their folder. */
function serveApp(files, headers) {
  const all = new Map(fs.readdirSync(files, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name !== '_headers')
    .map((e) => path.join(e.parentPath, e.name))
    .map((file) => [`/${path.relative(files, file).split(path.sep).join('/')}`, file]));
  return (req, res) => {
    const { pathname } = new URL(req.url, 'http://app');
    const file = all.get(pathname === '/' ? '/index.html' : pathname);
    if (!file || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.writeHead(file ? 405 : 404).end();
      return;
    }
    res.writeHead(200, { ...headers(), 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : fs.readFileSync(file));
  };
}

/** Listens on loopback, and gives the origin. */
async function listen(server, port) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: HOST, port }, resolve);
  });
  return `http://${HOST}:${server.address().port}`;
}

async function main() {
  const o = options();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-fixture-office-'));
  const phoneDir = path.join(temp, 'phone');
  // The hive reads and writes under the home folder. It gets one of its own.
  const home = path.join(temp, 'home');
  fs.mkdirSync(home);
  process.env.HOME = home;
  process.env.USERPROFILE = home;

  let office = null;
  let relay = null;
  let app = null;
  let sessions = null;
  let client = null;
  let detach = null;
  let run = null;
  let store = null;
  let gate = null;
  /** What the next command does before a stage. */
  let delayed = null;
  let haltStage = null;
  let control = null;
  /** Is the app running? `sleep` and `quit` stop it. */
  let serving = false;
  let stopping = null;

  const stop = (code) => {
    stopping ??= (async () => {
      try {
        speak();
        control?.close();
        control?.closeAllConnections();
        await client?.stop('quit');
        // The relay still has the goodbye to hand on. A phone closes its connection when it has it.
        for (const end = Date.now() + 1000; relay?.stats().phoneConnections && Date.now() < end;) await wait(10);
        detach?.();
        await relay?.close();
        app?.close();
        app?.closeAllConnections();
        await office?.close();
      } finally {
        fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
        process.exit(code);
      }
    })();
  };
  process.on('SIGINT', () => stop(0));
  process.on('SIGTERM', () => stop(0));
  // A test or script that opens a channel to us takes the fixture with it, however it ends.
  if (process.send) process.on('disconnect', () => stop(0));

  try {
    const { createOffice } = require('./office.cjs');
    const { startStandinRelay } = await import(pathToFileURL(STANDIN).href);
    const { createSessions } = loadTs('src/main/phone/sessions.ts');
    const { createRelayClient } = loadTs('src/main/phone/relayClient.ts');
    const { createDeviceStore } = loadTs('src/main/phone/devices.ts');
    const { createKeyCipher } = loadTs('src/core/secrets.ts');
    const { createAlertOutbox, makePushKeys, takeAlertMessage } = loadTs('src/main/phone/alerts.ts');
    const { createCommandGate } = loadTs('src/main/phone/commands.ts');
    const { sendNotification } = await import('web-push');
    // With --push-to, every push goes to a stand-in on this computer (push.cjs) instead of Apple or Google.
    const send = o.pushTo ? require('./push.cjs').toStandIn(o.pushTo, sendNotification) : sendNotification;

    // The app seals with the system's key store. Nothing here outlives the run, so neither does this key.
    const key = crypto.randomBytes(32);
    const officeId = crypto.randomBytes(16).toString('base64url');
    const text = textOf(o.lang);
    const log = (line) => process.stderr.write(`${line}\n`);

    const files = appFiles(temp);
    // The relay lets in one app's origin, and the app's policy names one relay, so the app's port is taken first.
    app = http.createServer(serveApp(files, () => appHeaders(files, relay.relayOrigin)));
    const appOrigin = await listen(app, o.appPort);
    relay = await startStandinRelay({ host: HOST, port: o.relayPort, allowedPwaOrigin: appOrigin });

    office = await createOffice({ home: path.join(temp, 'office'), lang: o.lang });

    /** Note what's new and send what's due, as the app does every second. */
    let alerts = async () => {};
    const everySecond = setInterval(() => {
      if (serving) {
        client.tick();
        sessions.tick();
      }
      void alerts().catch(() => log('[phone] the alerts failed'));
    }, 1000);
    everySecond.unref();

    /** A run of the app: it has a run ID of its own, and reads the phones and the registration again. */
    function newRun() {
      const phones = createDeviceStore({ dir: phoneDir, cipher: () => createKeyCipher(key), log, remoteApprovals: true });
      const madeRun = crypto.randomBytes(16).toString('base64url');
      const made = createSessions({
        store: phones, office: () => officeId, run: madeRun, origin: () => appOrigin, lang: () => o.lang, log,
        snapshotFor: (s, can) => office.view.snapshotFor(s.device, can)
      });
      const madeClient = createRelayClient({ store: phones, sessions: made, log });
      if (o.autoPair) {
        madeClient.onPairing(() => setImmediate(() => {
          const waiting = phones.waiting();
          if (waiting) phones.confirm(waiting.request, 'Phone');
        }));
      }
      if (phones.state() === 'ready' && !phones.keys().push) phones.setKeys({ ...phones.keys(), push: makePushKeys() });
      const outbox = createAlertOutbox({
        dir: phoneDir, store: phones, send, text, log, lang: () => o.lang,
        needs: () => office.now().needs, people: () => office.now().people, jobs: () => office.jobs(),
        approvals: () => office.approvals.list(),
        front: (device) => made.list().some((s) => s.device === device && s.front()),
        origin: () => appOrigin
      });
      // A new run of the gate on the same file, as after the app starts again.
      gate?.close();
      const taken = createCommandGate({
        file: path.join(phoneDir, 'commands.jsonl'), log, remoteApprovals: true, officeId: () => officeId,
        office: { ...office.act(), canStop: (engine) => office.view.features()[engine]?.stop.state === 'available' },
        phone: (id) => phones.get(id),
        send: (device, m) => made.list().find((s) => s.device === device)?.send(m),
        at: (stage) => {
          if (stage === haltStage) {
            haltStage = null;
            void halt('quit');
            return new Promise(() => {});
          }
          if (stage !== delayed?.stage) return undefined;
          const { ms } = delayed;
          delayed = null;
          return new Promise((resolve) => setTimeout(resolve, ms));
        }
      });
      gate = taken;
      office.followSent((mail) => taken.sentBy(mail));
      phones.onChange((e) => {
        if (e.what !== 'removed') return;
        outbox.dropDevice(e.id);
        taken.dropDevice(e.id);
      });
      made.onMessage((s, m) => {
        if (m.t === 'alerts' || m.t === 'opened') takeAlertMessage({ store: phones, outbox, log }, s, m);
        else if (m.t === 'command') void taken.take(s, m).then(() => office.publish());
        else taken.ask(s, m.ids);
      });
      // Nobody is at this computer's desk, so nothing waits for them to leave.
      alerts = async () => {
        if (!serving) return;
        outbox.check();
        await outbox.tick(Date.now());
      };
      detach?.();
      detach = made.attach();
      store = phones;
      sessions = made;
      client = madeClient;
      run = madeRun;
    }

    function follow() {
      office.view.onChange((changesFor) => {
        for (const s of sessions.list()) {
          for (const { n, change } of changesFor(s.device, s.can())) s.send({ t: 'update', n, change });
        }
      });
    }

    async function start() {
      if (!store.keys().relay) {
        const registered = await client.register({ relayOrigin: relay.relayOrigin, pwaOrigin: appOrigin });
        if (!registered.ok) throw new Refused(`could not register with the relay (${registered.error})`);
      }
      await client.start();
      for (const end = Date.now() + CONNECT_MS; client.status() !== 'connected'; await wait(10)) {
        if (Date.now() >= end) throw new Refused(`could not connect to the relay (${client.status()})`);
      }
      serving = true;
    }

    async function halt(why) {
      speak();
      serving = false;
      await client.stop(why);
    }

    /** What the desktop shows as a QR code. */
    async function invite() {
      const made = await client.createInvitation(o.lang);
      if (!made.ok) throw new Refused(`no invitation (${made.error})`);
      return { pairingUrl: made.url, until: made.until };
    }

    const must = (got, why) => {
      if (!got) throw new Refused(why);
      return got;
    };

    function stateNow() {
      const connected = sessions.list();
      const holds = (id, can) => office.mirror.snapshotFor(id, can).snapshot;
      return {
        relay: client.status(),
        run,
        waiting: store.waiting(),
        snapshot: holds('state', []),
        commands: gate.record(),
        replies: office.approvals.replies(),
        phones: store.list().map(({ id, name, can }) => {
          const session = connected.find((s) => s.device === id);
          return { id, name, can, connected: !!session, front: session?.front() ?? false, snapshot: holds(id, can) };
        })
      };
    }

    const COMMANDS = {
      invite: () => {
        must(serving, 'the app is not running');
        return invite();
      },
      confirm: ({ name = 'Phone' }) => {
        const waiting = must(store.waiting(), 'no phone is waiting');
        return { device: must(store.confirm(waiting.request, String(name)), 'the phone could not be saved').id };
      },
      remove: ({ device }) => { must(device === undefined ? store.removeAll() : store.remove(device), 'not removed'); },
      permit: ({ device, can }) => {
        if (!Array.isArray(can)) throw new Refused('"can" is a list of permissions', 400);
        const ids = device === undefined ? store.list().map((d) => d.id) : [device];
        must(ids.length && ids.every((id) => store.permit(id, can)), 'not permitted');
      },
      drop: () => { for (const role of ['phone', 'pair']) relay.forceClose(role); },
      silence: ({ ms = SILENCE_MS }) => {
        if (!(ms > 0 && ms <= 600_000)) throw new Refused('"ms" is from 1 to 600000', 400);
        quiet(ms);
      },
      sleep: () => halt('sleep'),
      wake: async () => { if (!serving) await start(); },
      quit: () => halt('quit'),
      restart: async () => {
        await halt('quit');
        office.restart();
        follow();
        newRun();
        await start();
      },
      question: () => office.question(),
      'answer-at-desk': ({ taskId }) => must(office.answerAtDesk(taskId), 'no such open question'),
      deliver: ({ job }) => must(office.deliver(job), 'no such open job'),
      fail: ({ job }) => must(office.fail(job), 'no such open job'),
      'cut-off': () => office.cutOff(),
      step: ({ agent = 'pig' }) => must(office.step(agent), 'no such agent'),
      'go-on-problem': () => { office.goOnProblem(); },
      delay: ({ stage, ms = 2000 }) => {
        if (!STAGES.includes(stage) || !(ms > 0 && ms <= 600_000)) throw new Refused('"stage" is one of the gate\'s seven, "ms" from 1 to 600000', 400);
        delayed = { stage, ms };
      },
      'halt-at': ({ stage }) => {
        if (!STAGES.includes(stage)) throw new Refused('"stage" is one of the gate\'s seven', 400);
        haltStage = stage;
      },
      /** Something of this kind happens, and the phones that asked are told. */
      alert: async ({ kind = 'decision' }) => {
        const happens = { decision: () => office.question(), failure: () => office.fail(), delivery: () => office.deliver() };
        if (!Object.hasOwn(happens, kind)) throw new Refused('"kind" is decision, failure or delivery', 400);
        must(serving, 'the app is not running');
        must(store.list().some((d) => d.alerts.subscription && d.alerts.kinds.includes(kind)), `no phone has ${kind} alerts on`);
        // What was there before the alerts came on is noted first, so it stays quiet.
        await alerts();
        const done = must(happens[kind](), 'nothing could happen');
        await alerts();
        return done;
      },
      approval: (body) => {
        const held = office.approvals.ask(body);
        office.publish();
        return { held: !!held, ...(held ? { id: held.id } : {}) };
      },
      change: ({ id, input }) => ({ id: must(office.approvals.change(id, input), 'no such request is held') }),
      withdraw: ({ id }) => ({ id: must(office.approvals.withdraw(id), 'no such request is held') }),
      'time-out': ({ id }) => ({ id: must(office.approvals.timeOut(id), 'no such request is held') }),
      back: () => office.approvals.back(),
      settle: ({ how = 'applied' }) => {
        if (!['applied', 'desk', 'unconfirmed'].includes(how)) throw new Refused('"how" is applied, desk or unconfirmed', 400);
        return { id: must(office.approvals.settle(how), 'no answer is waiting to turn out') };
      },
      state: stateNow
    };

    let turn = Promise.resolve();
    /** One at a time, so a restart is over before the next one runs. */
    function command(body) {
      const next = turn.then(() => {
        if (!Object.hasOwn(COMMANDS, body.do)) throw new Refused('no such command', 400);
        return COMMANDS[body.do](body);
      });
      turn = next.catch(() => {});
      return next;
    }

    async function handle(req, res) {
      const reply = (status, body) => {
        res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(body));
      };
      // A browser sends an Origin with every POST from a page, so no web page can drive this.
      if (req.headers.origin !== undefined) return reply(403, { error: 'not from a web page' });
      if (req.method !== 'POST') return reply(405, { error: 'POST a command' });
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > BODY_MAX) return req.destroy();
      }
      let body;
      try { body = JSON.parse(raw); } catch { /* refused below */ }
      if (typeof body?.do !== 'string') return reply(400, { error: 'send JSON with "do"' });
      try {
        reply(200, { ok: true, ...(await command(body)) });
      } catch (e) {
        if (!(e instanceof Refused)) console.error(e);
        reply(e.status ?? 500, { ok: false, error: e.message });
      }
    }

    follow();
    newRun();
    await start();
    control = http.createServer((req, res) => { handle(req, res).catch(() => res.destroy()); });
    const controlOrigin = await listen(control, o.control);
    process.stdout.write(`${JSON.stringify({
      ...(await invite()), appOrigin, relayOrigin: relay.relayOrigin, control: `${controlOrigin}/`, stop: { pid: process.pid, signal: 'SIGTERM' }
    })}\n`);
  } catch (e) {
    console.error(`phone fixture: ${e.message}`);
    stop(1);
  }
}

main().catch((e) => {
  console.error(`phone fixture: ${e.message}`);
  process.exit(1);
});
