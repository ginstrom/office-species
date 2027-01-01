'use strict';
// Openings and parts (src/shared/phone/channel.ts): how a message larger than Noise allows is cut up and put together again.

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const loadTs = require('./load-ts.cjs');

const channel = loadTs('src/shared/phone/channel.ts');
const { PHONE_LIMITS } = loadTs('src/shared/phone/limits.ts');
const { OPENING_BYTES, PART_BYTES, writeOpening, readOpening, splitMessage, createJoiner } = channel;

const MAX = PHONE_LIMITS.officeMessageBytes;
const bytes = (n) => new Uint8Array(randomBytes(n));
const same = (a, b) => Buffer.from(a).equals(Buffer.from(b));
const part = (marker, n) => { const p = new Uint8Array(1 + n); p[0] = marker; return p; };

function joined(message, max = MAX) {
  const joiner = createJoiner(max);
  const parts = splitMessage(message);
  for (const p of parts.slice(0, -1)) assert.equal(joiner.push(p), null);
  return joiner.push(parts.at(-1));
}

// ── Parts ───────────────────────────────────────────────────────────────────

test('a part with its marker and its tag is as long as Noise allows', () => {
  assert.equal(PART_BYTES, 65_518);
  assert.equal(PART_BYTES + 1 + 16, 65_535);
});

test('a message of any size comes back whole, in as few parts as it can', () => {
  for (const [size, count] of [[0, 1], [1, 1], [65_518, 1], [65_519, 2], [131_036, 2], [131_037, 3], [MAX, 17]]) {
    const message = bytes(size);
    const parts = splitMessage(message);
    assert.equal(parts.length, count, `${size} bytes`);
    assert.deepEqual(parts.map((p) => p[0]), [...Array(count - 1).fill(1), 0], `${size} bytes: the markers`);
    assert.ok(parts.slice(0, -1).every((p) => p.byteLength === 1 + PART_BYTES), `${size} bytes: full parts`);
    assert.ok(same(joined(message), message), `${size} bytes`);
  }
});

test('the longest message from a phone is two parts', () => {
  const message = bytes(PHONE_LIMITS.fromPhoneBytes);
  assert.equal(splitMessage(message).length, 2);
  assert.ok(same(joined(message, PHONE_LIMITS.fromPhoneBytes), message));
});

test('one byte more than the most is refused, in many parts or in one', () => {
  assert.throws(() => joined(bytes(MAX + 1)));
  assert.throws(() => joined(bytes(PHONE_LIMITS.fromPhoneBytes + 1), PHONE_LIMITS.fromPhoneBytes));
  assert.ok(createJoiner(10).push(part(0, 10)));
  assert.throws(() => createJoiner(10).push(part(0, 11)));
});

test('a part without a marker, or with another one, is refused', () => {
  assert.throws(() => createJoiner(MAX).push(new Uint8Array(0)));
  for (const marker of [2, 3, 0x7b, 0x80, 0xff]) {
    assert.throws(() => createJoiner(MAX).push(part(marker, 5)), `marker ${marker}`);
    assert.throws(() => createJoiner(MAX).push(part(marker, PART_BYTES)), `marker ${marker}, a full part`);
  }
});

test('a part before the last that is not full is refused', () => {
  for (const size of [0, 1, PART_BYTES - 1, PART_BYTES + 1]) {
    assert.throws(() => createJoiner(MAX).push(part(1, size)), `${size} bytes, the first`);
    const joiner = createJoiner(MAX);
    joiner.push(part(1, PART_BYTES));
    assert.throws(() => joiner.push(part(1, size)), `${size} bytes, the second`);
  }
});

test('a last part that is longer than a part is refused', () => {
  assert.throws(() => createJoiner(MAX).push(part(0, PART_BYTES + 1)));
});

test('an endless row of parts stops at the first that goes over the most', () => {
  const joiner = createJoiner(MAX);
  const endless = part(1, PART_BYTES);
  for (let i = 0; i < 16; i++) assert.equal(joiner.push(endless), null);
  assert.throws(() => joiner.push(endless), /too long/);
});

test('after a refusal nothing more is joined, not even a good message', () => {
  const joiner = createJoiner(MAX);
  joiner.push(part(1, PART_BYTES));
  assert.throws(() => joiner.push(part(2, 1)));
  assert.throws(() => joiner.push(part(0, 1)));
  assert.throws(() => joiner.push(part(0, 1)));
});

test('one joiner takes message after message, and nothing of one is in the next', () => {
  const joiner = createJoiner(MAX);
  for (const size of [70_000, 3, 200_000, 0, 65_519]) {
    const message = bytes(size);
    let whole = null;
    for (const p of splitMessage(message)) whole = joiner.push(p);
    assert.ok(whole && same(whole, message), `${size} bytes`);
  }
});

test('two joiners share nothing', () => {
  const [a, b] = [createJoiner(MAX), createJoiner(MAX)];
  a.push(part(1, PART_BYTES));
  assert.equal(b.push(part(0, 4)).byteLength, 4);
  assert.equal(a.push(part(0, 4)).byteLength, PART_BYTES + 4);
});

// ── Openings ────────────────────────────────────────────────────────────────

test('an opening is five bytes, and the handshake message follows it', () => {
  const versions = { use: 2, min: 1, max: 255 };
  assert.equal(OPENING_BYTES, 5);
  assert.deepEqual([...writeOpening(versions)], [0x4f, 0x53, 2, 1, 255]);
  assert.deepEqual(readOpening(writeOpening(versions)), { versions, handshake: new Uint8Array(0) });
  const handshake = bytes(96);
  const read = readOpening(writeOpening(versions, handshake));
  assert.deepEqual(read, { versions, handshake });
  assert.equal(read.handshake.byteOffset, 0, 'a copy: salty-crypto reads from the start of the buffer');
});

test('the handshake message is a copy from a Node buffer too', () => {
  const frame = Buffer.from(writeOpening({ use: 2, min: 2, max: 2 }, new Uint8Array([7, 8])));
  const read = readOpening(frame);
  frame.fill(0);
  assert.deepEqual([...read.handshake], [7, 8]);
});

test('what is cut short, begins otherwise or states version 0 is no opening', () => {
  const good = writeOpening({ use: 2, min: 2, max: 2 }, bytes(48));
  for (let n = 0; n < OPENING_BYTES; n++) assert.equal(readOpening(good.slice(0, n)), null, `${n} bytes`);
  for (const at of [0, 1]) { const bad = good.slice(); bad[at] ^= 0x20; assert.equal(readOpening(bad), null, `byte ${at}`); }
  for (const at of [2, 3, 4]) { const bad = good.slice(); bad[at] = 0; assert.equal(readOpening(bad), null, `byte ${at}`); }
});

test('a version that is not 1 to 255 cannot be written', () => {
  for (const bad of [0, 256, -1, 1.5, NaN]) {
    for (const key of ['use', 'min', 'max']) assert.throws(() => writeOpening({ use: 2, min: 2, max: 2, [key]: bad }), `${key} ${bad}`);
  }
});
