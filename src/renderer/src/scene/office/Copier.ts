/**
 * The office copier. It prints a sheet when a piece of work is finished, and
 * jams for as long as there's a notice of a failure on screen.
 */
import { Container, Sprite, type Texture } from 'pixi.js';
import type { TiledMapRenderer } from './TiledMapRenderer';

const FRAME_SECONDS = { print: 0.35, jam: 0.4 } as const;
const PRINT_SECONDS = 3.5;
/** It waits for the cut-in to go, which would cover it. */
const WAIT_SECONDS = 3.2;

/** Which picture to show, or null for the one the map paints. */
export function copierFrame(jammed: boolean, printing: number, t: number, still: boolean): string | null {
  const doing = jammed ? 'jam' : printing > 0 ? 'print' : null;
  return doing && `${doing}_${still ? 1 : Math.floor(t / FRAME_SECONDS[doing]) % 2}`;
}

export class Copier {
  readonly container = new Container();
  private readonly cells: { sprite: Sprite; x: number; y: number }[] = [];
  private readonly textures = new Map<string, (Texture | undefined)[][]>();
  private jammed = false;
  private printing = 0;
  private waiting = 0;
  private t = 0;
  private shown: string | null = null;

  constructor(map: TiledMapRenderer, at: { x: number; y: number }, frames: Record<string, number[][]>) {
    const size = map.tileSize;
    for (const [name, rows] of Object.entries(frames)) this.textures.set(name, rows.map((row) => row.map((gid) => map.textureForGid(gid))));
    for (const y of [0, 1]) for (const x of [0, 1]) {
      const sprite = new Sprite();
      sprite.position.set(x * size, y * size);
      this.cells.push({ sprite, x, y });
      this.container.addChild(sprite);
    }
    this.container.position.set(at.x * size, at.y * size);
    this.container.zIndex = (at.y + 2) * size - 1;
    this.container.eventMode = 'none';
    this.container.visible = false;
  }

  print(): void { this.waiting = WAIT_SECONDS; }
  jam(on: boolean): void { this.jammed = on; this.t = 0; }

  update(dt: number, still: boolean): void {
    this.t += dt;
    this.printing = Math.max(0, this.printing - dt);
    if (this.waiting > 0 && (this.waiting -= dt) <= 0) { this.printing = PRINT_SECONDS; this.t = 0; }
    const frame = copierFrame(this.jammed, this.printing, this.t, still);
    if (frame === this.shown) return;
    this.shown = frame;
    this.container.visible = frame !== null;
    const rows = frame && this.textures.get(frame);
    if (rows) for (const { sprite, x, y } of this.cells) { const texture = rows[y][x]; if (texture) sprite.texture = texture; }
  }
}
