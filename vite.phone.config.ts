/** The phone app (src/phone) is a web app of its own, built into out/phone for the office's server to serve. */
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const root = resolve(__dirname, 'src/phone');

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

/** The service worker keeps the app's own files. It is made here, where their names are known. */
function serviceWorker(): Plugin {
  return {
    name: 'phone-service-worker',
    generateBundle(_, bundle) {
      this.emitFile({ type: 'asset', fileName: 'icon.png', source: readFileSync(resolve(__dirname, 'build/icon.png')) });
      const files = ['/', '/icon.png', ...readdirSync(resolve(root, 'public')).map((name) => `/${name}`), ...Object.keys(bundle).map((name) => `/${name}`)];
      const names = [...new Set(files)].sort();
      const version = createHash('sha256').update(names.join()).digest('hex').slice(0, 12);
      const source = readFileSync(resolve(root, 'sw.js'), 'utf8')
        .replace('__CACHE__', JSON.stringify(`app-${version}`))
        .replace('__FILES__', JSON.stringify(names));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    }
  };
}

export default defineConfig({
  root,
  plugins: [phoneText(), react(), serviceWorker()],
  build: {
    outDir: resolve(__dirname, 'out/phone'),
    emptyOutDir: true,
    // The server's content policy allows no data: fonts.
    assetsInlineLimit: 0
  }
});
