'use strict';
// Builds everything a release needs from one commit, and puts it in a draft on
// GitHub. It never publishes and never tags: a person does that.
//
//   npm run release:draft
//
// The Mac app is built here, because the signing key is in this Mac's keychain.
// The Packages workflow builds the Linux packages meanwhile, from the same commit.
// If any of them fails to build, start or get notarized, there's no draft. Run it
// again and it replaces the draft's files. It won't touch a published release.

const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const WORKFLOW = 'packages.yml';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What the changelog says about a version, without its heading. */
function changesFor(changelog, version) {
  const section = changelog.split(/^## /m).slice(1).find((s) => s.split(/\s/, 1)[0] === version);
  const changes = section?.slice(section.indexOf('\n')).trim();
  if (!changes) throw new Error(`CHANGELOG.md says nothing about ${version}`);
  return changes;
}

/** The three packages every release has. Throws if there isn't exactly one of each. */
function packagesIn(names, version) {
  const start = `Office-Species-${version}-`;
  return [['mac-universal', '.dmg'], ['linux-', '.AppImage'], ['linux-', '.deb']].map(([system, ending]) => {
    const found = names.filter((n) => n.startsWith(start + system) && n.endsWith(ending));
    if (found.length !== 1) throw new Error(`expected one ${start}${system}*${ending}, found ${found.length}`);
    return found[0];
  });
}

/** The app shows people what's under "What's new" (src/shared/releaseNotes.ts), so keep that heading. */
function notesFor(changelog, version, names) {
  const [dmg, appImage, deb] = packagesIn(names, version);
  return `| System | Download |
|---|---|
| macOS, Apple silicon or Intel | \`${dmg}\` |
| Ubuntu or Debian, x64 | \`${deb}\` |
| Other Linux, x64 | \`${appImage}\` |

You also need an agent CLI that's logged in, such as Claude Code or Codex.

## What's new

${changesFor(changelog, version)}
`;
}

const read = (command, ...args) => execFileSync(command, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Runs something slow and shows its output, with a name in front of each line. */
function run(name, command, args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let all = '';
    for (const stream of [child.stdout, child.stderr]) {
      let rest = '';
      stream.setEncoding('utf8').on('data', (chunk) => {
        all += chunk;
        const lines = (rest + chunk).split('\n');
        rest = lines.pop();
        for (const line of lines) console.log(`[${name}] ${line}`);
      }).on('end', () => { if (rest) console.log(`[${name}] ${rest}`); });
    }
    child.on('error', reject).on('close', (code) => (code === 0 ? resolve(all) : reject(new Error(`${name}: ${command} ${args.join(' ')} failed (${code})`))));
  });
}

/** The release with this tag, or null. */
function findRelease(tag) {
  try {
    return JSON.parse(read('gh', 'release', 'view', tag, '--json', 'isDraft,url,assets'));
  } catch (error) {
    if (/release not found/i.test(String(error.stderr))) return null;
    throw error;
  }
}

function refusePublished(tag) {
  const release = findRelease(tag);
  if (release && !release.isDraft) throw new Error(`${tag} is already published. Change the version in package.json`);
  return release;
}

async function buildMac(version, work) {
  const started = Date.now();
  await run('mac', 'npm', ['run', 'dist:mac', '--', '--publish', 'never'], { APPLE_KEYCHAIN_PROFILE: process.env.APPLE_KEYCHAIN_PROFILE || 'office-species' });
  const dmg = path.join(ROOT, 'dist', `Office-Species-${version}-mac-universal.dmg`);
  if (fs.statSync(dmg).mtimeMs < started) throw new Error(`mac: ${dmg} is from an earlier build`);

  // Check the app people will get, which is the copy inside the .dmg.
  const mount = path.join(work, 'mount');
  const app = path.join(work, 'Office Species.app');
  await run('mac', 'hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, dmg]);
  try {
    await run('mac', 'ditto', [path.join(mount, 'Office Species.app'), app]);
  } finally {
    await run('mac', 'hdiutil', ['detach', mount]);
  }
  await run('mac', 'codesign', ['--verify', '--deep', '--strict', app]);
  await run('mac', 'xcrun', ['stapler', 'validate', app]);
  const verdict = await run('mac', 'spctl', ['-a', '-vv', app]);
  if (!verdict.includes('source=Notarized Developer ID')) throw new Error('mac: the app is not notarized');
  const program = path.join(app, 'Contents', 'MacOS', 'Office Species');
  const check = path.join(__dirname, 'check-package.cjs');
  await run('mac arm64', process.execPath, [check, program]);
  await run('mac x64', process.execPath, [check, program, '/usr/bin/arch', '-x86_64']);
  return [dmg];
}

async function buildLinux(commit, branch, work) {
  // Not a pull request's run: that one builds the branch merged into main.
  const runs = () => JSON.parse(read('gh', 'run', 'list', '--workflow', WORKFLOW, '--commit', commit, '--event', 'workflow_dispatch', '--json', 'databaseId,status,conclusion'))
    .filter((r) => r.status !== 'completed' || r.conclusion === 'success');
  let [found] = runs();
  if (!found) {
    await run('linux', 'gh', ['workflow', 'run', WORKFLOW, '--ref', branch]);
    for (let i = 0; !found && i < 24; i++) {
      await sleep(5000);
      [found] = runs();
    }
    if (!found) throw new Error('linux: the workflow did not start');
  }
  const id = String(found.databaseId);
  console.log(`[linux] ${read('gh', 'run', 'view', id, '--json', 'url', '--jq', '.url')}`);
  for (;;) {
    const { status, conclusion } = JSON.parse(read('gh', 'run', 'view', id, '--json', 'status,conclusion'));
    if (status === 'completed' && conclusion !== 'success') throw new Error(`linux: the workflow ended with ${conclusion}`);
    if (status === 'completed') break;
    await sleep(20_000);
  }
  const dir = path.join(work, 'linux');
  await run('linux', 'gh', ['run', 'download', id, '--name', 'linux-packages', '--dir', dir]);
  console.log('[linux] built, installed and started');
  return fs.readdirSync(dir).map((name) => path.join(dir, name));
}

async function main() {
  if (process.platform !== 'darwin') throw new Error('run this on the Mac that has the signing certificate');
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const changelog = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
  const tag = `v${version}`;
  changesFor(changelog, version);
  if (read('git', 'status', '--porcelain')) throw new Error('commit your changes first');
  const branch = read('git', 'branch', '--show-current');
  const commit = read('git', 'rev-parse', 'HEAD');
  if (!branch || read('git', 'ls-remote', 'origin', `refs/heads/${branch}`).split(/\s/)[0] !== commit) throw new Error('push this branch first: GitHub builds the Linux packages from it');
  if (!read('security', 'find-identity', '-v', '-p', 'codesigning').includes('Developer ID Application')) throw new Error('no Developer ID certificate. See docs/releasing.md');
  refusePublished(tag);

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'office-release-'));
  try {
    const results = await Promise.allSettled([buildMac(version, work), buildLinux(commit, branch, work)]);
    const failed = results.filter((r) => r.status === 'rejected').map((r) => r.reason.message);
    if (failed.length) throw new Error(`no draft was made:\n${failed.join('\n')}`);
    if (read('git', 'rev-parse', 'HEAD') !== commit || read('git', 'status', '--porcelain')) throw new Error('no draft was made: the code changed during the build');

    const built = results.flatMap((r) => r.value);
    const names = packagesIn(built.map((f) => path.basename(f)), version);
    const files = names.map((name) => built.find((f) => path.basename(f) === name));
    const sums = path.join(work, 'SHA256SUMS.txt');
    const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    fs.writeFileSync(sums, files.map((f) => `${sha(f)}  ${path.basename(f)}\n`).join(''));
    const notes = path.join(work, 'notes.md');
    fs.writeFileSync(notes, notesFor(changelog, version, names));

    const about = ['--draft', '--target', commit, '--title', `Office Species ${version}`, '--notes-file', notes];
    await run('github', 'gh', ['release', refusePublished(tag) ? 'edit' : 'create', tag, ...about]);
    await run('github', 'gh', ['release', 'upload', tag, ...files, sums, '--clobber']);

    const draft = findRelease(tag);
    for (const file of [...files, sums]) {
      const asset = draft?.assets.find((a) => a.name === path.basename(file));
      if (asset?.size !== fs.statSync(file).size) throw new Error(`${path.basename(file)} didn't upload properly. Run this again`);
    }
    console.log(`\nDraft of ${tag}, from ${commit.slice(0, 7)}: ${draft.url}\nNothing is published. See docs/releasing.md for what's next.`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = { changesFor, packagesIn, notesFor };
if (require.main === module) main().catch((error) => { console.error(`\n${error.stderr || error.message}`); process.exit(1); });
