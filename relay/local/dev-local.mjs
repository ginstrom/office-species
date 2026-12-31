import { existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import QRCode from 'qrcode';
import { DesktopSim } from '../feasibility/desktop-sim.mjs';
import { buildFeasibilityPwa } from '../feasibility/pwa/build.mjs';
import { startStandinRelay } from './standin.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const relayDir = path.resolve(__dirname, '..');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.ico': 'image/x-icon'
};

/** Parse Cloudflare Pages `_headers` rules for `/*` (or global) into a flat header map. */
export function parsePagesHeadersFile(headersPath) {
  if (!existsSync(headersPath)) return {};
  const content = readFileSync(headersPath, 'utf8');
  const headers = {};
  let active = false;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!rawLine.startsWith(' ') && !rawLine.startsWith('\t')) {
      active = line.trim() === '/*' || line.trim() === '/';
      continue;
    }
    if (!active) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    const val = line.slice(colon + 1).trim();
    if (key && val) headers[key] = val;
  }
  return headers;
}

export function formatEmulatorCommands({ relayPort, pwaPort, qrUrl }) {
  const iosCommand = `xcrun simctl openurl office-species-ios '${qrUrl}'`;
  const androidCommand =
    `adb reverse tcp:${relayPort} tcp:${relayPort} && ` +
    `adb reverse tcp:${pwaPort} tcp:${pwaPort} && ` +
    `adb shell am start -a android.intent.action.VIEW -d '${qrUrl}'`;
  return { iosCommand, androidCommand };
}

function startStaticPwaServer({ host, port, pwaDir }) {
  const resolvedRoot = path.resolve(pwaDir);
  let cspHeaders = parsePagesHeadersFile(path.join(resolvedRoot, '_headers'));

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    let relPath;
    try {
      relPath = decodeURIComponent(reqUrl.pathname);
    } catch {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }
    if (relPath === '/') relPath = '/index.html';
    const candidate = path.resolve(resolvedRoot, `.${relPath}`);
    if (candidate !== resolvedRoot && !candidate.startsWith(resolvedRoot + path.sep)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    if (path.basename(candidate) === '_headers' || !existsSync(candidate) || !statSync(candidate).isFile()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(candidate).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
    const body = readFileSync(candidate);
    res.writeHead(200, {
      ...cspHeaders,
      'Content-Type': contentType,
      'Content-Length': body.byteLength,
      'Cache-Control': 'no-store'
    });
    res.end(body);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      resolve({
        server,
        port: actualPort,
        origin: `http://${host}:${actualPort}`,
        reloadHeaders() {
          cspHeaders = parsePagesHeadersFile(path.join(resolvedRoot, '_headers'));
        },
        async close() {
          await new Promise((done) => server.close(() => done()));
        }
      });
    });
  });
}

async function printBanner({ relayOrigin, pwaOrigin, relayPort, pwaPort, qrUrl, pwaDir }) {
  const { iosCommand, androidCommand } = formatEmulatorCommands({ relayPort, pwaPort, qrUrl });
  console.log('\n========================================================================');
  console.log(`[dev:local] Stand-in relay: ${relayOrigin}`);
  console.log(`[dev:local] Static PWA:     ${pwaOrigin} (serving ${pwaDir})`);
  console.log('[dev:local] Invitation URL (local emulator dev only):');
  console.log(qrUrl);
  try {
    console.log(await QRCode.toString(qrUrl, { type: 'terminal', small: true }));
  } catch {
    // optional terminal QR
  }
  console.log('[dev:local] iOS Simulator (office-species-ios):');
  console.log(`  ${iosCommand}`);
  console.log('[dev:local] Android Emulator (office-species-android):');
  console.log(`  ${androidCommand}`);
  console.log('========================================================================\n');
}

export async function startLocalDev(options = {}) {
  const host = '127.0.0.1';
  const requestedRelayPort = options.relayPort ?? 8787;
  const requestedPwaPort = options.pwaPort ?? 8788;
  const inviteCode = options.inviteCode ?? 'local-dev-invite';
  const lang = options.lang ?? 'en';
  const quiet = Boolean(options.quiet);

  let pwaDir = options.pwaDir ? path.resolve(options.pwaDir) : path.join(relayDir, 'feasibility', 'pwa', 'dist');
  const pwaServer = await startStaticPwaServer({
    host,
    port: requestedPwaPort,
    pwaDir
  });
  const pwaOrigin = pwaServer.origin;

  const relay = await startStandinRelay({
    host,
    port: requestedRelayPort,
    allowedPwaOrigin: pwaOrigin,
    inviteCodes: inviteCode ? [inviteCode] : undefined,
    onLog: quiet ? null : (line) => console.log(`[standin] ${line}`)
  });

  if (!options.pwaDir) {
    const built = await buildFeasibilityPwa({
      outDir: pwaDir,
      relayOrigin: relay.relayOrigin
    });
    pwaDir = built.outDir;
    pwaServer.reloadHeaders();
  }

  const sim = new DesktopSim({
    relayOrigin: relay.relayOrigin,
    pwaOrigin,
    allowInsecureLocalhost: true,
    inviteCode,
    lang,
    onLog: quiet ? () => {} : (line) => console.log(line)
  });

  await sim.register();
  await sim.connect();
  const { qrUrl } = await sim.createPairingInvitation();

  if (!quiet) {
    await printBanner({
      relayOrigin: relay.relayOrigin,
      pwaOrigin,
      relayPort: relay.port,
      pwaPort: pwaServer.port,
      qrUrl,
      pwaDir
    });
  }

  return {
    relay,
    pwaServer,
    sim,
    relayOrigin: relay.relayOrigin,
    pwaOrigin,
    qrUrl,
    async close() {
      await sim.close();
      await pwaServer.close();
      await relay.close();
    }
  };
}

function printHelp() {
  console.log(`Usage: node relay/local/dev-local.mjs [options]

Options:
  --relay-port <port>   Local stand-in relay port (default: 8787)
  --pwa-port <port>     Local static PWA server port (default: 8788)
  --pwa-dir <dir>       Serve an alternate built PWA directory (e.g. dist/phone in Stage 2+)
  --invite <code>       Beta invite code for local stand-in (default: local-dev-invite)
  --lang <code>         Language code in invitation URL (default: en)
  --help                Show this help

Interactive commands:
  qr            Mint and print a fresh pairing invitation + simulator/emulator commands
  send [text]   Send an encrypted probe frame to connected phones
  ping          Send an edge heartbeat ping
  status        Show non-secret connection status
  quit          Disconnect and exit`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({
    options: {
      'relay-port': { type: 'string', default: '8787' },
      'pwa-port': { type: 'string', default: '8788' },
      'pwa-dir': { type: 'string' },
      invite: { type: 'string', default: 'local-dev-invite' },
      lang: { type: 'string', default: 'en' },
      help: { type: 'boolean', default: false }
    }
  });

  if (values.help) {
    printHelp();
    process.exit(0);
  }

  const relayPort = Number(values['relay-port']);
  const pwaPort = Number(values['pwa-port']);
  if (!Number.isSafeInteger(relayPort) || relayPort < 0 || !Number.isSafeInteger(pwaPort) || pwaPort < 0) {
    console.error('[dev:local] Invalid --relay-port or --pwa-port');
    process.exit(2);
  }

  startLocalDev({
    relayPort,
    pwaPort,
    pwaDir: values['pwa-dir'],
    inviteCode: values.invite,
    lang: values.lang
  })
    .then((dev) => {
      const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
        terminal: process.stdin.isTTY
      });

      const shutdown = async () => {
        rl.close();
        await dev.close();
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
          void dev.sim
            .createPairingInvitation()
            .then(({ qrUrl }) =>
              printBanner({
                relayOrigin: dev.relayOrigin,
                pwaOrigin: dev.pwaOrigin,
                relayPort: dev.relay.port,
                pwaPort: dev.pwaServer.port,
                qrUrl,
                pwaDir: values['pwa-dir'] ?? path.join(relayDir, 'feasibility', 'pwa', 'dist')
              })
            )
            .catch((err) => console.error(`[dev:local] QR error: ${err.message}`));
          return;
        }
        if (trimmed === 'ping') {
          void dev.sim.sendEdgePing().catch((err) => console.error(`[dev:local] Ping error: ${err.message}`));
          return;
        }
        if (trimmed === 'status') {
          console.log(`[dev:local] sim: ${JSON.stringify(dev.sim.getStatusSummary())}`);
          console.log(`[dev:local] relay: ${JSON.stringify(dev.relay.stats())}`);
          return;
        }
        if (trimmed === 'send' || trimmed.startsWith('send ')) {
          const text = trimmed.length > 5 ? trimmed.slice(5) : 'local-probe';
          void dev.sim.sendProbe(text);
          return;
        }
        console.log('[dev:local] Commands: qr | send [text] | ping | status | quit');
      });
    })
    .catch((err) => {
      console.error(`[dev:local] Fatal: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    });
}
