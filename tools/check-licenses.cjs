'use strict';
// Everything we share, we must be allowed to share (R8).
//
//   node tools/check-licenses.cjs
//
// 1. Every asset has exactly one entry in assets/LICENSES.json, and every entry
//    still matches a file. An asset is any file in an asset folder, and any
//    picture, sound, font or other binary anywhere else.
// 2. No art we may not redistribute is in the git history, on any branch or tag.

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { bannedBlobs, isBinary } = require('./upstream/filter.cjs');

const REGISTER = 'assets/LICENSES.json';
const ASSET_FOLDERS = /^(assets|docs\/media|src\/renderer\/src\/assets)\//;
// Notes about the assets, not assets.
const NOT_ASSETS = new Set([REGISTER, 'assets/sprites/.sprite-tool-manifest.json', 'assets/tiles/.sprite-tool-manifest.json']);

const git = (repo, ...args) => execFileSync('git', args, { cwd: repo, maxBuffer: 1 << 30 }).toString();

/** `*` matches anything, folders included. */
const matcher = (pattern) => new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);

function checkAssets(repo) {
  const files = git(repo, 'ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0')
    .filter((file) => file && !NOT_ASSETS.has(file) && fs.existsSync(path.join(repo, file)))
    .filter((file) => ASSET_FOLDERS.test(file) || isBinary(file, fs.readFileSync(path.join(repo, file))));
  const { entries } = JSON.parse(fs.readFileSync(path.join(repo, REGISTER), 'utf8'));
  const problems = [];
  const patterns = entries.flatMap((entry) => entry.files.map((pattern) => ({ entry, pattern, re: matcher(pattern) })));
  for (const entry of entries) {
    for (const key of ['what', 'author', 'license']) if (!entry[key]) problems.push(`${entry.files}: no "${key}"`);
    if (entry.text && !fs.existsSync(path.join(repo, entry.text))) problems.push(`${entry.files}: licence text ${entry.text} is missing`);
  }
  for (const { pattern, re } of patterns) if (!files.some((file) => re.test(file))) problems.push(`${pattern}: matches no file`);
  for (const file of files) {
    const owners = new Set(patterns.filter(({ re }) => re.test(file)).map(({ entry }) => entry));
    if (owners.size !== 1) problems.push(`${file}: ${owners.size ? 'more than one entry' : 'no entry'}`);
  }
  return { count: files.length, problems };
}

function checkHistory(repo, banned = bannedBlobs()) {
  if (git(repo, 'rev-parse', '--is-shallow-repository').trim() === 'true') {
    return { count: 0, problems: ['this clone has no full history to check. Run: git fetch --unshallow'] };
  }
  // The index too, so a bad file is caught before it's committed.
  const rows = `${git(repo, 'rev-list', '--objects', '--all', 'HEAD')}${git(repo, 'ls-files', '-s').replace(/^\d+ (\w+) \d\t/gm, '$1 ')}`.split('\n').filter(Boolean);
  const problems = rows.filter((row) => banned.has(row.slice(0, 40))).map((row) => `${row.slice(41)}: ${banned.get(row.slice(0, 40))}`);
  return { count: rows.length, problems: [...new Set(problems)] };
}

module.exports = { checkAssets, checkHistory };

if (require.main === module) {
  const repo = path.join(__dirname, '..');
  const assets = checkAssets(repo), history = checkHistory(repo);
  const problems = [...assets.problems.map((p) => `asset    ${p}`), ...history.problems.map((p) => `history  ${p}`)];
  if (problems.length) {
    console.error(`${problems.join('\n')}\n\n${problems.length} licence problem(s). See ${REGISTER} and UPSTREAM.md.`);
    process.exit(1);
  }
  console.log(`ok: ${assets.count} assets have a licence, and none of ${history.count} git objects is banned`);
}
