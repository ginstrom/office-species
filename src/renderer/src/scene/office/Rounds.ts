/**
 * The bear's rounds. When he hands out work he walks to the desk, slides the
 * memo over his mug, and goes on to the next one. He has one thing to say about
 * it, and says it at the last desk.
 */
import type { Character } from './Character';
import { besideDesk, type Tile } from './jokePlans';

/** Longer than any walk across the office. Something else took him if it's been this long. */
const GIVE_UP = 20;
const AT_DESK = 2;
const MOST_DESKS = 6;

export interface RoundsOffice {
  bear(): Character | undefined;
  deskOf(agent: string): Tile | null;
  free(x: number, y: number): boolean;
  still(): boolean;
}

export class Rounds {
  private readonly desks: string[] = [];
  private line: string | undefined;
  private phase: 'home' | 'walking' | 'handing' = 'home';
  private timer = 0;

  constructor(private readonly office: RoundsOffice) {}

  /** He's out of his chair, and mustn't be put back in it. */
  get out(): boolean { return this.phase !== 'home'; }

  /** Somebody else to see. `line` is what he'll say when he's done. */
  visit(agent: string, line?: string): void {
    if (line) this.line = line;
    if (!this.desks.includes(agent) && this.desks.length < MOST_DESKS) this.desks.push(agent);
    if (!this.out) this.next();
  }

  update(dt: number): void {
    if (!this.out || (this.timer -= dt) > 0) return;
    this.next();
  }

  private next(): void {
    const bear = this.office.bear();
    const agent = this.desks.shift();
    if (!bear || agent === undefined) { this.home(bear); return; }
    const desk = this.office.deskOf(agent);
    const spot = desk && besideDesk(desk, (x, y) => this.office.free(x, y))?.[0];
    const hand = (): void => {
      if (this.phase !== 'walking') return;
      this.phase = 'handing';
      this.timer = AT_DESK;
      bear.act('bear', 'handout', this.office.still());
      if (!this.desks.length && this.line) { bear.mutter(this.line); this.line = undefined; }
    };
    this.phase = 'walking';
    this.timer = GIVE_UP;
    // With motion reduced he does it from his chair.
    if (this.office.still() || !spot) hand();
    else bear.walkToAndThen(spot, hand);
  }

  private home(bear: Character | undefined): void {
    this.phase = 'home';
    this.line = undefined;
    bear?.sitAtDesk(true);
  }
}
