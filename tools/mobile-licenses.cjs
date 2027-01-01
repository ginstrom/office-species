'use strict';
// The licenses the app must show: its own, its art's, and every package the lockfile ships, with its notice.
// Fails on one we may not ship, and on one without a notice. Writes mobile/src/generated/licenses.json.
//
//   node tools/mobile-licenses.cjs
//
// Native libraries that CocoaPods and Gradle fetch are not in the lockfile, and not here.
const fs = require('node:fs');
const path = require('node:path');
const parse = require('spdx-expression-parse');

const ROOT = path.join(__dirname, '..');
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

/** Notices kept here, copied from a repository whose packages don't carry them. */
const KEPT = {
  'github.com/react/metro': 'meta-mit.txt',
  'github.com/facebook/hermes': 'meta-mit.txt',
  'github.com/facebook/flow': 'meta-mit.txt',
  'github.com/meta/flow': 'meta-mit.txt',
  'github.com/facebook/dotslash': 'meta-mit.txt',
  'github.com/evert/structured-header': 'structured-header.txt'
};
/** Reviewed: no notice in the package or its repository. By name, with the reason it may go without one. */
const WITHOUT_NOTICE = {
  'jimp-compact': 'a tool of prebuild that draws icons (@expo/image-utils), not in the app. Neither it nor its repository has a license file'
};

/** Where a package keeps its notice, when not at its top. */
const INSIDE = { '@react-native/debugger-frontend': 'dist/third-party/LICENSE' };

const NOTICE_FILE = /^(licen[sc]e|unlicen[sc]e|copying|notice)/i;
const normal = (text) => text.replace(/\r\n/g, '\n').trim();
const manifestOf = (folder) => {
  const file = path.join(folder, 'package.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
};
const filesIn = (folder) => fs.readdirSync(folder, { withFileTypes: true }).filter((f) => f.isFile()).map((f) => f.name).sort();
const noticeFiles = (folder) => filesIn(folder).filter((f) => NOTICE_FILE.test(f)).map((f) => normal(fs.readFileSync(path.join(folder, f), 'utf8')));

/** "git+ssh://git@github.com/a/b.git", "a/b" and "github:a/b" are all github.com/a/b. */
function repository(manifest) {
  const url = typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url;
  if (!url) return null;
  const bare = url.replace(/^git\+/, '').replace(/^[a-z]+:\/\/(git@)?/, '').replace(/^git@([^:]+):/, '$1/')
    .replace(/^github:/, 'github.com/').replace(/\.git$|\/$/g, '');
  return /^[^/]+\/[^/]+$/.test(bare) ? `github.com/${bare}` : bare;
}

/** A license section of the README that has the whole permission text. */
function inReadme(folder) {
  const readme = filesIn(folder).find((f) => /^readme/i.test(f));
  if (!readme) return [];
  const section = normal(fs.readFileSync(path.join(folder, readme), 'utf8')).split(/^(?=#{1,6} )/m)
    .find((s) => /^#{1,6} .*licen[sc]e/i.test(s) && /Permission is hereby granted/i.test(s));
  return section ? [section.trim()] : [];
}

function collect(dir = MOBILE) {
  const lock = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8'));
  const notices = [];
  const packages = new Map();
  const found = new Map();
  const siblings = new Map();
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
    const manifest = manifestOf(folder);
    const repo = repository(manifest);
    const texts = noticeFiles(folder);
    // Another package of the same repository, under the same license, has one.
    if (repo && texts.length) siblings.set(`${repo} ${entry.license}`, siblings.get(`${repo} ${entry.license}`) ?? texts);
    if (!found.has(id)) found.set(id, { name, version: entry.version, license: entry.license, folder, manifest, repo, texts });
  }
  for (const [id, { folder, manifest, repo, texts: own, ...listed }] of found) {
    let texts = own.length ? own : inReadme(folder);
    const inside = INSIDE[listed.name] && path.join(folder, INSIDE[listed.name]);
    if (!texts.length && inside && fs.existsSync(inside)) texts = [normal(fs.readFileSync(inside, 'utf8'))];
    if (!texts.length && KEPT[repo]) texts = [normal(fs.readFileSync(path.join(__dirname, 'mobile-notices', KEPT[repo]), 'utf8'))];
    if (!texts.length) texts = siblings.get(`${repo} ${listed.license}`) ?? [];
    listed.notices = texts.map((text) => {
      if (!notices.includes(text)) notices.push(text);
      return notices.indexOf(text);
    });
    if (!texts.length) {
      if (!WITHOUT_NOTICE[listed.name]) problems.push(`${id}: no notice in the package or its repository. Keep one in tools/mobile-notices`);
      // Without a notice, say whose it is.
      const { author } = manifest;
      if (author) listed.author = typeof author === 'string' ? author : author.name;
    }
    packages.set(id, listed);
  }
  if (problems.length) throw new Error(problems.join('\n'));
  return { notices, packages: [...packages.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) };
}

/** Adds what isn't a package: the app itself with the code it came from, and the art in it, by assets/LICENSES.json. */
function own(list, root = ROOT) {
  const notices = [...list.notices];
  const noticeIn = (file) => {
    const text = normal(fs.readFileSync(path.join(root, file), 'utf8'));
    if (!notices.includes(text)) notices.push(text);
    return notices.indexOf(text);
  };
  const { entries } = JSON.parse(fs.readFileSync(path.join(root, 'assets/LICENSES.json'), 'utf8'));
  const art = entries.filter(({ files }) => files.some((f) => f.startsWith('mobile/assets/')));
  for (const { files, text } of art) if (!text) throw new Error(`${files}: no "text" with its license in assets/LICENSES.json`);
  return { own: [
    { name: 'Office Species', license: 'MIT', notices: ['LICENSE', 'LICENSE-UPSTREAM'].map(noticeIn) },
    ...art.map(({ what, author, license, text }) => ({ name: what, author, license, notices: [noticeIn(text)] }))
  ], ...list, notices };
}

function write(dir = MOBILE) {
  const list = own(collect(dir));
  const file = path.join(dir, 'src/generated/licenses.json');
  const text = `${JSON.stringify(list)}\n`;
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return list;
}

/** What to print: the counts, and by name what still has no notice. */
function summary({ packages, notices }) {
  const missing = packages.filter((p) => !p.notices.length).map((p) => `\n  ${p.name}@${p.version}: ${WITHOUT_NOTICE[p.name]}`);
  return `The app's licenses: ${packages.length} packages, ${notices.length} notices.${missing.length ? `\nWithout a notice, reviewed:${missing.join('')}` : ''}`;
}

module.exports = { collect, own, write, summary };

if (require.main === module) {
  try {
    console.log(summary(write()));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
