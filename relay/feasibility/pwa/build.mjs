import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function buildHeadersContent(relayOrigin) {
  const baseHeaders = readFileSync(path.join(__dirname, '_headers'), 'utf8');
  if (!relayOrigin) return baseHeaders;
  const url = new URL(relayOrigin);
  const wsOrigin = `${url.protocol === 'https:' ? 'wss:' : 'ws:'}//${url.host}`;
  return baseHeaders.replace(
    "connect-src 'self' https: wss:;",
    `connect-src 'self' ${url.origin} ${wsOrigin};`
  );
}

export async function buildFeasibilityPwa(options = {}) {
  const outDir = path.resolve(options.outDir ?? path.join(__dirname, 'dist'));
  const relayOrigin = options.relayOrigin ?? process.env.RELAY_ORIGIN ?? '';

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  await esbuild.build({
    entryPoints: [path.join(__dirname, 'app.ts')],
    outfile: path.join(outDir, 'app.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022', 'safari16', 'chrome110'],
    minify: true,
    sourcemap: false,
    legalComments: 'none',
    define: {
      __DEFAULT_RELAY_ORIGIN__: JSON.stringify(relayOrigin || '')
    }
  });

  copyFileSync(path.join(__dirname, 'index.html'), path.join(outDir, 'index.html'));
  copyFileSync(path.join(__dirname, 'styles.css'), path.join(outDir, 'styles.css'));
  writeFileSync(path.join(outDir, '_headers'), buildHeadersContent(relayOrigin), 'utf8');

  return { outDir };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  buildFeasibilityPwa()
    .then(({ outDir }) => {
      console.log(`[build:feasibility] Built static PWA to ${outDir}`);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
