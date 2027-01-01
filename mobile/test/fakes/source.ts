/** An office whose view a test changes. It can be sent to, as the connection can, and keeps what was sent. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PhoneView } from '../../../src/shared/phoneClient/connection';
import type { PhoneSnapshot } from '../../../src/shared/phone/protocol';
import type { OfficeSource } from '../../src/office';

export const viewOf = (snapshot: PhoneSnapshot | null, more: Partial<PhoneView> = {}): PhoneView => ({
  ready: true, device: 'd1', name: 'Phone', mode: null, storage: 'ok', link: 'connected', update: null, closed: null, lastContact: 0,
  snapshot, can: [], lang: snapshot?.office.lang ?? null, offset: 0, pairing: null, alerts: null, opened: null, ...more
});

/** A small office, for what doesn't need the fixture. */
export const madeUp = (more: Partial<PhoneSnapshot> = {}): PhoneSnapshot => ({
  office: { name: 'Dog Tech', lang: 'en' }, people: 0, needs: [], questions: [], approvals: [], jobs: [], controls: [], features: { claude: null, codex: null },
  agents: [{ id: 'bear', name: 'Made-up Bear', character: 'bear', title: 'Boss', engine: 'claude', state: 'idle', bear: true, start: null },
    { id: 'pig', name: 'Made-up Pig', character: 'pig', title: 'Tester', engine: 'codex', state: 'working', bear: false, start: null }], ...more
});

export interface FakeOffice extends OfficeSource { change(more: Partial<PhoneView>): void; send(...what: unknown[]): string; commands: { send(...what: unknown[]): string }; sent: unknown[][] }

export function officeOf(start: PhoneView): FakeOffice {
  let view = start;
  const listeners = new Set<() => void>();
  const sent: unknown[][] = [];
  const send = (...what: unknown[]): string => { sent.push(what); return 'made-up'; };
  return {
    view: () => view,
    subscribe(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
    change(more) { view = { ...view, ...more }; for (const cb of [...listeners]) cb(); },
    send, commands: { send }, sent
  };
}

export interface Fixture { snapshot: PhoneSnapshot; web: { home: string[] } & Record<'job' | 'agent' | 'question', Record<string, string[]>> }

/** The fixture office in both languages, and the texts of the old web page for it. */
export function fixtures(): Record<'en' | 'ja', Fixture> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-14-'));
  try {
    const file = path.join(dir, 'office.json');
    execFileSync(process.execPath, [path.join(__dirname, 'office.cjs'), file], { stdio: 'inherit', timeout: 60_000 });
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
