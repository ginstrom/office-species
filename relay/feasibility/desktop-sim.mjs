import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import QRCode from 'qrcode';
import WebSocket from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');
const require = createRequire(import.meta.url);
const loadTs = require(path.join(repoRoot, 'test', 'load-ts.cjs'));

const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');
const noise = loadTs('src/shared/phone/noise.ts');
const relayProto = loadTs('src/shared/phone/relayProtocol.ts');

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

function computeJitteredBackoffMs(attempt, randomFn = Math.random) {
  const min = PHONE_LIMITS.relayBackoffMinMs;
  const max = PHONE_LIMITS.relayBackoffMaxMs;
  const safeAttempt = Math.max(0, Math.min(10, Math.floor(attempt)));
  const exp = Math.min(max, min * Math.pow(2, safeAttempt));
  const r = Math.min(1, Math.max(0, randomFn()));
  const jittered = Math.round(exp * (0.5 + 0.5 * r));
  return Math.min(max, Math.max(min, jittered));
}

function toWsOrigin(httpOrigin) {
  const url = new URL(httpOrigin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.origin;
}

function toUint8Array(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return new Uint8Array(Buffer.from(data));
}

export class DesktopSim {
  constructor(opts) {
    this.relayOrigin = new URL(opts.relayOrigin).origin;
    this.pwaOrigin = new URL(opts.pwaOrigin).origin;
    this.allowInsecureLocalhost = Boolean(opts.allowInsecureLocalhost);
    this.inviteCode = opts.inviteCode ?? null;
    this.routeId = opts.routeId ?? null;
    this.desktopToken = opts.desktopToken ?? null;
    this.lang = opts.lang ?? 'en';
    this.statePath = opts.statePath ?? null;
    this.randomFn = opts.randomFn ?? Math.random;
    this.onLog = opts.onLog ?? ((line) => console.log(line));
    this.onQrUrl = opts.onQrUrl ?? null;

    this.desktopKeys = null;
    this.pairingSecret = null;
    this.pairedChannels = new Map(); // channelId -> { publicKey: Uint8Array }
    this.channelConnections = new Map(); // channelId -> its current connection number
    this.channelHandshakes = new Map(); // channelId -> NoiseHandshake
    this.channelSessions = new Map(); // channelId -> NoiseSession
    this.channelCodes = new Map(); // channelId -> string
    this.pairHandshake = null;
    this.lastPairingVerificationCode = null;

    this.ws = null;
    this.desktopTicket = null;
    this.closed = false;
    this.reconnectAttempt = 0;
    this.reconnectTimer = null;
    this.probeSeq = 0;
    this.pendingPings = [];

    if (this.statePath && existsSync(this.statePath)) {
      this.loadStateFile();
    }
  }

  log(msg) {
    this.onLog(`[desktop-sim] ${msg}`);
  }

  loadStateFile() {
    const raw = JSON.parse(readFileSync(this.statePath, 'utf8'));
    if (!this.routeId && typeof raw.routeId === 'string') this.routeId = raw.routeId;
    if (!this.desktopToken && typeof raw.desktopToken === 'string') this.desktopToken = raw.desktopToken;
    if (typeof raw.desktopPublicKeyB64u === 'string' && typeof raw.desktopSecretKeyB64u === 'string') {
      const publicKey = relayProto.decodeBase64UrlExact(raw.desktopPublicKeyB64u, 32);
      const secretKey = relayProto.decodeBase64UrlExact(raw.desktopSecretKeyB64u, 32);
      if (publicKey && secretKey) {
        this.desktopKeys = { publicKey, secretKey };
      }
    }
    if (Array.isArray(raw.channels)) {
      for (const entry of raw.channels) {
        if (typeof entry?.channelId === 'string' && typeof entry?.publicKeyB64u === 'string') {
          const publicKey = relayProto.decodeBase64UrlExact(entry.publicKeyB64u, 32);
          if (publicKey) this.pairedChannels.set(entry.channelId, { publicKey });
        }
      }
    }
  }

  saveStateFile() {
    if (!this.statePath || !this.routeId || !this.desktopToken || !this.desktopKeys) return;
    const channels = [];
    for (const [channelId, info] of this.pairedChannels.entries()) {
      channels.push({
        channelId,
        publicKeyB64u: relayProto.encodeBase64Url(info.publicKey)
      });
    }
    const payload = {
      routeId: this.routeId,
      desktopToken: this.desktopToken,
      desktopPublicKeyB64u: relayProto.encodeBase64Url(this.desktopKeys.publicKey),
      desktopSecretKeyB64u: relayProto.encodeBase64Url(this.desktopKeys.secretKey),
      channels
    };
    writeFileSync(this.statePath, JSON.stringify(payload, null, 2), { mode: 0o600 });
  }

  async ensureInitialized() {
    await noise.readyNoise();
    if (!this.desktopKeys) {
      this.desktopKeys = noise.generateStaticKeyPair();
    }
  }

  async register() {
    await this.ensureInitialized();
    if (this.routeId && this.desktopToken) {
      this.saveStateFile();
      return { routeId: this.routeId, desktopToken: this.desktopToken, expiresAt: Date.now() + 86400_000 };
    }
    if (!this.inviteCode) {
      throw new Error('Either --invite or --route + --token is required');
    }
    const res = await fetch(`${this.relayOrigin}/v1/register`, {
      method: 'POST',
      headers: {
        'X-Invite-Code': this.inviteCode
      }
    });
    if (!res.ok) {
      throw new Error(`Registration failed (${res.status})`);
    }
    const json = await res.json();
    this.routeId = json.routeId;
    this.desktopToken = json.desktopToken;
    this.saveStateFile();
    this.log('Registered installation with relay');
    return json;
  }

  async mintTicket(role, channelId) {
    if (!this.routeId || !this.desktopToken) {
      throw new Error('Not registered');
    }
    const res = await fetch(`${this.relayOrigin}/v1/tickets`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.desktopToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        routeId: this.routeId,
        role,
        ...(channelId ? { channelId } : {})
      })
    });
    if (!res.ok) {
      throw new Error(`Mint ${role} ticket failed (${res.status})`);
    }
    return res.json();
  }

  async createPairingInvitation() {
    await this.ensureInitialized();
    if (!this.routeId || !this.desktopToken) {
      throw new Error('Must register before creating pairing invitation');
    }
    const pairTicket = await this.mintTicket('pair');
    this.pairingSecret = noise.generatePairingSecret();

    const qrUrl = relayProto.encodeRelayInvitation(
      {
        origin: this.pwaOrigin,
        version: relayProto.RELAY_PROTOCOL_VERSION,
        routeId: this.routeId,
        pairingTicket: pairTicket.ticket,
        desktopPublicKey: this.desktopKeys.publicKey,
        pairingSecret: this.pairingSecret,
        lang: this.lang
      },
      { allowInsecureLocalhost: this.allowInsecureLocalhost }
    );

    this.log('Minted pairing invitation');
    this.onQrUrl?.(qrUrl);
    return { qrUrl, expiresAt: pairTicket.expiresAt };
  }

  async connect() {
    await this.ensureInitialized();
    if (!this.routeId || !this.desktopToken) {
      throw new Error('Must register before connecting');
    }
    this.closed = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (!this.desktopTicket || this.desktopTicket.expiresAt - Date.now() < 10_000) {
      this.desktopTicket = await this.mintTicket('desktop');
    }

    const wsUrl = `${toWsOrigin(this.relayOrigin)}/v1/ws/desktop?route=${encodeURIComponent(this.routeId)}`;
    const ws = new WebSocket(wsUrl, {
      headers: {
        Authorization: `Bearer ${this.desktopTicket.ticket}`
      }
    });
    this.ws = ws;

    return new Promise((resolve, reject) => {
      let opened = false;
      const timer = setTimeout(() => {
        if (!opened) {
          try {
            ws.close(1000, 'connect timeout');
          } catch {
            // ignore
          }
          reject(new Error('Desktop WebSocket connect timed out'));
        }
      }, 15_000);

      ws.on('open', () => {
        if (this.ws !== ws) return;
        opened = true;
        clearTimeout(timer);
        this.reconnectAttempt = 0;
        this.log('Desktop WebSocket connected');
        resolve();
      });

      ws.on('message', (raw, isBinary) => {
        if (this.ws !== ws) return;
        if (!isBinary) {
          const text = raw.toString('utf8');
          if (text === relayProto.RELAY_HEARTBEAT_PONG) {
            const pending = this.pendingPings.shift();
            if (pending) {
              clearTimeout(pending.timer);
              const rttMs = Math.max(0, Math.round((performance.now() - pending.sentAtPerf) * 10) / 10);
              this.log(`Edge pong received (rtt=${rttMs}ms)`);
              pending.resolve({ rttMs });
            }
          }
          return;
        }
        void this.handleOuterFrame(toUint8Array(raw));
      });

      ws.on('close', (code) => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.clearActiveSessions('Desktop socket closed');
        if (!opened) {
          clearTimeout(timer);
          reject(new Error(`Desktop WebSocket closed before open (${code})`));
          return;
        }
        this.log(`Desktop WebSocket disconnected (code=${code})`);
        if (!this.closed) {
          this.scheduleReconnect();
        }
      });

      ws.on('error', (err) => {
        if (this.ws !== ws) return;
        this.log(`Desktop WebSocket error: ${err.message}`);
      });
    });
  }

  scheduleReconnect() {
    if (this.closed || this.reconnectTimer) return;
    const delayMs = computeJitteredBackoffMs(this.reconnectAttempt, this.randomFn);
    this.reconnectAttempt += 1;
    this.log(`Scheduling desktop reconnect attempt ${this.reconnectAttempt} in ${delayMs}ms`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.closed) return;
      this.desktopTicket = null;
      void this.connect().catch(() => {
        if (!this.closed) {
          this.scheduleReconnect();
        }
      });
    }, delayMs);
  }

  sendOuterFrame(frame) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    const connection = frame.connection ?? this.channelConnections.get(frame.channelId);
    if (connection === undefined) return false;
    this.ws.send(relayProto.encodeRelayFrame({ ...frame, connection }));
    return true;
  }

  async handleOuterFrame(bytes) {
    const frame = relayProto.decodeRelayFrame(bytes);
    if (!frame) return;
    if (frame.kind === 'open') this.channelConnections.set(frame.channelId, frame.connection);
    else if (this.channelConnections.get(frame.channelId) !== frame.connection) return;

    if (frame.channelId === relayProto.PAIR_CHANNEL_ID) {
      await this.handlePairFrame(frame);
      return;
    }

    await this.handlePhoneChannelFrame(frame);
  }

  async handlePairFrame(frame) {
    if (frame.kind === 'open') {
      if (this.pairHandshake) {
        this.pairHandshake.destroy();
        this.pairHandshake = null;
      }
      if (!this.pairingSecret) {
        this.sendOuterFrame({ channelId: relayProto.PAIR_CHANNEL_ID, kind: 'close' });
        return;
      }
      this.pairHandshake = noise.createPairingHandshake({
        role: 'desktop',
        protocolVersion: relayProto.RELAY_PROTOCOL_VERSION,
        routeId: this.routeId,
        localStatic: this.desktopKeys,
        pairingSecret: this.pairingSecret
      });
      this.log('Pairing slot opened');
      return;
    }

    if (frame.kind === 'close' || frame.kind === 'error') {
      if (this.pairHandshake) {
        this.pairHandshake.destroy();
        this.pairHandshake = null;
      }
      return;
    }

    if (frame.kind === 'data' && frame.payload) {
      if (!this.pairHandshake) {
        if (!this.pairingSecret) {
          this.sendOuterFrame({ channelId: relayProto.PAIR_CHANNEL_ID, kind: 'close' });
          return;
        }
        this.pairHandshake = noise.createPairingHandshake({
          role: 'desktop',
          protocolVersion: relayProto.RELAY_PROTOCOL_VERSION,
          routeId: this.routeId,
          localStatic: this.desktopKeys,
          pairingSecret: this.pairingSecret
        });
      }

      const hs = this.pairHandshake;
      this.pairHandshake = null;
      let pairSession = null;
      try {
        const msg1Payload = hs.readMessage(frame.payload);
        if (msg1Payload.byteLength > 0) {
          const parsed = JSON.parse(textDecoder.decode(msg1Payload));
          if (parsed.protocolVersion !== undefined && parsed.protocolVersion !== relayProto.RELAY_PROTOCOL_VERSION) {
            throw new Error('Unsupported pairing protocol version');
          }
        }
        const msg2 = hs.writeMessage(new Uint8Array(0));
        this.sendOuterFrame({
          channelId: relayProto.PAIR_CHANNEL_ID,
          connection: frame.connection,
          kind: 'data',
          payload: msg2
        });

        pairSession = hs.split();
        const phonePub = pairSession.remoteStaticPublicKey;
        if (!phonePub) throw new Error('Missing remote static public key');
        if (!this.pairingSecret) throw new Error('Pairing invitation already consumed');
        // Consume pairing secret before async mintTicket so duplicate msg1 frames cannot mint two channels.
        this.pairingSecret = null;

        const code = pairSession.verificationCode();
        this.lastPairingVerificationCode = code;
        this.log(`Pairing verification code: ${code}`);

        const minted = await this.mintTicket('phone');
        this.pairedChannels.set(minted.channelId, { publicKey: new Uint8Array(phonePub) });
        this.saveStateFile();

        const pairedJson = textEncoder.encode(
          JSON.stringify({
            type: 'paired',
            channelId: minted.channelId,
            phoneTicket: minted.ticket,
            expiresAt: minted.expiresAt,
            renewalToken: minted.renewalToken,
            protocolVersion: relayProto.RELAY_PROTOCOL_VERSION
          })
        );
        const encryptedPaired = pairSession.encrypt(pairedJson);
        this.sendOuterFrame({
          channelId: relayProto.PAIR_CHANNEL_ID,
          connection: frame.connection,
          kind: 'data',
          payload: encryptedPaired
        });
        this.log('Issued encrypted phone channel credentials');
      } catch (err) {
        hs.destroy();
        this.log(`Pairing failed: ${err instanceof Error ? err.message : 'unknown error'}`);
        this.sendOuterFrame({ channelId: relayProto.PAIR_CHANNEL_ID, connection: frame.connection, kind: 'error' });
      } finally {
        pairSession?.destroy();
      }
    }
  }

  async handlePhoneChannelFrame(frame) {
    const channelId = frame.channelId;
    const known = this.pairedChannels.get(channelId);
    if (!known) {
      this.sendOuterFrame({ channelId, kind: 'close' });
      return;
    }

    if (frame.kind === 'open') {
      this.cleanupChannel(channelId);
      this.channelHandshakes.set(
        channelId,
        noise.createSessionHandshake({
          role: 'desktop',
          protocolVersion: relayProto.RELAY_PROTOCOL_VERSION,
          routeId: this.routeId,
          channelId,
          localStatic: this.desktopKeys,
          remoteStaticPublicKey: known.publicKey
        })
      );
      this.log('Phone channel opened; awaiting Noise KK message 1');
      return;
    }

    if (frame.kind === 'close' || frame.kind === 'error') {
      this.cleanupChannel(channelId);
      this.log('Phone channel closed');
      return;
    }

    if (frame.kind === 'data' && frame.payload) {
      let hs = this.channelHandshakes.get(channelId);
      const existingSession = this.channelSessions.get(channelId);

      if (!existingSession) {
        if (!hs) {
          hs = noise.createSessionHandshake({
            role: 'desktop',
            protocolVersion: relayProto.RELAY_PROTOCOL_VERSION,
            routeId: this.routeId,
            channelId,
            localStatic: this.desktopKeys,
            remoteStaticPublicKey: known.publicKey
          });
        } else {
          this.channelHandshakes.delete(channelId);
        }
        try {
          const helloBytes = hs.readMessage(frame.payload);
          if (helloBytes.byteLength > 0) {
            const hello = JSON.parse(textDecoder.decode(helloBytes));
            if (hello.protocolVersion !== undefined && hello.protocolVersion !== relayProto.RELAY_PROTOCOL_VERSION) {
              throw new Error('Incompatible phone protocol version');
            }
          }
          const welcomeBytes = textEncoder.encode(
            JSON.stringify({ type: 'welcome', protocolVersion: relayProto.RELAY_PROTOCOL_VERSION })
          );
          const msg2 = hs.writeMessage(welcomeBytes);
          this.sendOuterFrame({ channelId, kind: 'data', payload: msg2 });

          const session = hs.split();
          const code = session.verificationCode();
          this.channelSessions.set(channelId, session);
          this.channelCodes.set(channelId, code);
          this.log(`Noise KK session established (code=${code})`);
        } catch (err) {
          hs.destroy();
          this.log(`Noise KK handshake rejected: ${err instanceof Error ? err.message : 'unknown error'}`);
          this.sendOuterFrame({ channelId, kind: 'error' });
        }
        return;
      }

      let msg;
      try {
        const pt = existingSession.decrypt(frame.payload);
        msg = JSON.parse(textDecoder.decode(pt));
      } catch {
        this.cleanupChannel(channelId);
        this.log('Rejected invalid encrypted phone frame');
        this.sendOuterFrame({ channelId, kind: 'error' });
        return;
      }

      if (msg.type === 'echo') {
        const ack = textEncoder.encode(
          JSON.stringify({
            type: 'echo-ack',
            id: msg.id,
            seq: msg.seq,
            sentAt: msg.sentAt,
            serverAt: Date.now(),
            text: msg.text
          })
        );
        const ct = existingSession.encrypt(ack);
        this.sendOuterFrame({ channelId, kind: 'data', payload: ct });
        this.log(`Echoed encrypted frame (${ack.byteLength} bytes)`);
      } else if (msg.type === 'front') {
        this.log(`Phone visibility transition (visible=${Boolean(msg.visible)})`);
      }
    }
  }

  cleanupChannel(channelId) {
    const hs = this.channelHandshakes.get(channelId);
    if (hs) {
      hs.destroy();
      this.channelHandshakes.delete(channelId);
    }
    const sess = this.channelSessions.get(channelId);
    if (sess) {
      sess.destroy();
      this.channelSessions.delete(channelId);
    }
  }

  clearActiveSessions(reason) {
    if (this.pairHandshake) {
      this.pairHandshake.destroy();
      this.pairHandshake = null;
    }
    for (const channelId of Array.from(this.channelHandshakes.keys())) {
      this.cleanupChannel(channelId);
    }
    for (const channelId of Array.from(this.channelSessions.keys())) {
      this.cleanupChannel(channelId);
    }
    while (this.pendingPings.length > 0) {
      const p = this.pendingPings.shift();
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
  }

  getLastPairingVerificationCode() {
    return this.lastPairingVerificationCode;
  }

  getSessionVerificationCode(channelId) {
    return this.channelCodes.get(channelId) ?? null;
  }

  getStatusSummary() {
    return {
      wsReadyState: this.ws?.readyState ?? -1,
      pairedChannelCount: this.pairedChannels.size,
      activeSessionCount: this.channelSessions.size,
      reconnectAttempt: this.reconnectAttempt
    };
  }

  async sendEdgePing(timeoutMs = 5000) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('Desktop WebSocket not connected');
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.pendingPings.findIndex((p) => p.timer === timer);
        if (idx >= 0) this.pendingPings.splice(idx, 1);
        reject(new Error('Desktop edge ping timed out'));
      }, timeoutMs);
      this.pendingPings.push({ sentAtPerf: performance.now(), resolve, reject, timer });
      this.ws.send(relayProto.RELAY_HEARTBEAT_PING);
    });
  }

  async sendProbe(text = 'synthetic-probe') {
    this.probeSeq += 1;
    const seq = this.probeSeq;
    let sent = 0;
    const payload = textEncoder.encode(
      JSON.stringify({ type: 'probe', seq, sentAt: Date.now(), text })
    );
    for (const [channelId, session] of this.channelSessions.entries()) {
      const ct = session.encrypt(payload);
      if (this.sendOuterFrame({ channelId, kind: 'data', payload: ct })) {
        sent += 1;
      }
    }
    this.log(`Sent encrypted probe seq=${seq} to ${sent} active session(s)`);
    return sent;
  }

  async revokeChannel(channelId) {
    const res = await fetch(
      `${this.relayOrigin}/v1/channels/${encodeURIComponent(channelId)}/revoke?route=${encodeURIComponent(this.routeId)}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.desktopToken}` }
      }
    );
    this.pairedChannels.delete(channelId);
    this.cleanupChannel(channelId);
    this.saveStateFile();
    return res;
  }

  async resetInstallation() {
    const res = await fetch(`${this.relayOrigin}/v1/reset?route=${encodeURIComponent(this.routeId)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.desktopToken}` }
    });
    if (res.ok) {
      const json = await res.json();
      this.desktopToken = json.desktopToken;
      this.pairedChannels.clear();
      this.clearActiveSessions('Installation reset');
      this.saveStateFile();
    }
    return res;
  }

  async close() {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.clearActiveSessions('Desktop simulator closed');
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try {
        ws.close(1000, 'shutdown');
      } catch {
        // ignore
      }
    }
  }
}

async function printQrNotice(qrUrl) {
  console.log('\n========================================================================');
  console.log('[desktop-sim] PAIRING QR URL (CONTAINS PAIRING SECRET — DO NOT LOG OR SHARE):');
  console.log(qrUrl);
  try {
    const ascii = await QRCode.toString(qrUrl, { type: 'terminal', small: true });
    console.log(ascii);
  } catch {
    // terminal QR optional
  }
  console.log('========================================================================\n');
}

function printHelp() {
  console.log(`Usage: node relay/feasibility/desktop-sim.mjs [options]

Options:
  --relay <url>             Relay origin URL (default: https://relay-staging.officespecies.com)
  --pwa <url>               PWA origin URL (default: https://phone-staging.officespecies.com)
  --allow-insecure-localhost Allow http://127.0.0.1 or http://localhost PWA origin for local dev
  --invite <code>           Single-use beta invite code for POST /v1/register
  --route <routeId>         Existing routeId (skip registration if --token also given)
  --token <desktopToken>    Existing desktopToken
  --state <path>            Persist/load simulator state JSON (chmod 0600)
  --lang <code>             Language code in QR URL (default: en)
  --probe-interval <ms>     Optional periodic encrypted probe interval in ms (default: 0 = idle)
  --no-qr                   Do not mint/print a QR invitation on startup
  --help                    Show this help

Interactive commands:
  qr            Mint and print a fresh pairing QR URL
  send [text]   Send an encrypted probe frame to connected phones
  ping          Send an edge heartbeat ping
  status        Show non-secret connection status
  quit          Disconnect and exit`);
}

async function runCli() {
  const { values } = parseArgs({
    options: {
      relay: { type: 'string', default: 'https://relay-staging.officespecies.com' },
      pwa: { type: 'string', default: 'https://phone-staging.officespecies.com' },
      'allow-insecure-localhost': { type: 'boolean', default: false },
      invite: { type: 'string' },
      route: { type: 'string' },
      token: { type: 'string' },
      state: { type: 'string' },
      lang: { type: 'string', default: 'en' },
      'probe-interval': { type: 'string', default: '0' },
      'no-qr': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false }
    }
  });

  if (values.help) {
    printHelp();
    process.exit(0);
  }

  const sim = new DesktopSim({
    relayOrigin: values.relay,
    pwaOrigin: values.pwa,
    allowInsecureLocalhost: values['allow-insecure-localhost'],
    inviteCode: values.invite,
    routeId: values.route,
    desktopToken: values.token,
    statePath: values.state,
    lang: values.lang
  });

  await sim.register();
  await sim.connect();

  if (!values['no-qr']) {
    const { qrUrl } = await sim.createPairingInvitation();
    await printQrNotice(qrUrl);
  }

  const probeMs = Number(values['probe-interval']);
  let probeTimer = null;
  if (Number.isFinite(probeMs) && probeMs > 0) {
    probeTimer = setInterval(() => {
      void sim.sendProbe(`periodic-probe-${Date.now()}`);
    }, probeMs);
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  const shutdown = async () => {
    if (probeTimer) clearInterval(probeTimer);
    rl.close();
    await sim.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (trimmed === 'quit' || trimmed === 'exit') {
      void shutdown();
      return;
    }
    if (trimmed === 'qr') {
      void sim.createPairingInvitation().then(({ qrUrl }) => printQrNotice(qrUrl)).catch((err) => {
        console.error(`[desktop-sim] QR error: ${err.message}`);
      });
      return;
    }
    if (trimmed === 'ping') {
      void sim.sendEdgePing().catch((err) => console.error(`[desktop-sim] Ping error: ${err.message}`));
      return;
    }
    if (trimmed === 'status') {
      console.log(`[desktop-sim] status: ${JSON.stringify(sim.getStatusSummary())}`);
      return;
    }
    if (trimmed === 'send' || trimmed.startsWith('send ')) {
      const text = trimmed.length > 5 ? trimmed.slice(5) : 'manual-probe';
      void sim.sendProbe(text);
      return;
    }
    console.log('[desktop-sim] Commands: qr | send [text] | ping | status | quit');
  });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  runCli().catch((err) => {
    console.error(`[desktop-sim] Fatal: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
