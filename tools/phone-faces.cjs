'use strict';
// The characters' faces for the phone app, from assets/sprites: 44 by 52 points, for each screen density. React
// Native smooths a picture that it enlarges, so each pixel is already a square here.
//
//   node tools/phone-faces.cjs
//
// Run it after a sprite changes, and commit what it writes. test/phone-faces.test.cjs fails on old files.
const fs = require('node:fs');
const path = require('node:path');
const { PNG } = require('pngjs');

const ROOT = path.join(__dirname, '..');
const SPRITES = path.join(ROOT, 'assets/sprites');
const OUT = path.join(ROOT, 'mobile/assets/faces');
const FRONT = '__front_0.png';
/** A sprite is 22 by 26 pixels. In the app, each is 2 by 2 points. */
const SCALES = { '': 2, '@2x': 4, '@3x': 6, '@4x': 8 };

/** Somebody the app has no picture of: nobody's face, the size of a sprite. */
const UNKNOWN = [
  '......................',
  '......................',
  '......................',
  '.......########.......',
  '.....##oooooooo##.....',
  '....#oooooooooooo#....',
  '...#oooooooooooooo#...',
  '...#oooooooooooooo#...',
  '..#oooooooooooooooo#..',
  '..#oooooooooooooooo#..',
  '..#oooo##oooo##oooo#..',
  '..#oooo##oooo##oooo#..',
  '..#oooooooooooooooo#..',
  '..#oooooooooooooooo#..',
  '...#oooooooooooooo#...',
  '...#oooooo##oooooo#...',
  '....#oooooooooooo#....',
  '.....##oooooooo##.....',
  '.......########.......',
  '.....##oooooooo##.....',
  '....#oooooooooooo#....',
  '...#oooooooooooooo#...',
  '...#oooooooooooooo#...',
  '...#oooooooooooooo#...',
  '...################...',
  '......................'
];
const COLORS = { '.': [0, 0, 0, 0], '#': [0x4a, 0x42, 0x38, 255], o: [0xb5, 0xaa, 0x98, 255] };

function drawn(rows) {
  return { width: rows[0].length, height: rows.length, data: Buffer.from(rows.flatMap((row) => [...row].flatMap((c) => COLORS[c]))) };
}

function larger({ width, height, data }, by) {
  const image = new PNG({ width: width * by, height: height * by });
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const from = (Math.floor(y / by) * width + Math.floor(x / by)) * 4;
      data.copy(image.data, (y * image.width + x) * 4, from, from + 4);
    }
  }
  return image;
}

/** Every file's name and picture. */
function faces() {
  const sprites = fs.readdirSync(SPRITES).filter((f) => f.endsWith(FRONT)).sort()
    .map((f) => [f.slice(0, -FRONT.length), PNG.sync.read(fs.readFileSync(path.join(SPRITES, f)))]);
  return new Map([...sprites, ['unknown', drawn(UNKNOWN)]]
    .flatMap(([name, image]) => Object.entries(SCALES).map(([suffix, by]) => [`${name}${suffix}.png`, larger(image, by)])));
}

module.exports = { faces, OUT };

if (require.main === module) {
  fs.mkdirSync(OUT, { recursive: true });
  for (const [file, image] of faces()) fs.writeFileSync(path.join(OUT, file), PNG.sync.write(image));
}
