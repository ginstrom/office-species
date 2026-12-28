/**
 * What `md-run` records about a command it ran, and what an agent is told about
 * it. Main uses this for the message about a handed-off run.
 *
 * LOCKSTEP: resources/md-run.cjs can't import TypeScript, so it has its own copy
 * of this and of redactSecrets.ts. test/md-run.test.cjs runs both on the same
 * inputs: change them together.
 */
import { redactSecrets } from './redactSecrets';

export interface RunRecord {
  v: 1; n: number; workspace: string; cwd: string;
  command: string;            // redacted
  agent?: string;             // whose shell it ran in
  label?: string;
  commit?: string; dirty?: boolean;
  startedAt: number; endedAt?: number; timeoutMs: number;
  state: 'running' | 'passed' | 'failed' | 'timed-out' | 'stopped';
  exitCode?: number; signal?: string;
  lines?: number; bytes?: number;
  format?: 'node-test';       // absent: unknown
  totals?: { tests: number; failed: number };
  /** `line`: where a failure starts in the log. `detailLine`: where its detail does, when elsewhere. */
  failures?: { id: string; at?: string; detail: string; line: number; detailLine?: number }[];
}

export type RunOutcome = RunRecord['state'] | 'lost';

export const RUN_LIMITS = {
  receiptBytes: 4096, failures: 30, detailed: 3, detailLines: 12, tailLines: 20,
  showLines: 200, showBytes: 16384, beatMs: 10_000, killGraceMs: 10_000,
  lostMs: 60_000, lostRecheckMs: 30_000, defaultTimeoutMs: 1_800_000, maxTimeoutMs: 14_400_000
} as const;

/** A passing run has nothing to diagnose, so its receipt is smaller. */
const PASSED_RECEIPT_BYTES = 1024;
const COMMAND_CHARS = 300;
const LABEL_CHARS = 80;
const TAIL_LINE_CHARS = 200;
/** A PEM block is shorter than this, so a BEGIN with no END stops hiding lines here. */
const PEM_MAX_LINES = 200;
/** One unbroken word longer than this is cut: the key=value rule takes minutes on a huge one. */
const LONG_WORD_CHARS = 4096;
const LONG_WORD = /[A-Za-z0-9_-]{4097,}/g;

const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b./g;
const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const PEM_END = /-----END [A-Z0-9 ]*PRIVATE KEY-----/;
const PEM_BLOCKS = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
/** A line that ends inside a key: the rest of the key starts the next line. */
const CUT_KEY = /(?<![A-Za-z0-9_-])(?:sk-(?:ant-)?|xox[bpaors]-|xapp-|gh[posru]_|github_pat_|AKIA|AIza|eyJ)[A-Za-z0-9_.-]{4,}$/;

/** A line as a terminal would leave it, so colour codes can't split a key. */
function cleanLine(line: string): string {
  const s = line.replace(ANSI, '').replace(/\r+$/, '');
  return s.slice(s.lastIndexOf('\r') + 1).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    .replace(LONG_WORD, (word) => word.slice(0, LONG_WORD_CHARS));
}

/** Redacts a log line by line, remembering enough to catch a secret that spans lines. */
function lineRedactor(): (raw: string) => string {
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
    // One line back means something matched across the two.
    return lead + (both.length === 2 ? both[1] : '[redacted]');
  };
}

/** The last lines of the end of a log. `partial`: the text starts in the middle of a line. */
export function tailOf(text: string, partial = false): string[] {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  if (partial) {
    lines.shift();
    if (!lines.length) return ['(a line too long to show)'];
  }
  return lines.map(lineRedactor()).slice(-RUN_LIMITS.tailLines);
}

function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '')}…`;
}

const bytesOf = (s: string): number => new TextEncoder().encode(s).length;

export function cutBytes(s: string, max: number): string {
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
const grouped = (n: number): string => String(n).replace(/\B(?=(\d{3})+$)/g, ',');
const plural = (n: number): string => `${grouped(n)} ${n === 1 ? 'line' : 'lines'}`;

function duration(ms: number): string {
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000} h`;
  if (ms % 60_000 === 0) return `${ms / 60_000} m`;
  return ms % 1000 === 0 ? `${ms / 1000} s` : `${ms} ms`;
}

function firstLine(rec: RunRecord, outcome: RunOutcome): string {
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
function quoted(arg: string): string {
  return /["$`\\!]/.test(arg) ? `'${arg.replace(/'/g, "'\\''")}'` : `"${arg}"`;
}

/** A field of a failure, from `run.json`, as it may be shown. */
const shownField = (s: string): string => redactSecrets(cleanLine(s)).replace(/\s*\n\s*/g, ' ');

function detailLines(detail: string): string[] {
  return redactSecrets(detail.split('\n').map(cleanLine).join('\n')).split('\n');
}

/**
 * The failures within `room` bytes: every name first, as many as fit, then the
 * details of the first few.
 */
function failureLines(rec: RunRecord, room: number): string[] {
  const failures = rec.failures ?? [];
  const total = Math.max(rec.totals?.failed ?? 0, failures.length);
  const full = !rec.totals && failures.length === RUN_LIMITS.failures;
  const title = rec.totals
    ? `${grouped(total)} failing of ${grouped(rec.totals.tests)}:`
    : `${total}${full ? ' or more' : ''} failing:`;
  let left = room - bytesOf(title) - 1 - MORE_BYTES;
  const named: string[] = [];
  for (const f of failures) {
    const at = f.at ? `   ${cut(shownField(f.at), FAILURE_AT_CHARS)}` : '';
    const line = `  ${cut(shownField(f.id), FAILURE_NAME_CHARS)}${at}`;
    left -= bytesOf(line) + 1;
    if (left < 0) break;
    named.push(line);
  }
  const details: string[][] = named.map(() => []);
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

/** `md-run`'s answer about a run. Redacted, and never longer than its limit. */
export function receiptText(rec: RunRecord, o: { logPath: string; tail?: string[]; outcome?: RunOutcome }): string {
  const outcome = o.outcome ?? rec.state;
  const oneLine = (s: string): string => redactSecrets(s).replace(/\s*\n\s*/g, ' ');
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
  if (failed) foot.push(`More: md-run show ${rec.n} --failure ${quoted(Array.from(shownField(rec.failures![0].id)).slice(0, ID_ARGUMENT_CHARS).join(''))}`);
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
  const tail: string[] = [];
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
const isText = (v: unknown, max: number): boolean => typeof v === 'string' && v.length <= max;
const isCount = (v: unknown): boolean => Number.isSafeInteger(v) && (v as number) >= 0;
const isTime = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Is this a `run.json` to believe? Agents can write it, so every field is checked. */
export function isRunRecord(v: unknown): v is RunRecord {
  if (!isObject(v)) return false;
  const may = (key: string, ok: (x: unknown) => boolean): boolean => v[key] === undefined || ok(v[key]);
  return v.v === 1
    && isCount(v.n) && (v.n as number) > 0
    && isText(v.workspace, 200) && /^[A-Za-z0-9._-]+$/.test(v.workspace as string) && !/^\.+$/.test(v.workspace as string)
    && isText(v.cwd, 4096) && isText(v.command, 8192)
    && isTime(v.startedAt) && isTime(v.timeoutMs) && STATES.includes(v.state as string)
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
