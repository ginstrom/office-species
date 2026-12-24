/**
 * Our office: its map, its tiles, and where things stand on it.
 *
 * The scene (scene/office/themeRegistry.ts) is upstream's and reads this. The
 * map is assets/maps/office.tmj, edited in Tiled. Its tiles are drawn in art/
 * and exported by sprite-tool, so nothing here is a tile number typed by hand.
 *
 * OfficeFloor.tsx also has a few places of its own: the note stands on row 11,
 * the ASK ME board over columns 15 to 17, and the coffee machine's steam at
 * (26, 17). The map keeps to those. test/office-map.test.cjs checks the rest.
 */
import tilesUrl from '@assets/tiles/office.png?url';
import tileset from '@assets/tiles/office.tsj?raw';
import tiles from '@assets/tiles/office.tiles.json';
import mapRaw from '@assets/maps/office.tmj?raw';
import type { AnchorConfig, CoffeeConfig, ErrandSpot, MonitorConfig, TilesetEntry } from '@/scene/office/themeRegistry';

const FIRST_GID = 1;

const deskOff = tiles.sprites.desk_off.frames.main;
const deskOn = tiles.sprites.desk_on.frames.main;

const { image, imagewidth, imageheight, tilewidth, tileheight, columns, tilecount } = JSON.parse(tileset);

export const FLOOR_MAP = mapRaw;

export const FLOOR_TILESETS: TilesetEntry[] = [
  { url: tilesUrl, firstgid: FIRST_GID, image, imagewidth, imageheight, tilewidth, tileheight, columns, tilecount }
];

export const FLOOR_MONITOR: MonitorConfig = {
  offTopLeftGid: FIRST_GID + deskOff[0][0],
  onGids: deskOn.flatMap((row, dy) => row.map((tile, dx) => [FIRST_GID + tile, dx, dy] as const))
};

/** The copier. The map paints it at rest, and scene/office/Copier.ts draws it printing and jammed. */
export const FLOOR_COPIER = {
  tile: { x: 23, y: 2 },
  frames: Object.fromEntries(Object.entries(tiles.sprites.copier.frames)
    .map(([name, rows]) => [name, rows.map((row) => row.map((tile) => FIRST_GID + tile))]))
};

/** The break room's shelf, and what can turn up on it. */
export const FLOOR_SHELF = {
  tile: { x: 25, y: 11 },
  things: Object.fromEntries(Object.entries(tiles.sprites).filter(([name]) => name.startsWith('souvenir_') && name !== 'souvenir_shelf')
    .map(([name, sprite]) => [name.slice('souvenir_'.length), FIRST_GID + (sprite.frames as { main: number[][] }).main[0][0]])) as Record<string, number>
};

/** What an animal keeps on the left of its desk, in place of the usual notepad. */
export const FLOOR_DESK_THINGS = Object.fromEntries(Object.entries(tiles.sprites)
  .filter(([name]) => name.startsWith('desk_side_'))
  .map(([name, sprite]) => [name.slice('desk_side_'.length), FIRST_GID + (sprite.frames as { main: number[][] }).main[0][0]])) as Record<string, number | undefined>;
export const FLOOR_DESK_SIDE = FIRST_GID + tiles.sprites.desk_side.frames.main[0][0];

export const FLOOR_COFFEE: CoffeeConfig = {
  trayTile: { x: 29, y: 15 },
  trayStand: { x: 29, y: 16 },
  machineStand: { x: 26, y: 20 },
  sinkTile: { x: 28, y: 18 },
  sinkStand: { x: 28, y: 20 },
  maxCups: 4
};

/** In map pixels: the Monday notice, on the meeting room's wall, and the sign over the basement. */
export const FLOOR_NOTICE = { x: 132, y: 22 };
export const FLOOR_BASEMENT_SIGN = { x: 26.5 * 16, y: 7 * 16 + 1 };

/** Desks nobody asks for. The pig has the first, and the rest are for people with nothing to do. */
export const BASEMENT_SEATS = ['desk-basement-1', 'desk-basement-2', 'desk-basement-3'];

export const FLOOR_ANCHORS: AnchorConfig = {
  calendar: { x: 4, y: 1 },
  boards: { x: 6, y: 10 },
  clock: { x: 1, y: 1 }
};

export const FLOOR_ERRANDS: ErrandSpot[] = [
  { kind: 'water', stand: { x: 2, y: 20 }, facing: 'left', fx: { x: 1, y: 20 }, duration: 4.5 },
  { kind: 'water', stand: { x: 22, y: 20 }, facing: 'right', fx: { x: 23, y: 20 }, duration: 4.5 },
  { kind: 'water', stand: { x: 30, y: 20 }, facing: 'right', fx: { x: 31, y: 20 }, duration: 4.5 },
  { kind: 'water', stand: { x: 17, y: 4 }, facing: 'up', fx: { x: 17, y: 3 }, duration: 4.5 },
  // The boss's office is the boss's: nobody else runs an errand in there.
  { kind: 'water', stand: { x: 6, y: 4 }, facing: 'up', fx: { x: 6, y: 3 }, duration: 4.5, godOnly: true },
  { kind: 'smoke', stand: { x: 2, y: 3 }, facing: 'up', fx: { x: 2, y: 1 }, duration: 18, godOnly: true },
  { kind: 'window', stand: { x: 10, y: 3 }, facing: 'up', fx: { x: 10, y: 1 }, duration: 5 },
  { kind: 'window', stand: { x: 15, y: 3 }, facing: 'up', fx: { x: 14, y: 1 }, duration: 5 },
  { kind: 'dispenser', stand: { x: 16, y: 4 }, facing: 'up', fx: { x: 16, y: 3 }, duration: 3.5 },
  { kind: 'dispenser', stand: { x: 32, y: 4 }, facing: 'up', fx: { x: 32, y: 3 }, duration: 3.5 },
  { kind: 'fridge', stand: { x: 29, y: 20 }, facing: 'up', fx: { x: 29, y: 19 }, duration: 3.2 },
  { kind: 'shelf', stand: { x: 30, y: 20 }, facing: 'up', fx: { x: 30, y: 18 }, duration: 4 },
  { kind: 'bin', stand: { x: 18, y: 20 }, facing: 'left', fx: { x: 17, y: 20 }, duration: 2.6 },
  { kind: 'bin', stand: { x: 31, y: 16 }, facing: 'right', fx: { x: 32, y: 16 }, duration: 2.6 }
];
