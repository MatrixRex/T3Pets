import test from "node:test";
import assert from "node:assert/strict";
import { pixelizeSpritesheet, type PixelizerOptions } from "../shared/pixelizer";
import type { RgbaImage } from "../shared/spriteNormalizer";

const options: PixelizerOptions = { frameSize: 32, colors: 16, removeSpeckles: false };
function image(width: number, height: number): RgbaImage {
  return { width, height, data: new Uint8Array(width * height * 4) };
}
function paint(img: RgbaImage, x: number, y: number, color: number[]) {
  img.data.set(color, (y * img.width + x) * 4);
}

test("pixelizer keeps adjacent frames separate, preserves animation layout and source bytes", () => {
  const src = image(128, 64);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 128; x++) {
    paint(src, x, y, x < 64 ? [240, 30, 10, 255] : [10, 40, 240, 255]);
  }
  const original = src.data.slice();
  const result = pixelizeSpritesheet(src, 2, 1, options);
  assert.equal(result.width, 64);
  assert.equal(result.height, 32);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 64; x++) {
    assert.deepEqual([...result.data.slice((y * 64 + x) * 4, (y * 64 + x) * 4 + 4)],
      x < 32 ? [240, 30, 10, 255] : [10, 40, 240, 255]);
  }
  assert.deepEqual(src.data, original);
});

test("pixelizer removes translucent fringes and optional isolated noise", () => {
  const src = image(32, 32);
  paint(src, 4, 4, [255, 0, 0, 255]);
  paint(src, 10, 10, [0, 255, 0, 90]);
  paint(src, 15, 15, [10, 20, 240, 255]);
  paint(src, 16, 15, [10, 20, 240, 255]);
  const result = pixelizeSpritesheet(src, 1, 1, { ...options, removeSpeckles: true });
  assert.equal(result.data[(4 * 32 + 4) * 4 + 3], 0);
  assert.equal(result.data[(10 * 32 + 10) * 4 + 3], 0);
  assert.equal(result.data[(15 * 32 + 15) * 4 + 3], 255);
  assert.equal(pixelizeSpritesheet(src, 1, 1, options).data[(4 * 32 + 4) * 4 + 3], 255);
});

test("pixelizer uses a bounded shared palette and produces deterministic binary-alpha pixels", () => {
  const src = image(64, 32);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 64; x++) {
    paint(src, x, y, [(x % 32) * 8, y * 8, (x % 32 + y) * 4, 220]);
  }
  const result = pixelizeSpritesheet(src, 2, 1, options);
  const colors = new Set<string>();
  for (let i = 0; i < result.data.length; i += 4) {
    assert.ok(result.data[i + 3] === 0 || result.data[i + 3] === 255);
    if (result.data[i + 3]) colors.add([...result.data.slice(i, i + 3)].join(","));
  }
  assert.ok(colors.size <= 16 && colors.size > 1);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const i = (y * 64 + x) * 4;
    assert.deepEqual(result.data.slice(i, i + 4), result.data.slice(i + 128, i + 132));
  }
  assert.deepEqual(result, pixelizeSpritesheet(src, 2, 1, options));
});

test("pixelizer handles transparent and non-square frames without stretching", () => {
  const src = image(32, 16);
  assert.ok(pixelizeSpritesheet(src, 1, 1, options).data.every(v => v === 0));
  src.data.fill(255);
  const result = pixelizeSpritesheet(src, 1, 1, options);
  assert.equal(result.data[(15 * 32) * 4 + 3], 0);
  assert.equal(result.data[(16 * 32) * 4 + 3], 255);
  assert.equal(result.data[(31 * 32) * 4 + 3], 255);
});

test("pixelizer rejects invalid grid and unsupported processing sizes", () => {
  assert.throws(() => pixelizeSpritesheet(image(32, 32), 0, 1, options), /Invalid/);
  assert.throws(() => pixelizeSpritesheet(image(32, 32), 1, 1, { ...options, frameSize: 999 as 32 }), /Invalid/);
});
