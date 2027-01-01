'use strict';
// The licenses the app must show: every package the lockfile ships, with its notice.
// Fails on one we may not ship. Writes mobile/src/generated/licenses.json.
//
//   node tools/mobile-licenses.cjs
//
// Native libraries that CocoaPods and Gradle fetch are not in the lockfile, and not here.
const fs = require('node:fs');
const path = require('node:path');
const parse = require('spdx-expression-parse');

const MOBILE = path.join(__dirname, '..', 'mobile');
const ALLOWED = new Set(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD', 'BlueOak-1.0.0', 'Unlicense', 'Python-2.0', 'CC0-1.0', 'CC-BY-4.0']);
/** Weak copyleft, for these only: a tool of the build, unchanged, and not in the app. */
const EXCEPTIONS = { 'MPL-2.0': /^lightningcss(-|$)/ };

/** Both sides of an AND, one of an OR. What can't be read as SPDX is refused. */
function allowed(license, name) {
  const holds = (node) => {
    if (node.conjunction === 'and') return holds(node.left) && holds(node.right);
    if (node.conjunction === 'or') return holds(node.left) || holds(node.right);
    // An exception after WITH only adds permissions, and "+" lets us stay with the version named.
    return ALLOWED.has(node.license) || Boolean(EXCEPTIONS[node.license]?.test(name));
  };
  try {
    return holds(parse(license));
  } catch {
    return false;
  }
}

function collect(dir = MOBILE) {
  const lock = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8'));
  const notices = [];
  const packages = new Map();
  const problems = [];
  for (const [key, entry] of Object.entries(lock.packages).sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!key || entry.dev || entry.link || !key.includes('node_modules/')) continue;
    const name = entry.name ?? key.split('node_modules/').pop();
    const id = `${name}@${entry.version}`;
    const folder = path.join(dir, key);
    if (!fs.existsSync(folder)) {
      // Another system's binary.
      if (!entry.optional) problems.push(`${id}: not installed. Run npm ci`);
      continue;
    }
    if (!allowed(entry.license, name)) problems.push(`${id}: license ${entry.license ?? 'unknown'} isn't one we ship`);
    if (packages.has(id)) continue;
    const own = fs.readdirSync(folder, { withFileTypes: true })
      .filter((f) => f.isFile() && /^(licen[sc]e|copying|notice)/i.test(f.name))
      .map((f) => f.name).sort()
      .map((file) => {
        const text = fs.readFileSync(path.join(folder, file), 'utf8').replace(/\r\n/g, '\n').trim();
        if (!notices.includes(text)) notices.push(text);
        return notices.indexOf(text);
      });
    const listed = { name, version: entry.version, license: entry.license, notices: own };
    // Without a notice of its own, say whose it is.
    if (!own.length) {
      const manifest = path.join(folder, 'package.json');
      const { author } = fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, 'utf8')) : {};
      if (author) listed.author = typeof author === 'string' ? author : author.name;
    }
    packages.set(id, listed);
  }
  if (problems.length) throw new Error(problems.join('\n'));
  return { notices, packages: [...packages.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) };
}

function write(dir = MOBILE) {
  const list = collect(dir);
  const file = path.join(dir, 'src/generated/licenses.json');
  const text = `${JSON.stringify(list)}\n`;
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return list;
}

module.exports = { collect, write };

if (require.main === module) {
  try {
    const { packages, notices } = write();
    console.log(`The app's licenses: ${packages.length} packages, ${notices.length} notices.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
