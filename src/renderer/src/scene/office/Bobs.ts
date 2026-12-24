/**
 * The Bobs. While the circuit breaker is watching somebody they stand at that
 * desk with a clipboard and an adding machine, and when it's satisfied they go.
 * They aren't agents: nothing here is hired, selected or sent anything.
 */
import type { Container, Texture } from 'pixi.js';
import { castName, consultantLines } from '@shared/language';
import { CONSULTANTS } from '@shared/species';
import { speakTogether } from '@/sound/speak';
import { getActPictures, getConsultantFrames } from './cast';
import { Character } from './Character';
import type { TiledMapRenderer } from './TiledMapRenderer';

interface Tile { x: number; y: number }
export type Level = 'healthy' | 'steering' | 'constrained' | 'stopped';
const SEVERITY: Record<Level, number> = { healthy: 0, steering: 1, constrained: 2, stopped: 3 };

/** Who needs auditing most. They stay where they are unless somebody else is worse. */
export function whoToAudit(levels: ReadonlyMap<string, Level>, now: string | null): string | null {
  let worst = now !== null && levels.has(now) ? now : null;
  for (const [id, level] of levels) if (worst === null || SEVERITY[level] > SEVERITY[levels.get(worst)!]) worst = id;
  return worst;
}

/** Two places to stand by a desk, one on each side if there's room. */
export function besideDesk(desk: Tile, free: (x: number, y: number) => boolean): [Tile, Tile] | null {
  const near: Tile[] = [];
  for (let y = desk.y - 2; y <= desk.y + 2; y++) for (let x = desk.x - 3; x <= desk.x + 3; x++) {
    if ((x !== desk.x || y !== desk.y) && free(x, y)) near.push({ x, y });
  }
  // A step in front of the desk, so they don't cover who they've come to see.
  const cost = (t: Tile, side: number): number => Math.abs(t.x - (desk.x + side)) * 2 + Math.abs(t.y - (desk.y + 1)) + (t.x === desk.x ? 3 : 0);
  const best = (side: number, not?: Tile): Tile | undefined =>
    near.filter((t) => !not || Math.abs(t.x - not.x) + Math.abs(t.y - not.y) > 1).sort((a, b) => cost(a, side) - cost(b, side))[0];
  const left = best(-1);
  const right = left && best(1, left);
  return left && right ? [left, right] : null;
}

/** One asks, and then the other agrees. */
const REPLY_AFTER = 3;
const ASK_AGAIN = 45;

export interface BobsOffice {
  map: TiledMapRenderer;
  layer: Container;
  door: Tile;
  area?: Readonly<{ x: number; y: number; w: number; h: number }>;
  /** Where somebody sits, or null if they aren't here any more. */
  deskOf(agent: string): Tile | null;
  /** The person doesn't want work acted out. */
  quiet(): boolean;
  still(): boolean;
}

export class Bobs {
  private readonly levels = new Map<string, Level>();
  private pair: Character[] = [];
  private pictures: (Texture | undefined)[] = [];
  private at: string | null = null;
  private stopped = false;
  private arrived = 0;
  private replyIn = 0;
  private reply = '';
  private askIn = 0;
  private coming = false;
  private gone = false;

  constructor(private readonly office: BobsOffice) {}

  /** What the breaker says about somebody. It reports on every beat. */
  report(agent: string, level: Level): void {
    if (level === 'healthy') this.levels.delete(agent); else this.levels.set(agent, level);
  }

  update(dt: number): void {
    for (const id of this.levels.keys()) if (!this.office.deskOf(id)) this.levels.delete(id);
    const who = this.office.quiet() ? null : whoToAudit(this.levels, this.at);
    if (who !== this.at) { this.at = who; this.stopped = false; if (who) void this.go(who); else this.leave(); }
    if (who && this.arrived === 2) this.talk(dt, this.levels.get(who) === 'stopped');
    for (const bob of this.pair) bob.update(dt);
    if (!who && this.pair.length && this.pair.every((b) => !b.isVisible)) this.clear();
  }

  /** Off to somebody's desk, coming in by the door if they aren't here yet. */
  private async go(who: string): Promise<void> {
    if (!this.pair.length) {
      if (this.coming) return;
      this.coming = true;
      try { await this.enter(); } catch (e) { console.error('[bobs]', e); return; } finally { this.coming = false; }
      // Things change while pictures load.
      if (this.gone || !this.at) { this.clear(); return; }
      who = this.at;
    }
    const desk = this.office.deskOf(who);
    const spots = desk && besideDesk(desk, (x, y) => this.office.map.isWalkable(x, y));
    if (!spots) return;
    this.arrived = 0;
    this.pair.forEach((bob, i) => {
      const there = (): void => {
        if (this.at !== who) return;
        bob.faceDirection('down');
        bob.hold(this.pictures[i] ?? null);
        this.arrived++;
        this.askIn = 0.6;
      };
      bob.hold(null);
      if (!bob.isVisible) bob.show(this.office.layer);
      if (this.office.still()) { bob.setIdle(); bob.repositionTo(spots[i].x, spots[i].y); there(); }
      else bob.walkToAndThen(spots[i], there);
    });
  }

  private async enter(): Promise<void> {
    const found = await Promise.all(CONSULTANTS.map(async (id) => ({ id, frames: await getConsultantFrames(id), ask: (await getActPictures(id.replace('-', '_'))).get('ask') })));
    this.pictures = found.map((f) => f.ask);
    this.pair = found.map(({ id, frames }) => new Character({
      agentId: id, displayName: castName(id), mapRenderer: this.office.map, frames,
      seatTile: this.office.door, spawnTile: this.office.door, glowColor: 0, bubbleArea: this.office.area
    }));
  }

  private talk(dt: number, stopped: boolean): void {
    if (this.reply && (this.replyIn -= dt) <= 0) { this.pair[1].mutter(this.reply); this.reply = ''; }
    if (stopped && !this.stopped) { this.stopped = true; this.askIn = 0; }
    // Once it's been stopped they've nothing more to ask.
    else if ((this.askIn -= dt) > 0) return;
    const lines = consultantLines(stopped ? 'stop' : 'audit');
    this.askIn = stopped ? Infinity : ASK_AGAIN;
    if (!lines) return;
    this.pair[0].mutter(lines[0], REPLY_AFTER);
    [, this.reply] = lines;
    this.replyIn = REPLY_AFTER;
    speakTogether([[CONSULTANTS[0], lines[0]], [CONSULTANTS[1], lines[1]]]);
  }

  private leave(): void {
    this.reply = '';
    for (const bob of this.pair) {
      bob.hold(null);
      bob.hideThought();
      if (this.office.still()) bob.hide();
      else bob.walkToAndThen(this.office.door, () => bob.hide());
    }
  }

  private clear(): void {
    for (const bob of this.pair) bob.destroy();
    this.pair = [];
    this.arrived = 0;
  }

  destroy(): void { this.gone = true; this.clear(); }
}
