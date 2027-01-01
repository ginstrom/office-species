'use strict';
const assert = require('node:assert/strict');
const jsqr = require('jsqr');

/** The text of the QR code on the desktop, read from its picture as a phone's camera would. */
async function readQr(ui) {
  await ui.until('the QR code', () => ui.run(`!!document.querySelector('[data-phone-qr]')`));
  const size = 600;
  const pixels = await ui.run(`(async () => {
    const img = document.querySelector('[data-phone-qr]');
    await img.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: ${size}, height: ${size} });
    const picture = canvas.getContext('2d');
    picture.fillStyle = '#fff';
    picture.fillRect(0, 0, ${size}, ${size});
    picture.drawImage(img, 20, 20, ${size - 40}, ${size - 40});
    const { data } = picture.getImageData(0, 0, ${size}, ${size});
    let dark = '';
    for (let i = 0; i < data.length; i += 4) dark += data[i] < 128 ? 1 : 0;
    return dark;
  })()`);
  const rgba = Uint8ClampedArray.from({ length: size * size * 4 }, (_, i) => (i % 4 < 3 && pixels[i >> 2] === '1' ? 0 : 255));
  const read = (jsqr.default ?? jsqr)(rgba, size, size);
  assert.ok(read, 'the QR code on the desktop cannot be read');
  return read.data;
}

module.exports = { readQr };
