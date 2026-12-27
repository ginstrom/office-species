/**
 * What Ask Me says before a temp starts on something the allowed levels don't cover, and the lines
 * agents read about levels (docs/designs/cost-and-context.md, 4.2 and 4.3).
 *
 * The card is drawn as Markdown and parts of it are an agent's own text, so
 * those go in as code on one line. English, like every card the app writes.
 */
import type { Level, LevelEngine, ResolvedLevel } from './levels';
import { redactSecrets } from './redactSecrets';
import { chainCost, type AttemptUsage } from './workerHistory';

/** The part of a resolved choice that a question is about and a start uses. */
export type LevelPick = Pick<ResolvedLevel, 'reason' | 'notes' | 'level' | 'model' | 'effort'>;

/** What the person decided, by its position in the options. */
export type AskChoice = 'use' | 'instead' | 'no';
export const askChoices = (instead: boolean): readonly AskChoice[] => (instead ? ['use', 'instead', 'no'] : ['use', 'no']);

export interface LevelQuestionInput {
  engine: LevelEngine;
  use: LevelPick;
  instead?: { level: Level; pick: LevelPick };
  /** The command line, when a flag on it can choose a model without naming it. */
  opaque?: string;
  /** The whole command line that would run, when the request has flags that need a person's yes (main/tempRequest.ts). */
  flags?: string;
  /** The agent being cloned, when a person setting its model would end the asking. */
  confirm?: string;
  /** From here on, an agent's own words. */
  asker: string;
  job: string;
  why?: string;
  /** Earlier attempts at this job, oldest first. */
  earlier?: ReadonlyArray<Pick<AttemptUsage, 'usd'>>;
}

export interface LevelQuestion {
  title: string;
  q: string;
  options: Array<{ label: string; detail: string }>;
}

const ENGINE_NAME: Record<LevelEngine, string> = { claude: 'Claude Code', codex: 'Codex' };

/** The longest command line a question shows. */
export const LINE_MAX = 300;
/** The same once the app has put the model, the effort and its auto mode on it. */
export const RUN_LINE_MAX = 700;

// Control, format, private and unassigned characters, every space but the plain one, what Unicode says to
// draw as nothing, and a few it doesn't that are drawn blank all the same.
const UNSEEN = /(?! )[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800\ufffc\u{1d159}\u{13441}\u{13442}\u{16fe4}]/u;

/** Does a question show all of this line, just as it is? */
export const showsWhole = (line: string, max: number): boolean => !UNSEEN.test(line) && quoted(line, max) === `\`${line}\``;

/** The letters on a line that can pass for others, such as a Cyrillic "a". */
function unusual(line: string): string {
  const found = [...new Set(line.match(/[^\x00-\x7f]/gu))];
  const named = found.slice(0, 8).map((c) => `\`${c}\` (U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')})`);
  return found.length ? `It has characters that are not plain English letters: ${named.join(', ')}${found.length > 8 ? `, and ${found.length - 8} more` : ''}. Some can look like another letter.` : '';
}

/** Somebody else's text as one line of plain text, cut to `max`. */
export function quoted(text: string, max: number): string {
  const line = redactSecrets(text).replace(/[\x00-\x1f\x7f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/`/g, "'").replace(/\s+/g, ' ').trim();
  const cut = line.length > max ? `${line.slice(0, max - 1)}…` : line;
  return `\`${cut || ' '}\``;
}

/** "`opus` at effort `xhigh`", with what the engine decides said as such. */
export function pickText(engine: LevelEngine, pick: Pick<LevelPick, 'model' | 'effort'>, opaque = false): string {
  const model = pick.model ? quoted(pick.model, 80) : opaque ? 'the model its command line picks' : `${ENGINE_NAME[engine]}'s own model`;
  return `${model} at ${pick.effort ? `effort ${quoted(pick.effort, 40)}` : 'its default effort'}`;
}

/** "$0.12", or "at least $0.12, one attempt's price unknown". */
export function costText(rows: ReadonlyArray<Pick<AttemptUsage, 'usd'>>): string {
  const { usd, unknown } = chainCost(rows);
  const price = `$${usd.toFixed(2)}`;
  if (!unknown) return price;
  return `at least ${price}, ${unknown === 1 ? "one attempt's price" : `the price of ${unknown} attempts`} unknown`;
}

/** The card's title, its question and its choices, in `askChoices` order. */
export function levelQuestion(i: LevelQuestionInput): LevelQuestion {
  const what = pickText(i.engine, i.use, !!i.opaque);
  const notes = [
    i.flags ? `Its command line has flags of its own: ${quoted(i.flags, RUN_LINE_MAX)}` : '',
    i.flags ? unusual(i.flags) : '',
    i.flags ? 'Flags can change what it may do and which programs it runs. If they name a file, that file can still change after you answer.' : '',
    i.opaque ? `A flag on its command line can choose a model without naming it${i.flags ? '.' : `: ${quoted(i.opaque, LINE_MAX)}`}` : '',
    i.use.notes.includes('unlisted') ? `${ENGINE_NAME[i.engine]} doesn't list this model. The name may be wrong, and it may still start.` : '',
    i.use.notes.includes('effort-lowered') ? 'The effort was lowered to one the model takes.' : '',
    i.use.notes.includes('no-effort-flag') ? 'Its effort is left out, because Claude Code here isn\'t known to take one.' : '',
    i.confirm ? `To stop being asked about its clones, open Edit on ${quoted(i.confirm, 80)}, pick its model, and press "save changes".` : ''
  ].filter(Boolean);
  const earlier = i.earlier?.length
    ? `Earlier attempts at this job: ${i.earlier.length}, ${costText(i.earlier)} (estimated at list price)`
    : '';
  return {
    title: 'Start this temp?',
    q: [
      `Start a temp on ${ENGINE_NAME[i.engine]} with ${what}?`,
      '',
      `Asked by: ${quoted(i.asker, 80)}${i.use.level ? `, as level \`${i.use.level}\`` : ''}`,
      `Job: ${quoted(i.job, 400)}`,
      `Reason it gave: ${i.why ? quoted(i.why, 200) : 'none'}`,
      ...(earlier ? [earlier] : []),
      ...notes
    ].join('\n'),
    options: [
      { label: 'Use it for this job', detail: `Starts this one temp with ${what.replace(/`/g, '')}.` },
      ...(i.instead ? [{
        label: `Use ${i.instead.level} instead`,
        detail: `Starts it with ${pickText(i.engine, i.instead.pick).replace(/`/g, '')}.${i.opaque || i.flags ? ' The flags on its command line are left out.' : ''}`
      }] : []),
      { label: "Don't start it", detail: 'The agent that asked is told.' }
    ]
  };
}

// ─── What agents are told ────────────────────────────────────────────────────

const USES = '"routine" (a mechanical job with a clear check: run and report, rename, collect facts), "normal" (the default) or "hard" (what "normal" couldn\'t finish, or the human calls hard)';
const ASKS = 'the app asks the human in ASK ME by itself';

const CLIMBS = 'The app starts a stuck temp\'s job again one level up: start no second one. If a finished answer is wrong, send a request with only "retryOf": "<its id>" and "because": "<what is wrong>".';

const codeFirst = (mdRun: boolean): string => (mdRun ? ' If the job is only running a command, use `md-run` and start no temp.' : '');

/** For the orchestrator, after STARTING A TEMP. */
export function levelsBriefLine(mdRun: boolean): string {
  return `TEMP LEVELS: give each temp a "level" that fits its job, ${USES}, and a short "why". For "hard", or any "model" or higher "effort" not in the allowed rows, even a cheaper one, ${ASKS}: don't ask in chat as well, don't send it again, and carry on with other work. You're told the answer. Name a "model" only when the job needs that one. ${CLIMBS}${codeFirst(mdRun)}`;
}

/** Added to a lasting agent's TEMPS line. */
export function ownTempLevels(mdRun: boolean): string {
  return ` Add "level", ${USES}, and a short "why". For "hard", or any "model" or higher "effort" not in the allowed rows, even a cheaper one, ${ASKS}; you're told the answer. ${CLIMBS}${codeFirst(mdRun)}`;
}

/** The section of PROTOCOL.md. */
export function levelsProtocolSection(mdRun: boolean): string {
  return `**Levels.** \`"level"\` says what kind of job it is, and the human sets the model and effort for each:
- \`routine\`: a mechanical job with a clear check, such as run this and report, rename, or collect facts.
- \`normal\`: everything else, and any request with no level.
- \`hard\`: diagnosis that \`normal\` couldn't finish, or a job the human calls hard.
\`"why"\` is one short sentence that the human reads. For \`hard\`, or any \`"model"\` or higher \`"effort"\` not in the
allowed rows, even a cheaper one, the app asks the human in ASK ME. The request waits in \`spawn-requests/.asking/\` until
they answer, and only their answer in the app counts. Don't ask in chat as well, don't send it again, and don't edit the
card. You get one message with the answer. Name a \`"model"\` only when the job needs that one. A request also waits while
the office's token limit or the engine's usage window is spent; you're told once, and it starts by itself.

**When a temp is stuck.** A temp below the top level may end with \`"stuck": true\`. The app then starts the job again one level up,
with what the first one learned, as \`<id>-a2\` and then \`<id>-a3\`. You get its \`done\` as a note that says so. Don't start a
second temp for it. You get one report at the end, with every attempt, its branch, its runs and the cost. If a temp finished
and its answer is wrong, send the job up yourself with a request that has only
\`{"retryOf": "<id>", "because": "<what is wrong, in a sentence>"}\`. A job gets one attempt at each level. One whose model was
pinned or named in the request can't go up: send a new request.${mdRun ? '\nUse code first: if the job is only running a command, use `md-run` and start no temp.' : ''}
`;
}
