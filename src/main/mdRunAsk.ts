/**
 * An agent that asks first asks about every `md-run -- <command>`.
 *
 * Both engines offer to stop asking about `md-run`, and that would let any
 * command through behind it. A rule that asks wins over a saved one that
 * allows, in both. `md-run show` and `md-run list` run nothing, so a saved
 * answer still covers them. Never for an agent in auto mode: the rule would
 * stop it in front of a prompt nobody sees. No Electron.
 */
import { lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isPlainFile, isPlainFolderOrAbsent } from './requestFiles';

/** Every run starts with `--`, `--timeout` or `--label` (resources/md-run.cjs, parseRun). */
export const CLAUDE_MD_RUN_ASK = 'Bash(md-run --*)';

const codexRules = (launchers: string[]): string => `# Written by Office Species at each start. An approval saved for md-run would let any command run through it.
${['md-run', ...launchers].map((name) => `prefix_rule(pattern=[${JSON.stringify(name)}, ["--", "--timeout", "--label"]], decision="prompt")\n`).join('')}`;

/** Write the rules in an agent's own CODEX_HOME, for `md-run` by name and by
 *  each full path of its launcher, or take them away. Codex reads every .rules
 *  file there. What a person saved is in default.rules. A link is refused. */
export function setCodexMdRunRule(codexHome: string, launchers: string[] | null): void {
  const folder = join(codexHome, 'rules');
  const file = join(folder, 'office-species.rules');
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    if (!isPlainFolderOrAbsent(folder)) throw new Error('rules is not a plain folder');
    if (lstatSync(file, { throwIfNoEntry: false }) && !isPlainFile(file)) throw new Error('office-species.rules is not a plain file');
    if (!launchers) { rmSync(file, { force: true }); return; }
    mkdirSync(folder, { recursive: true });
    rmSync(tmp, { force: true });
    writeFileSync(tmp, codexRules(launchers), { encoding: 'utf8', flag: 'wx' });
    renameSync(tmp, file);
  } catch (e) {
    console.error('[hive] the md-run rule for Codex could not be set:', e instanceof Error ? e.message : e);
  }
}
