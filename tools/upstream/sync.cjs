#!/usr/bin/env node
'use strict';
// Import an upstream snapshot as one commit on the local `upstream` branch.
//
//   node tools/upstream/sync.cjs [--ref <branch or commit>] [--from <url or clone>]
//
// It works on git objects only: the working tree and the checked out branch are
// not touched, and nothing is pushed. Merge the result into main yourself.

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { KNOWN_BINARIES, bannedBlobs, isBinary, isIncluded, transform } = require('./filter.cjs');

const URL = 'https://github.com/HarnessMD/munder-difflin.git';
const BRANCH = 'refs/heads/upstream';
const ROOT = path.resolve(__dirname, '../..');

function git(cwd, args, options = {}) {
  return execFileSync('git', args, { cwd, maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'inherit'], ...options });
}
const line = (...args) => git(...args).toString('utf8').trim();

/** `{ mode, id, path }` for every file of a commit. */
function listFiles(repo, commit) {
  const out = git(repo, ['ls-tree', '-r', '-z', commit]).toString('utf8');
  return out.split('\0').filter(Boolean).map((row) => {
    const [, mode, type, id, file] = /^(\d+) (\w+) ([0-9a-f]+)\t([\s\S]*)$/.exec(row);
    return { mode, type, id, path: file };
  }).filter((entry) => entry.type === 'blob');
}

/** The contents of blobs, in one git call. */
function readBlobs(repo, ids) {
  const out = git(repo, ['cat-file', '--batch'], { input: `${ids.join('\n')}\n` });
  const contents = new Map();
  let at = 0;
  for (const id of ids) {
    const end = out.indexOf(10, at);
    const [, type, size] = out.subarray(at, end).toString().split(' ');
    if (type !== 'blob') throw new Error(`cannot read upstream blob ${id}`);
    contents.set(id, out.subarray(end + 1, end + 1 + Number(size)));
    at = end + 1 + Number(size) + 1;
  }
  return contents;
}

/** Filter a commit's files. Throws, naming every file, if any may not be imported. */
function snapshot(repo, commit) {
  const banned = bannedBlobs();
  const wanted = listFiles(repo, commit).filter((entry) => isIncluded(entry.path));
  const contents = readBlobs(repo, [...new Set(wanted.map((entry) => entry.id))]);
  const faults = [];
  const files = wanted.map((entry) => {
    const content = contents.get(entry.id);
    if (banned.has(entry.id)) faults.push(`${entry.path}: ${banned.get(entry.id)}, which we may not redistribute`);
    else if (isBinary(entry.path, content) && !KNOWN_BINARIES.has(entry.path)) {
      faults.push(`${entry.path}: a new binary file. Find its licence, then add it to filter.cjs and LICENSES.json`);
    }
    return { mode: entry.mode, ...transform(entry.path, content) };
  });
  if (faults.length) throw new Error(`nothing was imported:\n  ${faults.join('\n  ')}`);
  return files;
}

/** Store the files and return the id of the tree that holds them. */
function writeTree(repo, files) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-species-sync-'));
  try {
    const names = files.map((file, i) => {
      const name = path.join(temp, String(i));
      fs.writeFileSync(name, file.content);
      return name;
    });
    const ids = line(repo, ['hash-object', '-w', '--no-filters', '--stdin-paths'], { input: `${names.join('\n')}\n` }).split('\n');
    const env = { ...process.env, GIT_INDEX_FILE: path.join(temp, 'index') };
    const rows = files.map((file, i) => `${file.mode} ${ids[i]}\t${file.path}\0`).join('');
    git(repo, ['update-index', '-z', '--index-info'], { env, input: rows });
    return line(repo, ['write-tree'], { env });
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

function currentTip(repo) {
  try { return line(repo, ['rev-parse', '--verify', '--quiet', `${BRANCH}^{commit}`]); } catch { return null; }
}

/** Commit the snapshot to the `upstream` branch. Returns null when nothing changed. */
function importCommit({ repo = ROOT, source, ref }) {
  const commit = line(source, ['rev-parse', '--verify', `${ref}^{commit}`]);
  const date = line(source, ['show', '-s', '--format=%cs', commit]);
  const files = snapshot(source, commit);
  const tree = writeTree(repo, files);
  const parent = currentTip(repo);
  if (parent && line(repo, ['rev-parse', `${parent}^{tree}`]) === tree) return { commit, files: files.length, imported: null };
  const message = `Import Munder Difflin ${commit.slice(0, 12)} (${date}), filtered\n\nUpstream-commit: ${commit}\n`;
  const imported = line(repo, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-F', '-'], { input: message });
  git(repo, ['update-ref', '-m', 'upstream sync', BRANCH, imported, parent ?? '0'.repeat(40)]);
  return { commit, files: files.length, imported };
}

function main(argv) {
  const option = (name, fallback) => {
    const at = argv.indexOf(`--${name}`);
    if (at < 0) return fallback;
    if (!argv[at + 1]) throw new Error(`--${name} needs a value`);
    return argv[at + 1];
  };
  const ref = option('ref', 'main');
  const from = option('from', URL);
  const local = fs.existsSync(from);
  const source = local ? path.resolve(from) : fs.mkdtempSync(path.join(os.tmpdir(), 'munder-difflin-'));
  try {
    if (!local) {
      git(source, ['init', '-q', '--bare']);
      git(source, ['remote', 'add', 'origin', from]);
      // The whole of upstream is over 800 MB, so fetch the tree and then only the files we keep.
      git(source, ['fetch', '-q', '--depth=1', '--filter=blob:none', 'origin', ref]);
      git(source, ['config', 'remote.origin.promisor', 'true']);
      git(source, ['config', 'remote.origin.partialclonefilter', 'blob:none']);
      const ids = listFiles(source, 'FETCH_HEAD').filter((entry) => isIncluded(entry.path)).map((entry) => entry.id);
      // Without `noop`, git looks for these files among the commits it has, and fails.
      git(source, ['-c', 'fetch.negotiationAlgorithm=noop', 'fetch', '-q', '--no-tags', '--no-write-fetch-head', '--filter=blob:none', '--stdin', 'origin'], {
        input: `${[...new Set(ids)].join('\n')}\n`
      });
    }
    const result = importCommit({ source, ref: local ? ref : 'FETCH_HEAD' });
    if (!result.imported) {
      console.log(`upstream ${result.commit.slice(0, 12)}: no change after filtering`);
    } else {
      console.log(`upstream ${result.commit.slice(0, 12)}: ${result.files} files, imported as ${result.imported.slice(0, 12)}`);
      console.log('Next: git merge upstream, then update the commit in UPSTREAM.md');
    }
  } finally {
    if (!local) fs.rmSync(source, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (error) {
    console.error(`error: ${error.message}`);
    process.exit(1);
  }
}

module.exports = { importCommit };
