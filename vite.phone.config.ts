/** The phone app (src/phone) is a web app of its own, built into out/phone for Cloudflare Pages deployment. */
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const root = resolve(__dirname, 'src/phone');
const DEFAULT_RELAY_ORIGIN = 'https://relay.officespecies.com';

/** Build strict Cloudflare Pages `_headers` content pinning `connect-src` to the configured relay origin. */
export function buildPhoneHeaders(relayOrigin?: string): string {
  const raw = (relayOrigin ?? '').trim() || DEFAULT_RELAY_ORIGIN;
  const parsed = new URL(raw);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported VITE_RELAY_ORIGIN protocol: ${parsed.protocol}`);
  }
  const wsOrigin = `${parsed.protocol === 'https:' ? 'wss:' : 'ws:'}//${parsed.host}`;
  const csp = [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self'",
    "img-src 'self'",
    "font-src 'self'",
    "manifest-src 'self'",
    `connect-src 'self' ${parsed.origin} ${wsOrigin}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'"
  ].join('; ');

  return [
    '/*',
    `  Content-Security-Policy: ${csp}`,
    '  Referrer-Policy: no-referrer',
    '  X-Content-Type-Options: nosniff',
    '  X-Frame-Options: DENY',
    '  Permissions-Policy: camera=(self), microphone=(), geolocation=(), interest-cohort=()',
    '  Cross-Origin-Opener-Policy: same-origin',
    ''
  ].join('\n');
}

/** Only the text the phone shows: the whole of app.json is many times the size of the app. */
function phoneText(): Plugin {
  return {
    name: 'phone-text',
    enforce: 'pre',
    transform(code, id) {
      if (!/\/locales\/[^/]+\/app\.json$/.test(id)) return null;
      const all = JSON.parse(code);
      return JSON.stringify({
        common: all.common, phone: all.phone, jobs: all.jobs, askMe: all.askMe,
        engineFeatures: { reason: all.engineFeatures?.reason, state: all.engineFeatures?.state },
        native: { phone: all.native?.phone, tray: all.native?.tray }
      });
    }
  };
}

/** The service worker keeps only static build assets, and `_headers` enforces Pages CSP. */
function serviceWorkerAndHeaders(): Plugin {
  return {
    name: 'phone-service-worker',
    generateBundle(_, bundle) {
      this.emitFile({ type: 'asset', fileName: 'icon.png', source: readFileSync(resolve(__dirname, 'build/icon.png')) });
      const bundleAssets = Object.keys(bundle).filter((name) => name !== '_headers' && name !== 'sw.js');
      const files = [
        '/',
        '/icon.png',
        ...readdirSync(resolve(root, 'public')).map((name) => `/${name}`),
        ...bundleAssets.map((name) => `/${name}`)
      ];
      const names = [...new Set(files)].sort();
      const version = createHash('sha256').update(names.join()).digest('hex').slice(0, 12);
      const source = readFileSync(resolve(root, 'sw.js'), 'utf8')
        .replace('__CACHE__', JSON.stringify(`app-${version}`))
        .replace('__FILES__', JSON.stringify(names));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
      this.emitFile({ type: 'asset', fileName: '_headers', source: buildPhoneHeaders(process.env.VITE_RELAY_ORIGIN) });
    }
  };
}

export default defineConfig({
  root,
  plugins: [phoneText(), react(), serviceWorkerAndHeaders()],
  define: {
    __RELAY_ORIGIN__: JSON.stringify((process.env.VITE_RELAY_ORIGIN ?? '').trim())
  },
  build: {
    outDir: resolve(__dirname, 'out/phone'),
    emptyOutDir: true,
    // The server's content policy allows no data: fonts.
    assetsInlineLimit: 0
  }
});
