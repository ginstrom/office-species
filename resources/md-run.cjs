#!/usr/bin/env node
/**
 * md-run.cjs: run a command, keep its whole output in the hive, and print a
 * short receipt, so an agent doesn't pay to read the log.
 *
 * Usage:
 *   md-run [--timeout 30m] [--label "unit tests"] -- <command> [args...]
 *   md-run show <n> [--lines A-B] [--grep <pattern>] [--failure <id>]
 *   md-run list
 *
 * When the output is from `node --test`, the receipt names the failing tests.
 *
 * A command that takes longer than MD_RUN_WAIT_MS is handed to the app when the
 * app agrees: md-run exits 75, and the app sends the agent one message when the
 * command ends. Otherwise md-run waits for the end.
 *
 * The command runs as given, without a shell, in this shell's folder and
 * sandbox. md-run starts a detached supervisor (this file again) that owns the
 * command, and waits for the run's record to reach an end.
 *
 * Exit: the command's own; 124 when it timed out; 128 + signal when it was
 * stopped; 75 when it goes on without md-run; 1 when the run was lost or can't be read; 2 for a bad argument.
 *
 * No dependencies: plain Node, like md-secret.cjs.
 */
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createHash, randomUUID } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');

// ---- A copy of src/shared/redactSecrets.ts and runReceipt.ts. test/md-run.test.cjs holds them equal.

function redactSecrets(text) {
  if (typeof text !== 'string' || !text) return typeof text === 'string' ? text : '';
  let s = text;
  // 1. PEM private-key blocks (RSA/EC/OPENSSH/PGP — header through footer).
  //    With no footer after a header, the second branch takes the rest of the text, unchanged: no later header has one
  //    either, and looking from each of a great many would take minutes.
  s = s.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----)|[\s\S]*)/g,
    (all, footer) => (footer ? '[redacted]' : all)
  );
  // 2. JSON Web Tokens — three base64url segments separated by dots.
  //    Looked for once from the start of each run of such characters, and only where two more segments follow it: from
  //    every `eyJ` of a long `eyJ-eyJ-…` run it would take minutes. What's before the `eyJ` in the run is kept.
  s = s.replace(
    /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6})([A-Za-z0-9_-]*?)\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g,
    '$1[redacted]'
  );
  // 3. Known credential prefixes: OpenAI/Anthropic (sk-, sk-ant-), Slack
  //    (xoxb/xoxp/xoxa/xoxr/xoxs-, xapp-), GitHub (ghp_/gho_/ghu_/ghs_/ghr_,
  //    github_pat_), AWS access-key ids (AKIA…), Google API keys (AIza…).
  s = s.replace(
    /(?:sk-(?:ant-)?[A-Za-z0-9_-]{16,}|xox[bpaors]-[A-Za-z0-9-]{10,}|xapp-[A-Za-z0-9-]{10,}|gh[posru]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[A-Za-z0-9_-]{20,})/g,
    '[redacted]'
  );
  // 4. Bearer tokens — keep the label, drop the credential.
  s = s.replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]');
  // 5. Sensitive key = value / key: value — keep the key name, drop the value.
  //    A namespace prefix (aws_, gcp_, …) may stand in front, so a LABELED secret
  //    is found: `aws_secret_access_key=…` has no AKIA shape on its value. Only the
  //    word is matched, and the lookbehind checks what's in front of it: the start
  //    of a word, or `name_` parts from there (a `-` starts a new word). Matching
  //    the prefix itself would try every word of a long `a-a-a-…` text against all
  //    that follows it, which takes minutes. It's checked only where `=` or `:`
  //    follows, for the same reason.
  //    The quote after the key is JSON's: `"token":"…"`, the form of .cloud and .broker (F14).
  s = s.replace(
    /(api[_-]?key|secret[_-]?access[_-]?key|secret|token|password|passwd|pwd|access[_-]?token|refresh[_-]?token|client[_-]?secret|signing[_-]?secret|webhook[_-]?secret|auth[_-]?token|bot[_-]?token|private[_-]?key)(?=["']?\s*[:=])(?<=(?<![A-Za-z0-9_])(?:[A-Za-z0-9]+_)*\1)["']?(\s*[:=]\s*)(["']?)[^\s"',}]{6,}\3/gi,
    (_m, k) => `${k}=[redacted]`
  );
  // 6. A known prefix key cut at the very end (a subject or a preview cut from a longer text): too short for 3 to know,
  //    still a piece of a key. Not after a letter, digit, _ or -, so `task-1234` is a word, not a key.
  s = s.replace(/(?<![A-Za-z0-9_-])(?:sk-(?:ant-)?|xox[bpaors]-|xapp-|gh[posru]_|github_pat_|AKIA|AIza|eyJ)[A-Za-z0-9_-]{4,}$/, '[redacted]');
  return s;
}

const RUN_LIMITS = {
  receiptBytes: 4096, failures: 30, detailed: 3, detailLines: 12, tailLines: 20,
  showLines: 200, showBytes: 16384, beatMs: 10_000, killGraceMs: 10_000,
  lostMs: 60_000, lostRecheckMs: 30_000, defaultTimeoutMs: 1_800_000, maxTimeoutMs: 14_400_000
};

const PASSED_RECEIPT_BYTES = 1024;
const COMMAND_CHARS = 300;
const LABEL_CHARS = 80;
const TAIL_LINE_CHARS = 200;
const PEM_MAX_LINES = 200;
/** One unbroken word longer than this is cut: the key=value rule takes minutes on a huge one. */
const LONG_WORD_CHARS = 4096;
const LONG_WORD = /[A-Za-z0-9_-]{4097,}/g;

const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b./g;
const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const PEM_END = /-----END [A-Z0-9 ]*PRIVATE KEY-----/;
const PEM_BLOCKS = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const CUT_KEY = /(?<![A-Za-z0-9_-])(?:sk-(?:ant-)?|xox[bpaors]-|xapp-|gh[posru]_|github_pat_|AKIA|AIza|eyJ)[A-Za-z0-9_.-]{4,}$/;

function cleanLine(line) {
  const s = line.replace(ANSI, '').replace(/\r+$/, '');
  return s.slice(s.lastIndexOf('\r') + 1).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    .replace(LONG_WORD, (word) => word.slice(0, LONG_WORD_CHARS));
}

function lineRedactor() {
  let previous = '';
  let pemLeft = 0;
  return (raw) => {
    let line = cleanLine(raw);
    /** What stands for the start of a line that was still inside a key. */
    let lead = '';
    if (pemLeft > 0) {
      const end = PEM_END.exec(line);
      previous = '';
      if (!end) {
        pemLeft--;
        return '[redacted]';
      }
      pemLeft = 0;
      lead = '[redacted]';
      line = line.slice(end.index + end[0].length);
    }
    // Whole blocks go first, so a BEGIN that is left has no END.
    line = line.replace(PEM_BLOCKS, '[redacted]');
    const before = previous;
    previous = line;
    const begin = PEM_BEGIN.exec(line);
    if (begin) {
      pemLeft = PEM_MAX_LINES;
      previous = '';
      return `${lead}${redactSecrets(line.slice(0, begin.index))}[redacted]`;
    }
    const rest = CUT_KEY.test(before) ? line.replace(/^[A-Za-z0-9_.-]{8,}/, '[redacted]') : line;
    const both = redactSecrets(`${before}\n${rest}`).split('\n');
    return lead + (both.length === 2 ? both[1] : '[redacted]');
  };
}

function tailOf(text, partial = false) {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  if (partial) {
    lines.shift();
    if (!lines.length) return ['(a line too long to show)'];
  }
  return lines.map(lineRedactor()).slice(-RUN_LIMITS.tailLines);
}

function cut(s, max) {
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '')}…`;
}

const bytesOf = (s) => Buffer.byteLength(s);

function cutBytes(s, max) {
  if (bytesOf(s) <= max) return s;
  let kept = '';
  let room = max - bytesOf('…');
  for (const char of s) {
    room -= bytesOf(char);
    if (room < 0) break;
    kept += char;
  }
  return `${kept}…`;
}
const grouped = (n) => String(n).replace(/\B(?=(\d{3})+$)/g, ',');
const plural = (n) => `${grouped(n)} ${n === 1 ? 'line' : 'lines'}`;
const oneLine = (s) => redactSecrets(s).replace(/\s*\n\s*/g, ' ');

function duration(ms) {
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000} h`;
  if (ms % 60_000 === 0) return `${ms / 60_000} m`;
  return ms % 1000 === 0 ? `${ms / 1000} s` : `${ms} ms`;
}

function firstLine(rec, outcome) {
  if (outcome === 'running') return `run ${rec.n}: still running. This is not a result.`;
  if (outcome === 'lost') return `run ${rec.n}: LOST. The run stopped reporting. This is not a result.`;
  const words = {
    passed: 'PASSED', failed: 'FAILED',
    'timed-out': `TIMED OUT (limit ${duration(rec.timeoutMs)})`,
    stopped: rec.signal ? `STOPPED by ${rec.signal}` : 'STOPPED'
  };
  const parts = [words[outcome]];
  if (rec.exitCode !== undefined) parts.push(`exit ${rec.exitCode}`);
  if (rec.endedAt !== undefined) {
    const ms = rec.endedAt - rec.startedAt;
    parts.push(ms < 1000 ? '<1 s' : `${Math.round(ms / 1000)} s`);
  }
  if (rec.lines !== undefined) parts.push(plural(rec.lines));
  return `run ${rec.n}: ${parts.join(', ')}`;
}

/** A failure's ID, shortened to what can be typed back: `--failure` also takes a part. */
const ID_ARGUMENT_CHARS = 100;
const FAILURE_NAME_CHARS = 120;
const FAILURE_AT_CHARS = 100;
/** Room kept for the line that says how many failures aren't named. */
const MORE_BYTES = 40;

/** Double quotes, unless the shell would read something inside them. */
function quoted(arg) {
  return /["$`\\!]/.test(arg) ? `'${arg.replace(/'/g, "'\\''")}'` : `"${arg}"`;
}

/** A field of a failure, from `run.json`, as it may be shown. */
const shownField = (s) => redactSecrets(cleanLine(s)).replace(/\s*\n\s*/g, ' ');

function detailLines(detail) {
  return redactSecrets(detail.split('\n').map(cleanLine).join('\n')).split('\n');
}

/**
 * The failures within `room` bytes: every name first, as many as fit, then the
 * details of the first few.
 */
function failureLines(rec, room) {
  const failures = rec.failures ?? [];
  const total = Math.max(rec.totals?.failed ?? 0, failures.length);
  const full = !rec.totals && failures.length === RUN_LIMITS.failures;
  const title = rec.totals
    ? `${grouped(total)} failing of ${grouped(rec.totals.tests)}:`
    : `${total}${full ? ' or more' : ''} failing:`;
  let left = room - bytesOf(title) - 1 - MORE_BYTES;
  const named = [];
  for (const f of failures) {
    const at = f.at ? `   ${cut(shownField(f.at), FAILURE_AT_CHARS)}` : '';
    const line = `  ${cut(shownField(f.id), FAILURE_NAME_CHARS)}${at}`;
    left -= bytesOf(line) + 1;
    if (left < 0) break;
    named.push(line);
  }
  const details = named.map(() => []);
  for (let i = 0; i < Math.min(named.length, RUN_LIMITS.detailed); i++) {
    for (const text of detailLines(failures[i].detail).slice(0, RUN_LIMITS.detailLines)) {
      const line = `    ${cut(text, TAIL_LINE_CHARS)}`;
      left -= bytesOf(line) + 1;
      if (left < 0) break;
      details[i].push(line);
    }
  }
  const rest = total - named.length;
  return [title, ...named.flatMap((line, i) => [line, ...details[i]]), ...(rest ? [`  … and ${grouped(rest)} more`] : [])];
}

function receiptText(rec, o) {
  const outcome = o.outcome ?? rec.state;
  // A passing receipt has less room, so its own parts are held to bytes.
  const unfinished = outcome === 'running' || outcome === 'lost';
  const failed = !unfinished && !!rec.failures?.length;
  // A passing run that lists failures has something to diagnose after all.
  const small = outcome === 'passed' && !failed;
  const fit = small ? cutBytes : cut;
  const label = rec.label ? `${fit(oneLine(rec.label), LABEL_CHARS)}: ` : '';
  const head = [firstLine(rec, outcome), label + fit(oneLine(rec.command), COMMAND_CHARS)];
  if (failed && outcome === 'passed') head.push('passed, but the output lists failures');
  const foot = [`Full log: ${o.logPath}`];
  if (failed) foot.push(`More: md-run show ${rec.n} --failure ${quoted(Array.from(shownField(rec.failures[0].id)).slice(0, ID_ARGUMENT_CHARS).join(''))}`);
  else if (rec.lines !== 0) foot.push(`More: md-run show ${rec.n} --lines 1-${RUN_LIMITS.showLines}`);
  if (failed) {
    const room = RUN_LIMITS.receiptBytes - bytesOf([...head, ...foot].join('\n')) - 1;
    return [...head, ...failureLines(rec, room), ...foot].join('\n');
  }

  const all = o.tail?.length
    ? redactSecrets(o.tail.map(cleanLine).join('\n')).split('\n').slice(-RUN_LIMITS.tailLines)
    : [];
  const budget = small ? PASSED_RECEIPT_BYTES : RUN_LIMITS.receiptBytes;
  let room = budget - bytesOf([...head, `Last ${RUN_LIMITS.tailLines} lines:`, ...foot].join('\n'));
  const tail = [];
  for (let i = all.length - 1; i >= 0; i--) {
    const line = `  ${cut(all[i], TAIL_LINE_CHARS)}`;
    room -= bytesOf(line) + 1;
    if (room < 0) break;
    tail.unshift(line);
  }
  const title = tail.length === 1 ? 'Last line:' : `Last ${tail.length} lines:`;
  return [...head, ...(tail.length ? [title, ...tail] : []), ...foot].join('\n');
}

const STATES = ['running', 'passed', 'failed', 'timed-out', 'stopped'];
const isText = (v, max) => typeof v === 'string' && v.length <= max;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const isTime = (v) => typeof v === 'number' && Number.isFinite(v);
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function isRunRecord(v) {
  if (!isObject(v)) return false;
  const may = (key, ok) => v[key] === undefined || ok(v[key]);
  return v.v === 1
    && isCount(v.n) && v.n > 0
    && isText(v.workspace, 200) && /^[A-Za-z0-9._-]+$/.test(v.workspace) && !/^\.+$/.test(v.workspace)
    && isText(v.cwd, 4096) && isText(v.command, 8192)
    && isTime(v.startedAt) && isTime(v.timeoutMs) && STATES.includes(v.state)
    && may('label', (x) => isText(x, 500))
    && may('agent', (x) => isText(x, 200))
    && may('commit', (x) => isText(x, 64))
    && may('dirty', (x) => typeof x === 'boolean')
    && may('endedAt', isTime)
    && may('exitCode', Number.isSafeInteger)
    && may('signal', (x) => isText(x, 32))
    && may('lines', isCount) && may('bytes', isCount)
    && may('format', (x) => x === 'node-test')
    && may('totals', (x) => isObject(x) && isCount(x.tests) && isCount(x.failed))
    && may('failures', (x) => Array.isArray(x) && x.length <= RUN_LIMITS.failures && x.every((f) => isObject(f)
      && isText(f.id, 1000) && isText(f.detail, 8192) && isCount(f.line) && (f.at === undefined || isText(f.at, 4096))
      && (f.detailLine === undefined || isCount(f.detailLine))));
}

// ---- The run store: <hive>/runs/<workspace>/<n>/

/** Only the tests set these, to shorten the waits. */
const testMs = (name, normal) => Number(process.env[`MD_RUN_TEST_${name}`]) || normal;
const POLL_MS = 100;
const RECORD_MAX_BYTES = 256 * 1024;
/** How much of the end of a log is read for its last lines. */
const TAIL_BYTES = 64 * 1024;
const COMMAND_STORED_CHARS = 2000;
/** More of one line than this is not looked at. */
const LINE_MAX_BYTES = 64 * 1024;
const SHOW_LINE_CHARS = 2000;
const GREP_MS = 5000;
const LIST_RUNS = 20;
const LIST_LINE_CHARS = 200;
/** How long output is still taken after the command itself has gone. */
const DRAIN_MS = 1000;
/** All the time the app has to answer. */
const ASK_MS = 4500;
const INTERRUPTS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

class Refusal extends Error {
  constructor(message, code = 1) {
    super(message);
    this.exitCode = code;
  }
}
const usage = (message) => new Refusal(message, 2);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function hiveRoot() {
  const root = process.env.HIVE_ROOT;
  if (!root) throw usage('this needs an agent started by the app (HIVE_ROOT is not set)');
  return path.resolve(root);
}

/** Makes a folder for this user only. A link standing where it should be is refused. */
function privateFolder(dir) {
  try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  if (!fs.lstatSync(dir).isDirectory()) throw new Refusal(`${dir} is a link or a file, not a folder`);
  fs.chmodSync(dir, 0o700);
}

const isPlainFile = (file) => {
  try { return fs.lstatSync(file).isFile(); } catch { return false; }
};

/** A regular file's text; null for a link, a pipe, something too large or nothing. */
function readPlain(file, maxBytes) {
  try {
    const stat = fs.lstatSync(file);
    return stat.isFile() && stat.size <= maxBytes ? fs.readFileSync(file, 'utf8') : null;
  } catch { return null; }
}

function writeByRename(file, text) {
  // Not named after the pid: every sandbox on Linux counts its own, so two runs at once can have the same.
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, text, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch { /* it stays */ }
    throw error;
  }
}

function readRecord(dir) {
  const text = readPlain(path.join(dir, 'run.json'), RECORD_MAX_BYTES);
  if (text === null) return null;
  try {
    const rec = JSON.parse(text);
    return isRunRecord(rec) ? rec : null;
  } catch { return null; }
}

function git(cwd, args, timeout) {
  // No pipe for its input: Codex's sandbox on Linux with the network off refuses that one (EPERM).
  const stdio = ['ignore', 'pipe', 'ignore'];
  const r = spawnSync('git', ['--no-optional-locks', ...args], { cwd, timeout, encoding: 'utf8', windowsHide: true, stdio });
  return r.status === 0 && !r.error ? r.stdout.trim() : null;
}

/** One of our own temporary folders. One that stays does no harm. */
function removeFolder(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* it stays */ }
}

/** One name for every worktree of a repository. Outside git, the folder's own. */
function workspaceOf(cwd) {
  const common = git(cwd, ['rev-parse', '--git-common-dir'], 10_000);
  const real = fs.realpathSync(common === null ? cwd : path.resolve(cwd, common));
  let name = path.basename(real);
  if (common !== null) name = name === '.git' ? path.basename(path.dirname(real)) : name.replace(/\.git$/, '');
  const safe = name.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 80) || 'workspace';
  return `${safe}-${createHash('sha256').update(real).digest('hex').slice(0, 6)}`;
}

/** Short enough that the next one is still exact, and still a number `show` takes. */
const USABLE_NUMBER = /^\d{1,11}$/;

function highestNumber(folder) {
  const last = readPlain(path.join(folder, 'last'), 32)?.trim() ?? '';
  const taken = fs.readdirSync(folder).filter((name) => USABLE_NUMBER.test(name)).map(Number);
  return Math.max(USABLE_NUMBER.test(last) ? Number(last) : 0, ...taken, 0);
}

/** Creates the next run's folder. Making it is the claim, so two runs can't share one. */
function claimRun(folder) {
  for (let n = highestNumber(folder) + 1; ; n++) {
    const dir = path.join(folder, String(n));
    try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) {
      if (e.code === 'EEXIST') continue;
      throw e;
    }
    fs.chmodSync(dir, 0o700);
    writeByRename(path.join(folder, 'last'), `${Math.max(n, highestNumber(folder))}\n`);
    return { n, dir };
  }
}

function logTail(dir) {
  let fd;
  try {
    const file = path.join(dir, 'output.log');
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) return [];
    fd = fs.openSync(file, 'r');
    const from = Math.max(0, stat.size - TAIL_BYTES);
    // One byte early, to know whether the window starts at the start of a line.
    const buffer = Buffer.alloc(stat.size - Math.max(0, from - 1));
    const read = fs.readSync(fd, buffer, 0, buffer.length, Math.max(0, from - 1));
    const text = buffer.toString('utf8', from ? 1 : 0, read);
    return tailOf(text, from > 0 && buffer[0] !== 10);
  } catch {
    return [];
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// ---- Reading a run back

const isPlainFolder = (dir) => {
  try { return fs.lstatSync(dir).isDirectory(); } catch { return false; }
};

/** This workspace's folder in the store, or null. Looking makes nothing. */
function workspaceFolder() {
  const runs = path.join(hiveRoot(), 'runs');
  const folder = path.join(runs, workspaceOf(process.cwd()));
  return isPlainFolder(runs) && isPlainFolder(folder) ? folder : null;
}

/** What the record says, unless its supervisor has gone quiet. */
function outcomeNow(dir, record) {
  if (record.state !== 'running') return record.state;
  return beatAge(dir, record.startedAt) > testMs('LOST_MS', RUN_LIMITS.lostMs) ? 'lost' : 'running';
}

function beatAge(dir, since) {
  try {
    const stat = fs.lstatSync(path.join(dir, 'beat'));
    if (stat.isFile()) return Date.now() - stat.mtimeMs;
  } catch { /* none yet, or gone */ }
  return Date.now() - since;
}

/** The log's lines from 1, read a piece at a time. A very long one is cut. */
function* logLines(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const chunk = Buffer.alloc(64 * 1024);
    let parts = [];
    let held = 0;
    let n = 1;
    let capped = false;
    const add = (piece) => {
      const fits = piece.subarray(0, LINE_MAX_BYTES - held);
      if (fits.length < piece.length) capped = true;
      if (fits.length) parts.push(Buffer.from(fits));
      held += fits.length;
    };
    const take = () => {
      const line = { n: n++, text: Buffer.concat(parts).toString('utf8'), capped };
      parts = [];
      held = 0;
      capped = false;
      return line;
    };
    for (let read = fs.readSync(fd, chunk); read > 0; read = fs.readSync(fd, chunk)) {
      const data = chunk.subarray(0, read);
      let from = 0;
      for (let at = data.indexOf(10); at !== -1; at = data.indexOf(10, from)) {
        add(data.subarray(from, at));
        yield take();
        from = at + 1;
      }
      add(data.subarray(from));
    }
    if (held) yield take();
  } finally {
    fs.closeSync(fd);
  }
}

/** A part of a long line, around `at`. */
function windowOf(text, at, capped) {
  const from = text.length > SHOW_LINE_CHARS ? Math.max(0, Math.min(at - 500, text.length - SHOW_LINE_CHARS)) : 0;
  const part = text.slice(from, from + SHOW_LINE_CHARS);
  const more = capped || from + part.length < text.length;
  return `${from ? '…' : ''}${part}${more ? '…' : ''}`;
}

/** Tests lines against a pattern from outside, which may never finish by itself. */
function matcher(expression) {
  let left = testMs('GREP_MS', GREP_MS);
  const script = new vm.Script('texts.map((text) => expression.exec(text)?.index ?? -1)');
  const context = vm.createContext({ expression, texts: [] });
  return (texts) => {
    context.texts = texts;
    const before = Date.now();
    try {
      return script.runInContext(context, { timeout: Math.max(1, left) });
    } catch (e) {
      if (e.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new Refusal('--grep took too long: try a simpler pattern');
      throw e;
    } finally {
      left -= Date.now() - before;
    }
  };
}

/** Prints the asked lines, redacted, until the limit, and says how to get the rest. */
function showLog(file, n, range, pattern) {
  const match = pattern === undefined ? null : matcher(new RegExp(pattern));
  const redact = lineRedactor();
  const out = [];
  let bytes = 0;
  let next = null;
  let capped = false;
  let total = 0;
  let batch = [];
  const flush = () => {
    const found = match ? match(batch.map((line) => line.text)) : batch.map(() => 0);
    for (let i = 0; i < batch.length && next === null; i++) {
      if (found[i] < 0) continue;
      const line = batch[i];
      const text = `${line.n}: ${windowOf(line.text, found[i], line.capped)}`;
      const size = bytesOf(text) + 1;
      if (out.length === RUN_LIMITS.showLines || (out.length && bytes + size > RUN_LIMITS.showBytes)) next = line.n;
      else {
        out.push(text);
        bytes += size;
      }
    }
    batch = [];
  };
  for (const line of logLines(file)) {
    total = line.n;
    if (line.n > range.to || next !== null) break;
    // Lines just above the range are read too: a secret may begin there.
    if (line.n < range.from - PEM_MAX_LINES) continue;
    const text = redact(line.text);
    if (line.n < range.from) continue;
    capped ||= line.capped;
    batch.push({ n: line.n, text, capped: line.capped });
    if (batch.length === 200) flush();
  }
  flush();

  if (next !== null) {
    const end = Math.min(range.to, next + RUN_LIMITS.showLines - 1);
    const rest = pattern === undefined ? `--lines ${next}-${end}`
      : `--grep ${shown(oneLine(pattern))} --lines ${next}-${range.to === Infinity ? '' : range.to}`;
    out.push(`More: md-run show ${n} ${rest}`);
  } else if (!out.length) {
    out.push(match ? 'No lines match.' : `The log has ${plural(total)}.`);
  }
  if (match && capped) out.push(`(Lines over ${LINE_MAX_BYTES / 1024} KB were searched only that far.)`);
  print(out.join('\n'));
}

function parseShow(args) {
  const [number, ...options] = args;
  if (!/^\d{1,12}$/.test(number ?? '')) throw usage('usage: md-run show <n> [--lines A-B] [--grep <pattern>] [--failure <id>]');
  const spec = { n: Number(number), range: undefined, pattern: undefined, failure: undefined };
  for (let i = 0; i < options.length; i += 2) {
    const value = options[i + 1];
    if (options[i] === '--grep' && value !== undefined) spec.pattern = readablePattern(value);
    else if (options[i] === '--lines') spec.range = parseRange(value);
    else if (options[i] === '--failure' && value) spec.failure = value;
    else throw usage(`can't read the option ${cut(oneLine(options[i]), 60)}`);
  }
  if (spec.failure !== undefined && (spec.range !== undefined || spec.pattern !== undefined)) {
    throw usage('--failure goes by itself, without --lines or --grep');
  }
  return spec;
}

function readablePattern(pattern) {
  try { new RegExp(pattern); } catch { throw usage(`--grep can't read the pattern ${cut(oneLine(pattern), 60)}`); }
  return pattern;
}

/** `7`, `200-260` or `200-`. */
function parseRange(text) {
  const found = /^(\d{1,12})(-(\d{0,12}))?$/.exec(text ?? '');
  const from = Number(found?.[1]);
  const to = !found?.[2] ? from : found[3] ? Number(found[3]) : Infinity;
  if (!(from >= 1 && to >= from)) throw usage('--lines takes a line or a range, such as 200-260');
  return { from, to };
}

function show(args) {
  const { n, range, pattern, failure } = parseShow(args);
  const folder = workspaceFolder();
  const dir = folder && path.join(folder, String(n));
  const record = dir && isPlainFolder(dir) ? readRecord(dir) : null;
  if (!record) throw new Refusal(`there is no run ${n} in this workspace`);
  const logPath = path.join(dir, 'output.log');
  if (failure !== undefined) return showFailure(record, n, failure);
  if (range === undefined && pattern === undefined) {
    print(receiptText(record, { logPath, tail: logTail(dir), outcome: outcomeNow(dir, record) }));
    return;
  }
  if (!isPlainFile(logPath)) throw new Refusal(`the log of run ${n} can't be read`);
  showLog(logPath, n, range ?? { from: 1, to: Infinity }, pattern);
}

/** Prints lines until `showBytes`, and says when some were left out. */
function printWithin(lines) {
  let room = RUN_LIMITS.showBytes;
  const fits = lines.findIndex((line) => (room -= bytesOf(line) + 1) < 0);
  print((fits < 0 ? lines : [...lines.slice(0, fits), '…']).join('\n'));
}

/** The failure with this ID, or the only one whose ID holds it. Two tests may share an ID. */
function showFailure(record, n, wanted) {
  const failures = record.failures ?? [];
  if (!failures.length) throw new Refusal('no parsed failures; use --lines or --grep');
  const ids = failures.map((f) => shownField(f.id));
  let chosen = failures.filter((_, i) => ids[i] === wanted);
  if (!chosen.length) {
    const holding = ids.filter((id) => id.includes(wanted));
    if (new Set(holding).size === 1) chosen = failures.filter((_, i) => ids[i] === holding[0]);
    else {
      const unnamed = (record.totals?.failed ?? failures.length) - failures.length;
      printWithin([
        holding.length ? `${holding.length} failures match:` : 'No failure matches. There are:',
        ...(holding.length ? holding : ids).map((id) => `  ${id}`),
        ...(unnamed > 0 ? [`Only the first ${failures.length} are kept, and ${grouped(unnamed)} more failed: use --grep.`] : [])
      ]);
      process.exitCode = 1;
      return;
    }
  }
  printWithin(chosen.flatMap((f) => [
    `${shownField(f.id)}${f.at ? `   ${shownField(f.at)}` : ''}   (line ${f.line} of the log)`,
    ...detailLines(f.detail).map((line) => `    ${line}`),
    `More: md-run show ${n} --lines ${f.detailLine ?? f.line}-${(f.detailLine ?? f.line) + FAILURE_DETAIL_LINES}`
  ]));
}

function list(args) {
  if (args.length) throw usage('usage: md-run list');
  const folder = workspaceFolder();
  const lines = [];
  const numbers = folder ? fs.readdirSync(folder).filter((name) => /^\d{1,12}$/.test(name)).sort((a, b) => b - a) : [];
  for (const name of numbers) {
    const dir = path.join(folder, name);
    const record = isPlainFolder(dir) ? readRecord(dir) : null;
    if (!record) continue;
    const label = record.label ? `${record.label}: ` : '';
    lines.push(cut(`${firstLine(record, outcomeNow(dir, record))}  ${oneLine(label + record.command)}`, LIST_LINE_CHARS));
    if (lines.length === LIST_RUNS) break;
  }
  print(lines.length ? lines.join('\n') : 'No runs in this workspace yet.');
}

// ---- Reading `node --test` output, in its two text formats

/** What is kept of one failure. run.json must stay readable with `failures` full of them. */
const FAILURE_ID_CHARS = 300;
const FAILURE_AT_CHARS_KEPT = 500;
const FAILURE_DETAIL_CHARS = 1500;
const FAILURE_DETAIL_LINES = 40;
/** How many failed lines of a spec tree are remembered while looking for their names. */
const TREE_FAILURES = 5000;
const SUMMARY_KEYS = ['tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo', 'duration_ms'];
/** The first line of an error Node printed, such as for a test file that can't load. */
const ERROR_LINE = /^\w*Error\b/;
/** A line of a stack inside Node itself, which says nothing about the test. */
const NODE_FRAME = /node:[\w/]+:\d+:\d+\)?( \{)?$/;
/** More of a name or a line than this is not redacted: what is kept is far shorter. */
const FAILURE_READ_CHARS = 4000;

/** Calls `done` for each summary block Node ends a run with. `#` in TAP, `ℹ` in spec. */
function summaryReader(done) {
  let mark;
  let values = [];
  return (line) => {
    const found = /^([#ℹ]) (\w+) (\d+(?:\.\d+)?)$/.exec(line);
    if (found && values.length && found[1] === mark && found[2] === SUMMARY_KEYS[values.length]) values.push(Number(found[3]));
    else {
      values = found && found[2] === SUMMARY_KEYS[0] ? [Number(found[3])] : [];
      mark = found?.[1];
    }
    if (values.length !== SUMMARY_KEYS.length) return;
    done(Object.fromEntries(SUMMARY_KEYS.map((key, i) => [key, values[i]])));
    values = [];
  };
}

const unquote = (value) => {
  const found = /^(['"`])([\s\S]*)\1$/.exec(value);
  return found ? found[2].replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c)) : value;
};

/** A TAP test name, and whether a `# TODO` or `# SKIP` follows it. Node writes a `#` of the name as `\#`. */
function tapName(text) {
  let name = '';
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '#') return { name: name.trimEnd(), directive: /^#\s*(TODO|SKIP)/i.test(text.slice(i)) };
    if (text[i] === '\\' && (text[i + 1] === '\\' || text[i + 1] === '#')) i++;
    name += text[i];
  }
  return { name, directive: false };
}

/** Takes TAP lines. Only a failure carrying `failureType` is Node's: other tools print TAP too. */
function tapReader(add) {
  const names = [];
  /** The `not ok` waiting for its `---`, then the block under it. */
  let pending = null;
  let block = null;
  let lastError = '';

  const end = () => {
    if (!block) return;
    const { keys, path: names, line } = block;
    block = null;
    const type = keys.failureType && unquote(keys.failureType[0]);
    if (!type || type === 'subtestsFailed') return;
    const detail = unquote((keys.error ?? []).join('\n').trimEnd()).split('\n');
    // A file that failed to load says only "test failed": what it printed says why.
    if (keys.exitCode && lastError) detail.push(lastError);
    const frame = keys.stack?.find((l) => l && !NODE_FRAME.test(l));
    if (frame) detail.push(`at ${frame.trim()}`);
    lastError = '';
    add(names, keys.location && unquote(keys.location[0]), detail, line);
  };

  /** True when the line belongs to a failure's block, so nothing else reads it. */
  const read = (line, n) => {
    if (block) {
      const { pad } = block;
      if (line.startsWith(pad)) {
        const rest = line.slice(pad.length);
        if (rest === '...') { end(); return true; }
        const key = /^([A-Za-z_]\w*):(?: (.*))?$/.exec(rest);
        if (key) block.value = block.keys[key[1]] = key[2] === undefined || key[2] === '|-' ? [] : [key[2]];
        else if (block.value?.length < FAILURE_DETAIL_LINES * 2) block.value.push(rest.slice(2));
        return true;
      }
      if (!line.trim()) return true;
      end();
    }
    if (pending) {
      const opens = line === `${pending.pad}---`;
      if (opens) block = pending;
      pending = null;
      if (opens) return true;
    }
    const subtest = /^((?: {4})*)# Subtest: (.*)$/.exec(line);
    if (subtest) {
      names.length = subtest[1].length / 4;
      names.push(tapName(subtest[2]).name);
      return true;
    }
    const result = /^((?: {4})*)(not )?ok \d+(?: - (.*))?$/.exec(line);
    if (result) {
      const { name, directive } = tapName(result[3] ?? '');
      if (result[2] && !directive) {
        pending = { pad: `${result[1]}  `, path: [...names.slice(0, result[1].length / 4), name], line: n, keys: {} };
      } else lastError = '';
      return true;
    }
    const comment = /^\s*# (.*)$/.exec(line);
    if (comment && ERROR_LINE.test(comment[1])) lastError = comment[1];
    return false;
  };
  return { read, end };
}

/** `name (1.2ms) # TODO` */
function specName(text) {
  const found = /^(.*) \(\d+(?:\.\d+)?ms\)( # .*)?$/.exec(text);
  return found ? { name: found[1], directive: found[2] !== undefined } : { name: text, directive: false };
}

const DURATION = /\(\d+(?:\.\d+)?ms\)( # .*)?$/;
/** A name may hold line breaks: this many lines are joined while looking for its end. */
const NAME_LINES = 20;

/**
 * Takes a line that may go on from a name, and says whether it did. The name is
 * whole at the line with the duration, and is written as TAP writes it.
 */
function joinName(open, line) {
  if (open.parts.length >= NAME_LINES) return false;
  open.parts.push(line);
  if (DURATION.test(line)) open.whole = open.parts.join('\\n');
  return true;
}

/** A tree line's parts, or null: what is before its mark, the spaces next to it, the mark and the text. */
function markedLine(line) {
  const at = line.search(/[▶✔✖⚠﹣] /);
  if (at < 0) return null;
  let from = at;
  while (from > 0 && line[from - 1] === ' ') from--;
  return { before: line.slice(0, from), spaces: at - from, mark: line[at], text: line.slice(at + 2) };
}

/**
 * Takes spec lines. The tree at the top gives a failure's suites and first
 * line; "failing tests" at the end gives its place and detail, in the same order.
 */
function specReader(add) {
  let tree = [];
  /** The suites whose opening line was seen. */
  const opened = new Set();
  let pointer = 0;
  /** A tree line whose name may go on below. */
  let open = null;
  let over = false;
  /** This run's failures have been listed, so a `test at` belongs to them. */
  let listed = false;
  let section = false;
  let entry = null;
  let place;
  let lastError = '';

  /**
   * A test or a suite's closing line. What was indented further just above it is
   * inside it. Without a duration it must have been opened, or a line that a
   * test printed would pass for a suite.
   */
  const treeLine = ({ mark, indent, parts, whole, n }) => {
    if (over) { tree = []; opened.clear(); over = false; }
    const { name, directive } = specName(whole ?? parts[0]);
    if (mark === '▶') {
      if (opened.size < TREE_FAILURES) opened.add(name);
      return;
    }
    const suite = whole !== undefined || opened.has(name);
    for (let i = tree.length - 1; suite && i >= 0 && tree[i].indent > indent; i--) {
      tree[i].path.unshift(name);
      tree[i].indent = indent;
    }
    if (mark === '✖' && !directive && tree.length < TREE_FAILURES) {
      tree.push({ name, path: [name], indent, line: n, error: lastError });
    }
    lastError = '';
  };
  /** The waiting line ends here. After other text, only a whole one is believed. */
  const settle = () => {
    if (open && (open.whole || !open.prefixed)) treeLine(open);
    open = null;
  };

  /** No duration came: the name was its first line, and what is indented under it is the detail. */
  const nameEnds = () => {
    entry.detail.push(...entry.parts.slice(1).filter((l) => l.startsWith('  ')).map((l) => l.slice(2)));
    entry.whole = entry.parts[0];
  };

  const end = () => {
    settle();
    if (!entry) return;
    if (entry.whole === undefined) nameEnds();
    const { whole, at, line, detailLine, detail } = entry;
    entry = null;
    const { name, directive } = specName(whole);
    if (directive) return;
    let found = pointer;
    while (found < tree.length && tree[found].name !== name) found++;
    const node = tree[found];
    if (node) pointer = found + 1;
    while (detail.length && !detail[detail.length - 1].trim()) detail.pop();
    const why = detail.filter((l) => !NODE_FRAME.test(l));
    if (why.length === 1) why[0] = unquote(why[0]);
    if (why[0] === 'test failed' && node?.error) why.push(node.error);
    add(node?.path ?? [name], at, why, node?.line ?? line, detailLine);
  };

  /** True when the line was one of the list at the end. */
  const listLine = (line, n) => {
    if (entry && entry.whole === undefined && line && !line.startsWith('test at ')) {
      if (joinName(entry, line)) return true;
      nameEnds();
    }
    if (entry && line.startsWith('  ')) {
      if (entry.detail.length < FAILURE_DETAIL_LINES * 2) entry.detail.push(line.slice(2));
      return true;
    }
    end();
    if (!line) return true;
    const where = /^test at (.*)$/.exec(line);
    if (where) { place = { at: where[1], n }; return true; }
    const head = /^[✖⚠] (.*)$/.exec(line);
    if (!head) return false;
    entry = { parts: [head[1]], whole: DURATION.test(head[1]) ? head[1] : undefined, at: place?.at, line: n, detailLine: place?.n ?? n, detail: [] };
    place = undefined;
    return true;
  };

  const read = (line, n) => {
    if (line === '✖ failing tests:') {
      end();
      section = listed = over;
      pointer = 0;
      return;
    }
    // Something unexpected may have ended the list early: pick it up again.
    if (!section && listed && line.startsWith('test at ')) section = true;
    if (section) {
      if (listLine(line, n)) return;
      section = false;
    }
    const found = markedLine(line);
    if (!found) {
      if (open && !open.whole && line && !line.startsWith('ℹ ') && joinName(open, line)) return;
      settle();
      if (ERROR_LINE.test(line)) lastError = line;
      return;
    }
    settle();
    const { before, spaces, mark, text } = found;
    open = {
      mark, n, parts: [text], prefixed: !!before,
      // Text before the mark may end in a space of its own: indents are even.
      indent: before ? spaces - (spaces % 2) : spaces,
      whole: DURATION.test(text) ? text : undefined
    };
    if (open.whole || mark === '▶') settle();
  };
  /** A summary ends the run's tree. */
  const summed = () => {
    over = true;
    listed = false;
  };
  return { read, end, summed };
}

/** `file:line:column` as `file:line`, from the run's folder when it's inside it. */
function placeOf(location, cwd) {
  let file = location.replace(/:(\d+):\d+$/, ':$1');
  if (file.startsWith('file://')) file = file.replace(/^file:\/\//, '');
  const inside = path.isAbsolute(file) ? path.relative(cwd, file) : '';
  return inside && !inside.startsWith('..') && !path.isAbsolute(inside) ? inside : file;
}

/** A failure as `run.json` keeps it: redacted first, then cut. */
function keptFailure(cwd, names, at, detail, line, detailLine) {
  const redact = lineRedactor();
  const read = (text) => text.slice(0, FAILURE_READ_CHARS);
  return {
    id: cut(oneLine(read(names.join(' > '))), FAILURE_ID_CHARS),
    ...(at ? { at: cut(oneLine(read(placeOf(at, cwd))), FAILURE_AT_CHARS_KEPT) } : {}),
    detail: cut(detail.slice(0, FAILURE_DETAIL_LINES).map((l) => redact(read(l).trimEnd())).join('\n'), FAILURE_DETAIL_CHARS),
    line,
    ...(detailLine ? { detailLine } : {})
  };
}

/**
 * What a log says `node --test` found: `format`, `totals` and `failures` of a
 * record, or nothing when the output isn't Node's. A part that doesn't read
 * right is left out, and a whole that contradicts itself is left alone.
 */
function readNodeTest(file, cwd, tick = () => {}) {
  const failures = [];
  let failed = 0;
  let tests = 0;
  let reported = 0;
  let summaries = 0;
  const add = (...failure) => {
    failed++;
    if (failures.length < RUN_LIMITS.failures) failures.push(keptFailure(cwd, ...failure));
  };
  const tap = tapReader(add);
  const spec = specReader(add);
  const summary = summaryReader((s) => {
    summaries++;
    tests += s.tests;
    reported += s.fail + s.cancelled;
    spec.summed();
  });
  for (const { n, text } of logLines(file)) {
    if (n % 10_000 === 0) tick();
    const line = cleanLine(text);
    if (tap.read(line, n)) continue;
    summary(line);
    spec.read(line, n);
  }
  tap.end();
  spec.end();
  if (!summaries && !failed) return {};
  if (reported > 0 && !failed) return {};
  return {
    format: 'node-test',
    ...(summaries ? { totals: { tests: Math.max(tests, failed), failed } } : {}),
    failures
  };
}

/** The parser must not be able to lose a run: whatever goes wrong, the format is unknown. */
function testResults(file, cwd, tick) {
  try {
    if (process.env.MD_RUN_TEST_PARSER_THROWS) throw new Error('asked to');
    return fs.lstatSync(file).isFile() ? readNodeTest(file, cwd, tick) : {};
  } catch {
    return {};
  }
}

// ---- The supervisor

const shown = (arg) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, "'\\''")}'`);

/** The command's output goes to the log as it comes, and is counted on the way. */
function logWriter(file) {
  const fd = fs.openSync(file, 'wx', 0o600);
  const seen = { bytes: 0, newlines: 0, last: 10 };
  return {
    write(chunk) {
      if (!chunk.length) return;
      seen.bytes += chunk.length;
      for (let at = chunk.indexOf(10); at !== -1; at = chunk.indexOf(10, at + 1)) seen.newlines++;
      seen.last = chunk[chunk.length - 1];
      try {
        for (let done = 0; done < chunk.length;) done += fs.writeSync(fd, chunk, done);
      } catch { /* a full disk must not take the command down */ }
    },
    close() {
      fs.closeSync(fd);
      return { bytes: seen.bytes, lines: seen.newlines + (seen.last === 10 ? 0 : 1) };
    }
  };
}

/**
 * A pipe that isn't a socket, for Linux: Node's own pipes are, and in Codex's sandbox with the network off whatever a
 * Node program writes to one is lost, without an error on either side. Null when it can't be made.
 */
function namedPipe(take) {
  let dir;
  let from;
  let end;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-run-pipe-'));
    const file = path.join(dir, 'out');
    if (spawnSync('mkfifo', ['-m', '600', file], { stdio: 'ignore' }).status !== 0) return null;
    from = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    end = fs.openSync(file, fs.constants.O_WRONLY);
  } catch {
    if (from !== undefined) fs.closeSync(from);
    return null;
  } finally {
    // It needs no name once both ends are open.
    if (dir) removeFolder(dir);
  }
  const chunk = Buffer.alloc(64 * 1024);
  return {
    end,
    /** Take what is there. True once nobody can write to it any more. */
    drain() {
      // Not for ever: a command that never stops writing must not keep the timer and the signals waiting.
      for (const until = Date.now() + POLL_MS; Date.now() < until;) {
        let read;
        try { read = fs.readSync(from, chunk); } catch (error) {
          if (error.code === 'EAGAIN') return false;
          throw error;
        }
        if (!read) return true;
        take(chunk.subarray(0, read));
      }
      return false;
    },
    close: () => fs.closeSync(from)
  };
}

/**
 * The command in a process group of its own, so that ending it ends what it
 * started. `stop` may be called at any time, before the start too.
 */
function commandGroup() {
  const graceMs = testMs('KILL_GRACE_MS', RUN_LIMITS.killGraceMs);
  let group;
  let why = null;
  let killAt;

  const signalGroup = (signal) => {
    if (process.platform === 'win32') spawnSync('taskkill', ['/T', '/F', '/PID', String(group)], { windowsHide: true });
    else try { process.kill(-group, signal); } catch { /* nobody left */ }
  };
  const groupAlive = () => {
    try { process.kill(-group, 0); return true; } catch { return false; }
  };
  const end = () => {
    killAt = Date.now() + graceMs;
    signalGroup('SIGTERM');
    setTimeout(signalGroup, graceMs, 'SIGKILL').unref();
  };

  return {
    stop(reason) {
      if (why) return;
      why = reason;
      if (group) end();
    },
    async run(spec, log) {
      if (why) return { why };
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      // Whatever runs md-run in here needs its result, not a hand-off.
      delete env.MD_RUN_WAIT_MS;
      const [file, ...args] = spec.argv;
      const limit = setTimeout(() => this.stop('timed-out'), spec.timeoutMs);
      const result = await new Promise((resolve) => {
        const failed = (error) => {
          const missing = error.code === 'ENOENT';
          log.write(Buffer.from(`md-run: ${missing ? 'command not found' : `can't run (${error.code})`}: ${file}\n`));
          resolve({ code: missing ? 127 : 126 });
        };
        let child;
        let own;
        try {
          if (process.platform === 'linux' || process.env.MD_RUN_TEST_NAMED_PIPE) own = namedPipe((chunk) => log.write(chunk));
          const out = own ? own.end : 'pipe';
          child = spawn(file, args, { env, stdio: ['ignore', out, out], detached: true });
        } catch (error) {
          failed(error);
          return;
        }
        child.on('error', failed);
        if (child.pid === undefined) return;
        group = child.pid;
        if (own) {
          // The command has its own copy. With this one open, its end would never be seen.
          fs.closeSync(own.end);
          let exited;
          child.on('exit', (code, signal) => { exited = { code, signal, at: Date.now() }; });
          const reading = setInterval(() => {
            const over = own.drain();
            // Something the command left behind may hold the pipe open for good.
            if (!exited || !(over || Date.now() - exited.at > DRAIN_MS)) return;
            clearInterval(reading);
            own.close();
            resolve(exited);
          }, 10);
          return;
        }
        child.stdout.on('data', (chunk) => log.write(chunk));
        child.stderr.on('data', (chunk) => log.write(chunk));
        // Something the command left behind may hold the pipes open for good.
        child.on('exit', () => setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); }, DRAIN_MS).unref());
        child.on('close', (code, signal) => resolve({ code, signal }));
      });
      clearTimeout(limit);
      if (!why) return result;
      // The first process has gone; the rest of its group may not have.
      while (group && groupAlive() && Date.now() < killAt + 5000) {
        if (Date.now() >= killAt) signalGroup('SIGKILL');
        await sleep(50);
      }
      return { why };
    }
  };
}

/** How the run ended: by the clock or a stop first, else by the command's own exit. */
function endOf({ why, code, signal }) {
  if (why === 'timed-out') return { state: why, exitCode: 124 };
  const killedBy = why ? 'SIGTERM' : signal;
  if (killedBy) return { state: 'stopped', signal: killedBy, exitCode: 128 + os.constants.signals[killedBy] };
  return { state: code === 0 ? 'passed' : 'failed', exitCode: code };
}

/**
 * The first line on stdin, by plain reads. The other end is a socket, and on Linux in Codex's sandbox with the network
 * off `process.stdin` sees that end at once. The front process writes the line before anything else, so this is short.
 */
async function firstInputLine() {
  const chunk = Buffer.alloc(64 * 1024);
  let text = Buffer.alloc(0);
  for (;;) {
    let read;
    try { read = fs.readSync(0, chunk); } catch (error) {
      if (error.code !== 'EAGAIN') throw error;
      await sleep(10);
      continue;
    }
    if (!read) throw new Error('nothing to run');
    text = Buffer.concat([text, chunk.subarray(0, read)]);
    const end = text.indexOf(10);
    if (end !== -1) return text.toString('utf8', 0, end);
  }
}

/** Is the process that started this one still there? Its pid can be used again, but nobody else becomes a parent. */
function isRunning(front) {
  if (process.platform !== 'win32') return process.ppid === front;
  // Windows keeps the number of a parent that has gone.
  try { process.kill(front, 0); return true; } catch { return false; }
}

async function supervise(dir, front) {
  // Another agent can swap the folder or a file in it for a link. Everything is
  // written by rename, which replaces a link, and only while the folder is where it was.
  if (!isPlainFolder(dir)) throw new Error('the run folder is a link');
  const home = fs.realpathSync(dir);
  const write = (name, text) => {
    if (fs.realpathSync(dir) !== home) throw new Error('the run folder was moved');
    writeByRename(path.join(dir, name), text);
  };
  const touch = () => { try { write('beat', ''); } catch { /* the folder is gone */ } };
  touch();
  setInterval(touch, testMs('BEAT_MS', RUN_LIMITS.beatMs)).unref();

  const command = commandGroup();
  const stop = () => command.stop('stopped');
  for (const signal of INTERRUPTS) process.on(signal, stop);
  const cancel = path.join(dir, 'cancel');
  // When the front process goes before handing the run over, nobody will read the result.
  const left = () => !isRunning(front) && !fs.existsSync(path.join(dir, 'handed'));
  // With the folder gone, nobody can be told how it ended.
  setInterval(() => { if (fs.existsSync(cancel) || !fs.existsSync(dir) || left()) stop(); }, POLL_MS).unref();

  const spec = JSON.parse(await firstInputLine());

  const record = {
    v: 1, n: spec.n, workspace: spec.workspace, cwd: process.cwd(),
    command: cut(redactSecrets(spec.argv.map(shown).join(' ')), COMMAND_STORED_CHARS),
    ...(process.env.AGENT_ID ? { agent: process.env.AGENT_ID.slice(0, 200) } : {}),
    ...(spec.label ? { label: cut(redactSecrets(spec.label), LABEL_CHARS) } : {}),
    startedAt: Date.now(), timeoutMs: spec.timeoutMs, state: 'running'
  };
  const commit = git(process.cwd(), ['rev-parse', '--short=12', 'HEAD'], 2000);
  const status = git(process.cwd(), ['status', '--porcelain'], 2000);
  if (commit !== null) record.commit = commit;
  if (status !== null) record.dirty = status !== '';
  const save = () => write('run.json', `${JSON.stringify(record)}\n`);
  const log = logWriter(path.join(dir, 'output.log'));
  save();

  if (fs.existsSync(cancel)) stop();
  const result = await command.run(spec, log);
  Object.assign(record, log.close(), { endedAt: Date.now() }, endOf(result));
  Object.assign(record, testResults(path.join(dir, 'output.log'), record.cwd, touch));
  save();
  process.exit(0);
}

// ---- The front process

function parseRun(args) {
  const split = args.indexOf('--');
  if (split === -1) throw usage('put -- before the command: md-run [--timeout 30m] [--label "..."] -- <command>');
  const spec = { argv: args.slice(split + 1), timeoutMs: RUN_LIMITS.defaultTimeoutMs, label: undefined };
  if (!spec.argv.length) throw usage('no command after --');
  for (let i = 0; i < split; i += 2) {
    const value = i + 1 < split ? args[i + 1] : undefined;
    if (args[i] === '--timeout') spec.timeoutMs = parseDuration(value);
    else if (args[i] === '--label' && value !== undefined) spec.label = value;
    else throw usage(`can't read the option ${cut(oneLine(args[i]), 60)}`);
  }
  return spec;
}

function parseDuration(text) {
  const found = /^(\d+(?:\.\d+)?)(s|m|h)$/.exec(text ?? '');
  const ms = found ? Math.round(Number(found[1]) * { s: 1000, m: 60_000, h: 3_600_000 }[found[2]]) : 0;
  if (!(ms > 0)) throw usage('--timeout takes a time such as 90s, 30m or 2h');
  if (ms > RUN_LIMITS.maxTimeoutMs) throw usage(`the longest --timeout is ${duration(RUN_LIMITS.maxTimeoutMs)}`);
  return ms;
}

/**
 * Waits for the record to reach an end. A supervisor that has been quiet too
 * long, and still is a while later, is dead: a computer that slept gets that
 * while to wake it. `handOver` says when the run has become the app's to report.
 */
async function outcomeOf(dir, since, handOver) {
  let quietSince;
  for (;;) {
    const record = readRecord(dir);
    if (record && record.state !== 'running') return { record, outcome: record.state };
    if (record && handOver()) return { record, outcome: 'handed' };
    if (beatAge(dir, since) <= testMs('LOST_MS', RUN_LIMITS.lostMs)) quietSince = undefined;
    else if (quietSince === undefined) quietSince = Date.now();
    else if (Date.now() - quietSince >= testMs('LOST_RECHECK_MS', RUN_LIMITS.lostRecheckMs)) return { record, outcome: 'lost' };
    await sleep(POLL_MS);
  }
}

/** Only a broker on this computer is ever sent the token. */
function brokerFrom(url, token) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) || !u.port) return null;
    return typeof token === 'string' && token ? { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port), token } : null;
  } catch { return null; }
}

/** The app writes this again when it restarts, and the environment stays old. */
function brokerFromFile() {
  try {
    const { url, token } = JSON.parse(fs.readFileSync(path.join(process.env.AGENT_DIR, '.broker'), 'utf8'));
    return brokerFrom(url, token);
  } catch { return null; }
}

/** Inside a Claude Code sandbox on Linux the sandbox has a network of its own: go through its proxy. */
function viaSandboxProxy(options) {
  const raw = process.env.HTTP_PROXY || process.env.http_proxy;
  if (process.platform !== 'linux' || process.env.SANDBOX_RUNTIME !== '1' || !raw) return options;
  let proxy;
  try { proxy = new URL(raw); } catch { return options; }
  const target = `${options.host.includes(':') ? `[${options.host}]` : options.host}:${options.port}`;
  const headers = { ...options.headers, host: target };
  if (proxy.username) {
    const pair = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
    headers['proxy-authorization'] = `Basic ${Buffer.from(pair).toString('base64')}`;
  }
  return { ...options, host: proxy.hostname.replace(/^\[|\]$/g, ''), port: Number(proxy.port) || 80, path: `http://${target}${options.path}`, headers };
}

/** One request to the app. Gives the status and body, or `stale` when that isn't the app any more. */
function post(broker, route, body, ms) {
  return new Promise((resolve) => {
    const text = JSON.stringify(body);
    const headers = { 'x-md-broker-token': broker.token, 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) };
    const request = http.request(viaSandboxProxy({ method: 'POST', host: broker.host, port: broker.port, path: route, headers }), (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', () => resolve({}));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* not the app */ }
        resolve({ status: res.statusCode, json, stale: res.statusCode === 401 || res.statusCode === 502 });
      });
    });
    const late = setTimeout(() => { resolve({}); request.destroy(); }, ms);
    late.unref();
    // An answer nobody waits for any more must not keep md-run here.
    request.on('socket', (socket) => socket.unref());
    request.on('error', () => resolve({ stale: true }));
    request.on('close', () => clearTimeout(late));
    request.end(text);
  });
}

/** Asks the app to report this run. Anything but a clear yes is a no. */
async function appWatches(run) {
  const until = Date.now() + ASK_MS;
  let answer = { stale: true };
  for (const broker of [brokerFrom(process.env.MD_BROKER_URL, process.env.MD_BROKER_TOKEN), brokerFromFile()]) {
    if (broker && answer.stale) answer = await post(broker, '/runs/watch', run, Math.max(1, until - Date.now()));
  }
  return answer.status === 200 && answer.json?.watching === true;
}

/**
 * A function to call while waiting. Once the wait is over it asks the app, one
 * time, and it returns true when the run has been handed over.
 */
function handOff(dir, run, startedAt) {
  const waitMs = Number(process.env.MD_RUN_WAIT_MS);
  let asked = !(waitMs > 0);
  let accepted = false;
  return () => {
    if (!asked && Date.now() - startedAt >= waitMs) {
      asked = true;
      appWatches(run).then((yes) => { accepted = yes; }, () => {});
    }
    if (!accepted) return false;
    // An agent may have put something else there: only a file counts, for the app too.
    const handed = path.join(dir, 'handed');
    try { fs.writeFileSync(handed, '', { mode: 0o600, flag: 'wx' }); } catch { /* there already, or the disk is full */ }
    accepted = isPlainFile(handed);
    return accepted;
  };
}

async function front(args) {
  const spec = parseRun(args);
  const runs = path.join(hiveRoot(), 'runs');
  const workspace = workspaceOf(process.cwd());
  privateFolder(runs);
  privateFolder(path.join(runs, workspace));
  const { n, dir } = claimRun(path.join(runs, workspace));

  for (const signal of INTERRUPTS) {
    process.on(signal, () => {
      if (!isPlainFile(path.join(dir, 'handed'))) {
        try { fs.writeFileSync(path.join(dir, 'cancel'), '', { mode: 0o600, flag: 'wx' }); } catch { /* asked already */ }
      }
      process.exit(128 + os.constants.signals[signal]);
    });
  }
  const startedAt = Date.now();
  const supervisor = spawn(process.execPath, [__filename, '--supervise', dir, String(process.pid)], { detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
  supervisor.on('error', () => {});
  supervisor.stdin.on('error', () => {});
  supervisor.stdin.write(`${JSON.stringify({ ...spec, n, workspace })}\n`);
  supervisor.unref();

  const { record, outcome } = await outcomeOf(dir, startedAt, handOff(dir, { workspace, n }, startedAt));
  if (outcome === 'handed') {
    print(`run ${n}: still running after ${Math.round((Date.now() - startedAt) / 1000)} s. This is not a result.\n`
      + "You'll get one message when it ends. Don't check on it. Go on with other work or end your turn.");
    supervisor.stdin.destroy();
    process.exitCode = 75;
    return;
  }
  // A supervisor that died at once left no record to speak of.
  const known = record ?? {
    v: 1, n, workspace, cwd: process.cwd(), command: spec.argv.map(shown).join(' '),
    startedAt, timeoutMs: spec.timeoutMs, state: 'running'
  };
  print(receiptText(known, { logPath: path.join(dir, 'output.log'), tail: logTail(dir), outcome }));
  supervisor.stdin.destroy();
  process.exitCode = outcome === 'lost' ? 1 : known.exitCode ?? 1;
}

const print = (text) => process.stdout.write(`${text}\n`);

async function main(args) {
  // A supervisor that can't go on must not stay, or its beat would keep the run alive.
  if (args[0] === '--supervise') return supervise(args[1], Number(args[2]) || process.ppid).catch(() => process.exit(1));
  if (args[0] === 'show') return show(args.slice(1));
  if (args[0] === 'list') return list(args.slice(1));
  return front(args);
}

module.exports = { RUN_LIMITS, redactSecrets, tailOf, receiptText, isRunRecord };

if (require.main === module) {
  // A reader that stops early (`| head`) is not a failure.
  process.stdout.on('error', () => {});
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`md-run: ${error.message.replace(/\s*\n\s*/g, ' ')}\n`);
    process.exitCode = error.exitCode ?? 1;
  });
}
