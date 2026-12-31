'use strict';
// Which upstream files we import, and what is changed in them on the way in.
// sync.cjs applies this to every snapshot. The reasons are in UPSTREAM.md.
//
// Paths are an allowlist: a folder that upstream adds stays out until someone
// here has looked at it.

const fs = require('node:fs');
const path = require('node:path');

const INCLUDE = [
  /^src\//,
  /^test\//,
  /^resources\//,
  /^build\/(entitlements\.mac\.plist|notarize\.cjs|windows-file-description\.cjs)$/,
  /^tools\/(copy-main-assets|ensure-pty-perms|patch-node-pty-conpty)\.cjs$/,
  /^scripts\/(merge-i18n-fragments\.cjs|verify-.*\.mjs)$/,
  /^(package|package-lock|tsconfig|tsconfig\.node|tsconfig\.web)\.json$/,
  /^electron-builder\.yml$/,
  /^electron\.vite\.config\.ts$/,
  /^\.nvmrc$/,
  /^LICENSE$/
];

const EXCLUDE = [
  // LimeZu's art, and the maps drawn with it. We may not redistribute either.
  /^src\/renderer\/src\/assets\/(tilesets|maps)\//,
  /^src\/renderer\/src\/assets\/ATTRIBUTION\.md$/,
  // Upstream's analytics, and the two things it loads from its own repo: a
  // settings card, and the model list. main has its own files at the paths that
  // the app imports.
  /^src\/main\/(analytics|hero|modelCatalog)\.ts$/,
  /^src\/shared\/heroPayload\.ts$/,
  /^test\/(telemetry-funnel|telemetry-message-count|update-applied|hero-payload|model-catalog-remote)\.test\.cjs$/,
  // Upstream's cast, drawn from human parts. Ours is animals: theme/cast.ts.
  /^src\/renderer\/src\/scene\/office\/(portraitArt|costumes)\.ts$/,
  /^test\/(avatar-recipes|costumes)\.test\.cjs$/,
  // Tests of folders we don't import.
  /^test\/(blog-download-tracking|blog-search|hire-validator-parity|pr-evidence-gate)\.test\.cjs$/
];

function isIncluded(file) {
  return INCLUDE.some((re) => re.test(file)) && !EXCLUDE.some((re) => re.test(file));
}

// Binary files that have been looked at and have an entry in LICENSES.json.
// A new one stops the sync, so nothing is redistributed by accident.
const BINARY = /\.(png|jpe?g|gif|webp|avif|bmp|ico|icns|woff2?|ttf|otf|eot|mp3|wav|ogg|opus|m4a|mp4|webm|mov|pdf|zip|gz|node|dll|so|dylib|exe|wasm|onnx|bin|db|sqlite)$/i;
const KNOWN_BINARIES = new Set([
  'src/renderer/src/assets/fonts/inter-latin-var.woff2',
  'src/renderer/src/assets/fonts/jetbrains-mono-latin-var.woff2',
  'src/renderer/src/assets/fonts/press-start-2p-latin-400.woff2',
  'src/renderer/src/assets/logos/monday.png',
  'src/renderer/src/assets/logos/openai.png',
  'src/renderer/src/assets/logos/slack.png'
]);

function isBinary(file, content) {
  return BINARY.test(file) || content.subarray(0, 8000).includes(0);
}

/** Git blob ids of art we may not redistribute, as `id -> what it is`. */
function bannedBlobs() {
  const text = fs.readFileSync(path.join(__dirname, 'banned-blobs.txt'), 'utf8');
  const rows = text.split('\n').filter((line) => line && !line.startsWith('#'));
  return new Map(rows.map((line) => [line.slice(0, 40), line.slice(41)]));
}

// ─── Names ───────────────────────────────────────────────────────────────────

// Text that names upstream itself, or its file format, and has to stay true.
const KEEP = [
  /\b(?:HarnessMD|chaitanyagiri)\/munder-difflin\b/g,
  /munderdiffl\.in[^\s"'`)<>]*/g,
  // The hire file format is upstream's, and a shared file works in both apps.
  /\bmunder-difflin\/hire@\d+/g
];

// Everything a user sees, or that lands outside the office folder, where two
// apps would otherwise share it. `window.cth` and the `md-` prefixes stay.
const RENAME = [
  [/Munder Difflin/g, 'Office Species'],
  [/MUNDER DIFFLIN/g, 'OFFICE SPECIES'],
  [/Munder-Difflin/g, 'Office-Species'],
  [/@MunderDifflin\b/g, '@OfficeSpecies'],
  [/munder-difflin/g, 'office-species'],
  [/munderdifflin(?=[:.'"`\s\\/]|$)/gm, 'officespecies'],
  [/\bmunder([-_])(?=[a-z$<{`])/g, 'species$1'],
  [/\bMunder uses\b/g, 'Office Species uses'],
  // The office folder that a new install suggests.
  [/HarnessAgents/g, 'OfficeSpecies']
];

function rename(text) {
  const kept = [];
  for (const re of KEEP) {
    text = text.replace(re, (match) => `\u0000${kept.push(match) - 1}\u0000`);
  }
  for (const [from, to] of RENAME) text = text.replace(from, to);
  // A kept string may hold the mark of another, so undo them last to first.
  for (let i = kept.length - 1; i >= 0; i--) text = text.replace(`\u0000${i}\u0000`, () => kept[i]);
  return text;
}

// ─── Single files ────────────────────────────────────────────────────────────

const IDENTITY = {
  description: 'Your AI coding agents, run as an office of animals you can watch.',
  author: 'Ryan Ginstrom',
  homepage: 'https://github.com/ginstrom/office-species',
  repository: { type: 'git', url: 'https://github.com/ginstrom/office-species.git' }
};

// The version is blanked so that upstream's releases never conflict with ours.
const VERSION = '0.0.0';

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

const REWRITE = {
  'package.json': (text) => json({ ...JSON.parse(text), version: VERSION, ...IDENTITY }),
  'package-lock.json': (text) => {
    const lock = JSON.parse(text);
    lock.version = lock.packages[''].version = VERSION;
    return json(lock);
  },
  'electron-builder.yml': (text) => text.replace(/^appId: .*$/m, 'appId: io.github.ginstrom.officespecies')
};

function upstreamLicense(mit) {
  const isc = fs.readFileSync(path.join(__dirname, 'the-office-LICENSE.txt'), 'utf8');
  return [
    'Office Species includes code from two projects. Their notices follow.',
    `== Munder Difflin ==\nhttps://github.com/HarnessMD/munder-difflin\n\n${mit.trim()}`,
    '== the-office ==\nhttps://github.com/shahar061/the-office\n' +
      'Munder Difflin ported its map renderer, camera, pathfinding and characters from here.\n\n' +
      isc.trim()
  ].join('\n\n') + '\n';
}

/** Upstream's translations are our drafts, in the folder of their language. */
const LOCALE = /^src\/renderer\/src\/i18n\/locales\/([\w-]+)\.json$/;
const place = (file) => file.replace(LOCALE, 'src/locales/$1/app.json');

/** The imported form of one upstream file, as `{ path, content }`. */
function transform(file, content) {
  if (file === 'LICENSE') {
    return { path: 'LICENSE-UPSTREAM', content: Buffer.from(upstreamLicense(content.toString('utf8'))) };
  }
  if (isBinary(file, content)) return { path: file, content };
  const original = content.toString('utf8');
  let text = rename(original);
  if (REWRITE[file]) text = REWRITE[file](text);
  return { path: place(file), content: text === original ? content : Buffer.from(text) };
}

module.exports = { KNOWN_BINARIES, bannedBlobs, isBinary, isIncluded, rename, transform };
