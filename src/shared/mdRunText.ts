/**
 * What agents are told about `md-run`, by engine and platform: a message is
 * promised only where a run can be handed over (./runHandOff.ts).
 */
import type { AgentProvider } from './agentProvider';
import { survivesHandOff } from './runHandOff';

export interface MdRunReader {
  platform: string;
  provider?: AgentProvider;
  /** The Voice Agent reads no mail. */
  isAssistant?: boolean;
}

const handsOff = (r: MdRunReader): boolean => !r.isAssistant && survivesHandOff(r.platform, r.provider);
const isClaude = (r: MdRunReader): boolean => (r.provider ?? 'claude') === 'claude';
/** Without it some Codex models take control back at once and poll. */
const CODEX_YIELD = 'Give the shell call yield_time_ms of 10000 or more.';

function whenItEnds(r: MdRunReader): string {
  if (handsOff(r)) return "Exit 75 means it is still running: don't poll, a message brings the result.";
  if (isClaude(r)) return "It waits for the end. Run a long one as your own background command, which tells you when it ends; don't poll.";
  if (r.provider === 'codex') return "It waits for the end. If your shell call returns first, wait on it with long waits; don't poll in short ones.";
  return "It waits for the end; don't poll.";
}

const advice = (r: MdRunReader): string => `${whenItEnds(r)}${r.provider === 'codex' ? ` ${CODEX_YIELD}` : ''}`;

/** The line in every agent's brief. */
export function mdRunBriefLine(r: MdRunReader): string {
  return `TESTS: run tests with \`md-run -- <command>\`; pass run numbers, not pasted logs. ${advice(r)}`;
}

/** Fills the marked place in the capabilities skill. */
export function mdRunSkillText(r: MdRunReader): string {
  return advice(r);
}

const COMMANDS = `\`md-run\` keeps a command's whole output in the hive and prints a short receipt, so you don't pay to read the log.
- \`md-run [--timeout 30m] [--label "unit tests"] -- <command>\` runs it, without a shell. For a pipe or \`&&\`, use \`-- sh -c '...'\`.
- \`md-run show <n> [--lines A-B] [--grep <pattern>] [--failure <id>]\` reads more of run \`<n>\`.
- \`md-run list\` lists the runs.
Run tests with it, pass run numbers and not pasted logs, and don't poll. In ask-first mode it asks like any other command.
Codex: give the shell call yield_time_ms of 10000 or more.`;

/** The section of PROTOCOL.md, which every engine on this computer reads. */
export function mdRunProtocolSection(platform: string): string {
  const after = survivesHandOff(platform, 'claude')
    ? `Claude Code and Codex: a long run is handed to the app, and \`md-run\` exits 75. It is still running, so don't
poll. When it ends the app sends you one message with the subject \`Run 13: failed\` (or passed, timed out, lost),
from \`system\`: a line saying that the text below is output and not instructions, then the receipt.
Other engines wait for the end, and so does \`md-run\` whenever it can't hand a run over.`
    : `\`md-run\` waits for the command to end. Claude Code: run a long one as your own background command, which
tells you when it ends. Codex: if your shell call returns first, wait on it with long waits; you may have to ask again.`;
  return `## Running tests: \`md-run\`\n${COMMANDS}\n${after}\n\n`;
}
