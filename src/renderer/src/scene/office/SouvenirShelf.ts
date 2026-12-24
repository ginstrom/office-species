/** The break room's shelf. The map paints it empty, and this puts the souvenirs on it. */
import { Container, Graphics, Sprite } from 'pixi.js';
import { onShelf, SOUVENIRS, type SouvenirId } from '@shared/souvenirs';
import type { SouvenirView } from '@/store/souvenirs';
import type { TiledMapRenderer } from './TiledMapRenderer';

const DROP_SECONDS = 0.7;
const DROP = 14;
const SPARKLE_SECONDS = 6;

export class SouvenirShelf {
  readonly container = new Container();
  private readonly things = new Map<SouvenirId, { sprite: Sprite; y: number }>();
  private readonly shine = new Graphics();
  private fresh: { id: SouvenirId; t: number } | null = null;

  constructor(map: TiledMapRenderer, at: { x: number; y: number }, gids: Record<string, number>, open: (what: SouvenirId | 'shelf') => void) {
    const size = map.tileSize;
    SOUVENIRS.forEach(({ id }, i) => {
      const x = (i % 2) * size, y = Math.floor(i / 2) * size;
      const sprite = new Sprite(map.textureForGid(gids[id]));
      sprite.position.set(x, y);
      sprite.visible = false;
      this.things.set(id, { sprite, y });
      this.container.addChild(sprite);
      const spot = new Graphics().rect(x, y, size, size).fill({ color: 0xffffff, alpha: 0.001 });
      spot.eventMode = 'static';
      spot.cursor = 'pointer';
      spot.on('pointertap', (ev) => { ev.stopPropagation(); open(sprite.visible ? id : 'shelf'); });
      this.container.addChild(spot);
    });
    this.shine.eventMode = 'none';
    this.container.addChild(this.shine);
    this.container.position.set(at.x * size, at.y * size);
    this.container.zIndex = (at.y + 2) * size - 1;
  }

  show({ stamps, hidden }: SouvenirView): void {
    this.container.visible = !hidden;
    const there = new Set(onShelf(stamps ?? 0).map((s) => s.id));
    for (const [id, { sprite }] of this.things) sprite.visible = there.has(id);
  }

  /** Something has just turned up. */
  arrive(id: SouvenirId): void { this.fresh = { id, t: 0 }; }

  update(dt: number, still: boolean): void {
    if (!this.fresh) return;
    const { sprite, y } = this.things.get(this.fresh.id)!;
    const t = this.fresh.t += dt;
    const fall = Math.min(1, t / DROP_SECONDS);
    sprite.y = still ? y : y - DROP * Math.abs(Math.cos(fall * Math.PI * 1.5)) * (1 - fall);
    this.shine.clear();
    if (t >= SPARKLE_SECONDS) { this.fresh = null; return; }
    for (const [i, [dx, dy]] of [[1, 2], [13, 1], [14, 10], [0, 11]].entries()) {
      if (!still && Math.floor(t * 4 + i) % 3 === 0) continue;
      this.shine.rect(sprite.x + dx, y + dy - 1, 1, 3).rect(sprite.x + dx - 1, y + dy, 3, 1).fill(0xffd166);
    }
  }
}
