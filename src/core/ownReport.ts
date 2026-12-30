/**
 * The one file an agent may write without being asked: a new message in its own
 * outbox that only says to the person that a job is done or can't be done.
 * Anything else, or any doubt, gets no word from here, so the engine asks or not
 * as it would have.
 */
import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join, resolve, dirname, basename } from 'node:path';
import { jobLink } from '../shared/jobs';

const MAX_CHARS = 16_000;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*\.json$/;
/** `joins`, `new_job`, `runs` and the rest do more than report. */
const KEYS = new Set(['to', 'act', 'job', 'subject', 'body', 'link']);
/** The file the result is in, as the agents are told to add it. The app only ever shows it in its folder.
 *  A web address is asked about: it's opened, and could carry something out. */
const showsFile = (link: unknown): boolean => jobLink(link) === link && !/^https:/i.test(link as string);

export interface OwnReport {
  /** The hive folder. */
  root: string;
  /** An agent of the registry's. */
  agent: string;
  tool?: string;
  input?: unknown;
  /** Is this a job the agent is the one to report on? */
  reports(job: string): boolean;
}

/** A folder that is there itself, not a link to one. */
const folder = (path: string): boolean => lstatSync(path).isDirectory();
/** Nothing is there, not even a link to nowhere. */
function free(path: string): boolean {
  try { lstatSync(path); return false; } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT'; }
}

export function isOwnReport({ root, agent, tool, input, reports }: OwnReport): boolean {
  try {
    if (tool !== 'Write' || !agent || basename(agent) !== agent || agent === '.' || agent === '..') return false;
    const { file_path: file, content } = (input ?? {}) as { file_path?: unknown; content?: unknown };
    if (typeof file !== 'string' || typeof content !== 'string' || content.length > MAX_CHARS) return false;
    const home = join(root, 'agents', agent);
    const outbox = join(home, 'outbox');
    // Spelled exactly: no `..`, no doubled or relative parts.
    if (!isAbsolute(file) || resolve(file) !== file || dirname(file) !== outbox || !NAME.test(basename(file))) return false;
    if (!folder(home) || !folder(outbox) || realpathSync(outbox) !== join(realpathSync(root), 'agents', agent, 'outbox')) return false;
    if (!free(file)) return false;
    const report: unknown = JSON.parse(content);
    if (!report || typeof report !== 'object' || Array.isArray(report) || !Object.keys(report).every((k) => KEYS.has(k))) return false;
    const { to, act, job, subject, body, link } = report as Record<string, unknown>;
    return to === 'human' && (act === 'done' || act === 'refuse') && typeof job === 'string' && reports(job)
      && typeof subject === 'string' && subject.trim() !== '' && (body === undefined || typeof body === 'string')
      && (link === undefined || showsFile(link));
  } catch {
    return false;
  }
}
