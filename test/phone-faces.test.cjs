'use strict';
// The phone app's faces are the office's sprites, made larger and nothing else (tools/phone-faces.cjs).
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { PNG } = require('pngjs');
const { faces, OUT } = require('../tools/phone-faces.cjs');

const SPRITES = path.join(__dirname, '../assets/sprites');
const read = (file) => PNG.sync.read(fs.readFileSync(file));
const at = ({ width, data }, x, y) => data.readUInt32BE((y * width + x) * 4);

test('the files are what the tool makes, for everyone and for somebody unknown', () => {
  const made = faces();
  assert.deepStrictEqual(fs.readdirSync(OUT).sort(), [...made.keys()].sort(), 'run node tools/phone-faces.cjs');
  for (const [file, image] of made) {
    const saved = read(path.join(OUT, file));
    assert.deepStrictEqual([saved.width, saved.height], [image.width, image.height], file);
    assert.ok(saved.data.equals(image.data), `${file} is old: run node tools/phone-faces.cjs`);
  }
  const people = fs.readdirSync(SPRITES).filter((f) => f.endsWith('__front_0.png')).map((f) => f.replace('__front_0.png', ''));
  assert.ok(people.length >= 10);
  for (const name of [...people, 'unknown']) for (const scale of ['', '@2x', '@3x', '@4x']) assert.ok(made.has(`${name}${scale}.png`), name + scale);
});

test('each pixel of a sprite is a whole square of the same color at every density', () => {
  const sprite = read(path.join(SPRITES, 'bear__front_0.png'));
  for (const [suffix, by] of [['', 2], ['@2x', 4], ['@3x', 6], ['@4x', 8]]) {
    const face = read(path.join(OUT, `bear${suffix}.png`));
    assert.deepStrictEqual([face.width, face.height], [sprite.width * by, sprite.height * by]);
    for (let y = 0; y < face.height; y++) for (let x = 0; x < face.width; x++) {
      if (at(face, x, y) !== at(sprite, Math.floor(x / by), Math.floor(y / by))) assert.fail(`bear${suffix} ${x},${y}`);
    }
  }
});
