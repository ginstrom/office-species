#!/usr/bin/env node
'use strict';
// THE PHONE FIXTURE (phone-08, contract P12): the real phone server, pairing, view and protocol around a made-up
// office (office.cjs). See README.md. It needs no Electron, no agent and no model.

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { WebSocketServer } = require('ws');
const loadTs = require('../../test/load-ts.cjs');

const ROOT = path.resolve(__dirname, '../..');
const USAGE = 'node tools/phone-fixture/serve.cjs --address <ip> [--bind <ip>] [--port 47820] [--control 47900] ' +
  '[--state <folder>] [--lang ja|en] [--vpn] [--auto-pair] [--push-to <url>]';
const CONTROL_PORT = 47900;
const SILENCE_MS = 35_000;
const BODY_MAX = 65536;
/** The gate's seven points, which `delay` and `halt-at` name. */
const STAGES = ['known', 'check', 'target', 'save', 'ack', 'run', 'outcome'];

// Standard output is for the one line that says it's ready.
console.log = console.error;

// ── Dropping and silencing connections ──────────────────────────────────────
// The server has no way to do either, so the sockets are held on to as it makes them.

const links = new Set();
let silence = null;

const upgrade = WebSocketServer.prototype.handleUpgrade;
WebSocketServer.prototype.handleUpgrade = function (req, socket, head, cb) {
  upgrade.call(this, req, socket, head, (ws, ...rest) => {
    const link = { ws, held: [], send: ws.send.bind(ws) };
    ws.send = (data) => (silence ? link.held.push(data) : link.send(data));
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
    for (const data of link.held.splice(0)) if (link.ws.readyState === link.ws.OPEN) link.send(data);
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
      address: { type: 'string' }, bind: { type: 'string' }, port: { type: 'string' }, control: { type: 'string' },
      state: { type: 'string' }, lang: { type: 'string', default: 'ja' }, vpn: { type: 'boolean', default: false },
      'auto-pair': { type: 'boolean', default: false }, 'push-to': { type: 'string' }
    }
  });
  const { canServeOn } = loadTs('src/main/phone/addresses.ts');
  const port = (name) => {
    if (values[name] === undefined) return undefined;
    const n = Number(values[name]);
    if (!/^\d+$/.test(values[name]) || n > 65535) throw new Error(`--${name} is not a port`);
    return n;
  };
  if (!values.address) throw new Error(`--address is needed.\n${USAGE}`);
  const bind = values.bind ?? values.address;
  for (const address of [values.address, bind]) {
    if (!canServeOn(address)) throw new Error(`refused the address ${address}: only one private or loopback address can be served`);
  }
  if (values.lang !== 'ja' && values.lang !== 'en') throw new Error('--lang is ja or en');
  return {
    address: values.address, bind, port: port('port'), control: port('control') ?? CONTROL_PORT, lang: values.lang,
    vpn: values.vpn, autoPair: values['auto-pair'], pushTo: values['push-to'], state: values.state && path.resolve(values.state)
  };
}

/** What the file holds, made first if it isn't there. */
function kept(file, make) {
  if (!fs.existsSync(file)) fs.writeFileSync(file, make(), { mode: 0o600 });
  return fs.readFileSync(file);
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

async function main() {
  const o = options();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-fixture-office-'));
  const state = o.state ?? path.join(temp, 'state');
  fs.mkdirSync(state, { recursive: true, mode: 0o700 });
  // The hive reads and writes under the home folder. It gets one of its own.
  const home = path.join(temp, 'home');
  fs.mkdirSync(home);
  process.env.HOME = home;
  process.env.USERPROFILE = home;

  let office = null;
  let server = null;
  let store = null;
  let gate = null;
  /** What the next command does before a stage. */
  let delayed = null;
  let haltStage = null;
  let control = null;
  let port = o.port;
  let setupUrl = null;
  /** Is the app running? `sleep` and `quit` stop it. */
  let serving = false;
  let stopping = null;

  const stop = (code) => {
    stopping ??= (async () => {
      try {
        speak();
        control?.close();
        control?.closeAllConnections();
        await server?.stop('quit');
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
    const { createPhoneServer } = loadTs('src/main/phone/server.ts');
    const { createDeviceStore } = loadTs('src/main/phone/devices.ts');
    const { createKeyCipher } = loadTs('src/core/secrets.ts');
    const { createAlertOutbox, makePushKeys, takeAlertMessage } = loadTs('src/main/phone/alerts.ts');
    const { createCommandGate } = loadTs('src/main/phone/commands.ts');
    const { sendNotification } = await import('web-push');
    // With --push-to, every push goes to a stand-in on this computer (push.cjs) instead of Apple or Google.
    const send = o.pushTo ? require('./push.cjs').toStandIn(o.pushTo, sendNotification) : sendNotification;

    // FOR A FIXTURE ONLY: the key that seals the phones and the certificate is a plain file beside them, which
    // protects nothing. The app seals with the system's key store.
    const key = kept(path.join(state, 'fixture.key'), () => crypto.randomBytes(32));
    const officeId = kept(path.join(state, 'office-id'), () => crypto.randomBytes(16).toString('base64url')).toString();
    const files = appFiles(temp);
    const text = textOf(o.lang);
    const rootFile = path.join(state, 'office-root.cer');
    const log = (line) => process.stderr.write(`${line}\n`);
    const newStore = () => createDeviceStore({ dir: path.join(state, 'phone'), cipher: () => createKeyCipher(key), log, remoteApprovals: true });

    office = await createOffice({ home: path.join(temp, 'office'), lang: o.lang });

    /** Note what's new and send what's due, as the app does every second. */
    let alerts = async () => {};
    const everySecond = setInterval(() => { void alerts().catch(() => log('[phone] the alerts failed')); }, 1000);
    everySecond.unref();

    /** A run of the app's server: it has a run ID of its own. */
    function newServer() {
      const phones = newStore();
      const made = createPhoneServer({
        store: phones, office: () => officeId, files, lang: () => o.lang, text, log,
        snapshotFor: (s) => office.view.snapshotFor(s.device, s.can()),
        // Stands for --vpn: the server offers the setup page only for a tunnel's address.
        interfaces: () => ({ [o.vpn ? 'utun9' : 'en9']: [{ address: o.bind }] })
      });
      if (o.autoPair) {
        made.onPairing(() => setImmediate(() => {
          const waiting = phones.waiting();
          if (waiting) phones.confirm(waiting.request, 'Phone');
        }));
      }
      if (phones.state() === 'ready' && !phones.keys().push) phones.setKeys({ ...phones.keys(), push: makePushKeys() });
      const outbox = createAlertOutbox({
        dir: path.join(state, 'phone'), store: phones, send, text, log, lang: () => o.lang,
        needs: () => office.now().needs, people: () => office.now().people, jobs: () => office.jobs(),
        approvals: () => office.approvals.list(),
        front: (device) => made.sessions().some((s) => s.device === device && s.front()),
        origin: () => made.status().url
      });
      // A new run of the gate on the same file, as after the app starts again.
      gate?.close();
      const taken = createCommandGate({
        file: path.join(state, 'phone', 'commands.jsonl'), log, remoteApprovals: true,
        office: { ...office.act(), canStop: (engine) => office.view.features()[engine]?.stop.state === 'available' },
        phone: (id) => phones.get(id),
        send: (device, m) => made.sessions().find((s) => s.device === device)?.send(m),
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
      store = phones;
      server = made;
    }

    function follow() {
      office.view.onChange((changesFor) => {
        for (const s of server.sessions()) {
          for (const { n, change } of changesFor(s.device, s.can())) s.send({ t: 'update', n, change });
        }
      });
    }

    async function start() {
      const started = await server.start({ address: o.address, bind: o.bind, port });
      if ('error' in started) throw new Refused(`could not listen on the address ${o.bind} (${started.error})`);
      port = started.port;
      serving = true;
      fs.writeFileSync(rootFile, Buffer.from(store.keys().chain.root, 'base64'));
      setupUrl = (await server.setup(o.vpn))?.url ?? null;
    }

    async function halt(why) {
      speak();
      serving = false;
      setupUrl = null;
      await server.stop(why);
    }

    const must = (got, why) => {
      if (!got) throw new Refused(why);
      return got;
    };

    function stateNow() {
      const connected = server.sessions();
      const holds = (id, can) => office.mirror.snapshotFor(id, can).snapshot;
      return {
        url: server.status().url ?? null,
        setupUrl,
        server: server.status().state,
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
      code: () => store.newCode(),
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
      drop: () => { for (const link of links) link.ws.terminate(); },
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
        newServer();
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
    newServer();
    await start();
    control = http.createServer((req, res) => { handle(req, res).catch(() => res.destroy()); });
    await new Promise((resolve, reject) => {
      control.once('error', reject);
      control.listen({ host: '127.0.0.1', port: o.control }, resolve);
    });
    process.stdout.write(`${JSON.stringify({
      url: server.status().url, setupUrl, rootFile, code: store.newCode().code, control: `http://127.0.0.1:${control.address().port}/`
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
