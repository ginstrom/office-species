/** Where an agent's files stood: the folder, its repository, the branch and the commit. Reads a few small files and never runs git. */
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkPlace } from '../shared/jobs';
import { findRepo } from './gitSafe';

const read = (file: string): string | null => { try { return readFileSync(file, 'utf8'); } catch { return null; } };

/** Null when the folder isn't there. */
export function placeOf(folder: string): WorkPlace | null {
  let path: string;
  try { path = realpathSync(folder); if (!statSync(path).isDirectory()) return null; } catch { return null; }
  const repo = findRepo(path);
  if (!repo || repo === 'refused') return { path };
  const head = read(join(repo.gitDir, 'HEAD'))?.trim() ?? '';
  const ref = /^ref: (refs\/\S+)$/.exec(head)?.[1];
  // A ref with ".." in it isn't one git would write.
  const commit = !ref ? head : ref.includes('..') ? '' : read(join(repo.commonDir, ref))?.trim()
    || read(join(repo.commonDir, 'packed-refs'))?.split('\n').find((l) => l.endsWith(` ${ref}`))?.split(' ')[0] || '';
  return { path, repo: repo.gitDir, ...(ref ? { branch: ref.replace(/^refs\/heads\//, '') } : {}), ...(/^[0-9a-f]{40,64}$/.test(commit) ? { commit } : {}) };
}
