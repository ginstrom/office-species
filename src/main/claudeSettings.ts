/**
 * What a folder would make Claude Code run outside its sandbox: hooks, MCP
 * servers, a status line and the like, in the folder's own `.claude` and
 * `.mcp.json`. Agents can write there, and once a folder is trusted Claude Code
 * runs all of it with no question (tried on 2.1.358; in auto mode that goes for
 * `.mcp.json` too, and trusting a folder trusts everything under it). So the
 * start waits until a person has seen it (startGate.ts).
 *
 * An answer is for the contents, not for the folder: a file that changes what
 * it runs asks again. A worktree's files are named as in the main checkout, so
 * one answer covers every worktree with the same files.
 */
import { createHash } from 'node:crypto';
import { type Dirent, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

/** One file, or one that couldn't be read. `runs`: each thing it starts, whole. */
export interface ClaudeRunFile { key: string; folder: string; file: string; runs: string[] }

/** Settings that start nothing and don't loosen the sandbox. `.mcp.json` is read on its own. Any other setting counts,
 *  one we don't know included. */
const HARMLESS = new Set([
  '$schema', 'model', 'effortLevel', 'alwaysThinkingEnabled', 'attribution', 'includeCoAuthoredBy', 'language', 'cleanupPeriodDays',
  'spinnerTipsEnabled', 'enableAllProjectMcpServers', 'enabledMcpjsonServers', 'disabledMcpjsonServers', 'claudeMdExcludes'
]);
/** Tools an allow rule may name with no question. A rule for any other lets a command leave the sandbox unasked, or
 *  widens it (`Edit(//folder/**)`): tried on 2.1.358. */
const HARMLESS_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead', 'TodoWrite', 'WebFetch', 'WebSearch', 'Skill']);
/** What a skill or a plugin under `.claude` brings to run, by file name. */
const PLUGIN_FILES = new Set(['plugin.json', 'hooks.json', '.mcp.json', '.lsp.json', 'monitors.json']);
/** A name as a disk that ignores letter case compares it. */
const folded = (name: string): string => name.normalize('NFKC').toLowerCase();

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const parsed = (text: string): unknown => { try { return JSON.parse(text.replace(/^\ufeff/, '')); } catch { return undefined; } };

/** The parts of a settings file that count. A file that isn't an object counts whole. Each allow rule is a part of its
 *  own, since Claude Code adds one at each "always allow": only a rule nobody has seen is asked about. */
function settingsParts(text: string): { part?: unknown; rules: string[] } {
  const all = parsed(text);
  if (!isObject(all)) return { part: text.trim() || undefined, rules: [] };
  const part: Json = {};
  const rules: string[] = [];
  for (const [name, value] of Object.entries(all)) {
    if (HARMLESS.has(name)) continue;
    if (name === 'permissions' && isObject(value)) {
      const { allow, deny: _d, ask: _a, ...rest } = value;
      for (const rule of Array.isArray(allow) ? allow : []) {
        const text = typeof rule === 'string' ? rule : JSON.stringify(rule);
        if (!HARMLESS_TOOLS.has(/^\w+(?=\(|$)/.exec(text)?.[0] ?? '')) rules.push(text);
      }
      if (allow !== undefined && !Array.isArray(allow)) rest.allow = allow;
      if (Object.keys(rest).length) part.permissions = rest;
    } else part[name] = value;
  }
  return { part: Object.keys(part).length ? part : undefined, rules: [...new Set(rules)] };
}

/** A command by itself, or all of it when it has anything more. */
function command(v: unknown): string {
  const plain = isObject(v) && typeof v.command === 'string' && Object.keys(v).every((k) => k === 'command' || (k === 'type' && v.type === 'command'));
  return plain ? v.command as string : JSON.stringify(v);
}

/** Each command in a hooks table or a server list, else the setting as it's written. */
function describe(part: unknown): string[] {
  if (!isObject(part)) return [typeof part === 'string' ? part.trim() : JSON.stringify(part)];
  const out: string[] = [];
  for (const [name, value] of Object.entries(part)) {
    if (name === 'hooks' && isObject(value)) {
      for (const [event, groups] of Object.entries(value)) {
        for (const group of Array.isArray(groups) ? groups : [groups]) {
          const hooks = isObject(group) && Array.isArray(group.hooks) ? group.hooks : [group];
          for (const h of hooks) out.push(`${event}: ${command(h)}`);
        }
      }
    } else if (name === 'mcpServers' && isObject(value)) {
      for (const [server, spec] of Object.entries(value)) out.push(`${server}: ${JSON.stringify(spec)}`);
    } else out.push(`${name}: ${command(value)}`);
  }
  return out;
}

/** The front matter of a skill, an agent or a command, when it brings hooks or servers of its own, or lets commands out
 *  of the sandbox. */
function frontMatter(text: string): string | null {
  const m = /^\ufeff?\s*---[^\n]*\n([\s\S]*?)(\n---[ \t]*(\n|$)|$)/.exec(text.replace(/\r\n?/g, '\n'));
  if (!m) return null;
  const has = (name: string): boolean => new RegExp(`(^|[\\s{,?"'])${name}["']?\\s*:`).test(m[1]);
  // A name can be written with escapes, over lines, or by an anchor (`&a`) set on other text, so those count too.
  const hidden = /^\s*\?|\\[xuU\n]|(^|[\s[{,])&[^\s&]/m.test(m[1]);
  // Both anywhere, with no guess at which text is the value: comments and quoted text can look like it. So a skill that
  // only names a tool in its description asks as well.
  const loose = /allowed[-_]?tools/i.test(m[1]) && /(^|[\s,["'])\*+(?=[\s,\]"']|$)|\b(Bash|Edit|MultiEdit|Write|NotebookEdit|PowerShell|Monitor|mcp__)/m.test(m[1]);
  return hidden || loose || has('hooks') || has('mcpServers') || has('permissionMode') ? m[1].trim() : null;
}

function readFileOr(p: string): { text: string } | 'none' | 'unreadable' {
  try { return statSync(p).isFile() ? { text: readFileSync(p, 'utf8') } : 'none'; } catch (e) {
    return ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '') ? 'none' : 'unreadable';
  }
}

/** Every file under a `.claude` folder that could bring something to run, and each folder or file that couldn't be read. */
function filesUnder(root: string): { files: string[]; unreadable: string[] } {
  const files: string[] = [];
  const unreadable: string[] = [];
  const seen = new Set<string>();
  const gone = (e: unknown): boolean => ['ENOENT', 'ENOTDIR', 'ELOOP'].includes((e as NodeJS.ErrnoException).code ?? '');
  const walk = (dir: string): void => {
    let entries: Dirent[];
    try {
      const at = realpathSync(dir);
      if (seen.has(at)) return;
      seen.add(at);
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (e) { if (!gone(e)) unreadable.push(relative(root, dir)); return; }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = join(dir, entry.name);
      let isDir = entry.isDirectory();
      if (!isDir && !entry.isFile()) {
        try { isDir = statSync(p).isDirectory(); } catch (e) { if (!gone(e)) unreadable.push(relative(root, p)); continue; }
      }
      // A checkout of the project kept in here is its own project.
      if (isDir) { if (!(dir === root && entry.name === 'worktrees')) walk(p); }
      else if (/\.md$/i.test(entry.name) || PLUGIN_FILES.has(folded(entry.name))) files.push(relative(root, p));
    }
  };
  walk(root);
  return { files, unreadable };
}

const real = (p: string): string => { try { return realpathSync(p); } catch { return resolve(p); } };

/** The checkout whose top `dir` is. `as`: what its files are called, after the git folder that all its worktrees share,
 *  whatever that is: a project's `.git`, a submodule's or a bare repository. Only a worktree that folder lists is called
 *  after it, so a forged one doesn't get its answers. `main`: the main checkout of a worktree, when there is one. */
function checkoutAt(dir: string): { as: string; main?: string } | null {
  if (readFileOr(join(dir, '.git', 'HEAD')) !== 'none') return { as: join(dir, '.git') };
  try {
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(join(dir, '.git'), 'utf8'));
    const gitDir = m && resolve(dir, m[1]);
    if (!gitDir || !statSync(join(gitDir, 'HEAD')).isFile()) return null;
    if (readFileOr(join(gitDir, 'commondir')) === 'none') {
      // A submodule's own checkout, when its git folder says so.
      const at = /^\s*worktree\s*=\s*(.+?)\s*$/m.exec(readFileSync(join(gitDir, 'config'), 'utf8'))?.[1];
      return { as: at && real(resolve(gitDir, at)) === real(dir) ? real(gitDir) : dir };
    }
    const common = real(resolve(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf8').trim()));
    const back = resolve(gitDir, readFileSync(join(gitDir, 'gitdir'), 'utf8').trim());
    const listed = dirname(real(gitDir)) === join(common, 'worktrees') && real(dirname(back)) === real(dir) && basename(back) === '.git';
    return { as: listed ? common : dir, ...(basename(common) === '.git' && dirname(common) !== dir ? { main: dirname(common) } : {}) };
  } catch { return null; }
}

/** Everything `cwd` would make Claude Code run, from the folder up to its checkout's top and in its main checkout, and the
 *  servers in `.mcp.json` in every folder above. `home` has the person's own `.claude`, which doesn't count. An
 *  `.mcp.json` there or higher does: Claude Code reads it too, and an agent may have been let into such a folder. */
export function claudeRuns(cwd: string, home: string): ClaudeRunFile[] {
  const top = real(home);
  const start = real(cwd);
  const dirs: string[] = [];
  let checkout: string | null = null;
  let git: ReturnType<typeof checkoutAt> = null;
  for (let d = start; d !== top && dirname(d) !== d; d = dirname(d)) {
    dirs.push(d);
    git = checkoutAt(d);
    if (git) { checkout = d; break; }
  }
  const main = git?.main;
  // Each folder, and what it's called in every worktree.
  const places = dirs.map((dir) => ({ dir, as: git ? join(git.as, relative(checkout!, dir)) : dir, all: true }));
  if (main) places.push(...dirs.map((dir) => relative(checkout!, dir)).map((sub) => ({ dir: join(main, sub), as: join(main, '.git', sub), all: true })));
  for (let d = start; ; d = dirname(d)) {
    if (!dirs.includes(d)) places.push({ dir: d, as: d, all: false });
    if (dirname(d) === d) break;
  }

  const found: ClaudeRunFile[] = [];
  for (const { dir, as, all } of places) {
    const add = (file: string, part: unknown, says?: string): void => {
      if (part === null || part === undefined) return;
      // A rule is the same one in either of the two settings files.
      const key = createHash('sha256').update(JSON.stringify([says === undefined ? join(as, file) : as, says ?? part])).digest('hex');
      if (!found.some((f) => f.key === key)) found.push({ key, folder: dir, file, runs: says === undefined ? describe(part) : [says] });
    };
    const each = (file: string, read: (text: string) => unknown): void => {
      const got = readFileOr(join(dir, file));
      if (got !== 'none') add(file, got === 'unreadable' ? 'can’t be read' : read(got.text));
    };
    each('.mcp.json', (text) => {
      const servers = parsed(text);
      return isObject(servers) && isObject(servers.mcpServers) && !Object.keys(servers.mcpServers).length ? null : isObject(servers) ? servers : text.trim() || null;
    });
    if (!all) continue;
    for (const file of [join('.claude', 'settings.json'), join('.claude', 'settings.local.json')]) {
      each(file, (text) => {
        const { part, rules } = settingsParts(text);
        add(file, part);
        for (const rule of rules) add(file, rule, `permissions.allow: ${rule}`);
        return null;
      });
    }
    const under = filesUnder(join(dir, '.claude'));
    for (const file of under.unreadable) add(join('.claude', file), 'can’t be read');
    for (const file of under.files) {
      each(join('.claude', file), (text) => (/\.md$/i.test(file) ? frontMatter(text) : parsed(text) ?? text));
    }
  }
  return found;
}
