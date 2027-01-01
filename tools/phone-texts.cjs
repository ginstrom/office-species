'use strict';
// The app's languages: the phone's part of each src/locales folder, written into
// mobile/src/locales. Metro runs this whenever it loads, so no build has old text.
//
//   node tools/phone-texts.cjs
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SOURCE = path.join(ROOT, 'src/locales');
const OUT = path.join(ROOT, 'mobile/src/locales');
const FILES = ['locale', 'app', 'flavor'];

/** The same selection as vite.phone.config.ts: test/phone-texts.test.cjs compares the two. */
const phoneText = (all) => ({
  common: all.common, phone: all.phone, jobs: all.jobs, askMe: all.askMe,
  engineFeatures: { reason: all.engineFeatures?.reason, state: all.engineFeatures?.state },
  native: { phone: all.native?.phone, tray: all.native?.tray }
});

const read = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {});

/** Only when it differs: Metro watches these files. */
function put(file, text) {
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function index(codes) {
  const name = (file, i) => `${file}${i}`;
  return [
    '// Written by tools/phone-texts.cjs. Don\'t edit.',
    ...codes.flatMap((code, i) => FILES.map((file) => `import ${name(file, i)} from './${code}/${file}.json';`)),
    '',
    'export const LANGUAGES = [',
    ...codes.map((_, i) => `  { ${FILES.map((file) => `${file}: ${name(file, i)}`).join(', ')} },`),
    '];',
    ''
  ].join('\n');
}

function write(out = OUT) {
  const codes = fs.readdirSync(SOURCE).filter((code) => fs.existsSync(path.join(SOURCE, code, 'locale.json'))).sort();
  for (const code of codes) {
    for (const file of FILES) {
      const all = read(path.join(SOURCE, code, `${file}.json`));
      put(path.join(out, code, `${file}.json`), `${JSON.stringify(file === 'app' ? phoneText(all) : all)}\n`);
    }
  }
  put(path.join(out, 'index.ts'), index(codes));
}

module.exports = { write };

if (require.main === module) write();
