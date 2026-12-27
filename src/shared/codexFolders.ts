/**
 * What the card over a held Codex agent's terminal shows, and what Settings lists for a start nobody had a card for.
 *
 * One entry per `.codex` folder Codex loads settings from, with the files it
 * loads there, relative to that folder: config.toml, hooks.json, then at most
 * 20 files across rules/, agents/ and hooks/ together ("rules/" or "rules"
 * when the folder cannot be read or is not a folder). `more` is how many files
 * of the three are not listed, 0 when none. In a linked worktree one OK covers
 * two entries: the worktree's own folder (config.toml, rules/, agents/) and
 * the main checkout's (config.toml for its hooks, hooks.json, hooks/). `files` may
 * be empty when a folder counts only to be safe (nothing could be read).
 * Main sends the card on `pty:codex-folders:<ptyId>` and answers
 * `codex:heldFolders`.
 */
export interface CodexFolderEntry { folder: string; files: string[]; more: number;
  /** What each file would start, whole (main/claudeSettings.ts). Codex's files aren't read. */
  runs?: Record<string, string[]> }

/** Any engine's start can wait for more than Codex's folders (main/startGate.ts): a command line nobody set, or a folder
 *  nobody picked. `folders` then lists Claude Code's files. */
export interface StartQuestion { line?: string;
  /** The engine the line starts as, which decides its sandbox. */
  engine?: string;
  folder?: string }

export interface CodexHeldState {
  /** What an Allow is for. It comes back with it, and a card that has changed since is not allowed. */
  key: string;
  folders: CodexFolderEntry[];
  start?: StartQuestion;
}

/** A folder waiting for the person's OK from a start with no card (a temp, a
 *  voice hire): `folder` is the OK key (spelled as in the main checkout), which
 *  `codex:allowWaitingFolder` takes; `loads` is what the card would show. */
export interface CodexWaitingFolder {
  folder: string;
  loads: CodexFolderEntry[];
  /** A start of startGate.ts: `folder` is only its key. */
  start?: StartQuestion & { agent: string };
}
