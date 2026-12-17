import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeSpritesheetImage,
  removeOpaqueBackground,
} from "../shared/spriteNormalizer";
import { guessSpritesheetLayout } from "../shared/petSprites";

function makeCheckerboard(w: number, h: number, block = 8): Uint8Array {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const idx = (y * w + x) * 4;
      const dark = ((Math.floor(x / block) + Math.floor(y / block)) & 1) === 0;
      const v = dark ? 88 : 142;
      data[idx] = v;
      data[idx + 1] = v;
      data[idx + 2] = v;
      data[idx + 3] = 255;
    }
  }
  return data;
}

function paintBox(
  data: Uint8Array,
  w: number,
  x0: number,
  y0: number,
  bw: number,
  bh: number,
  rgba: [number, number, number, number],
) {
  for (let y = y0; y < y0 + bh; y += 1) {
    for (let x = x0; x < x0 + bw; x += 1) {
      const idx = (y * w + x) * 4;
      data[idx] = rgba[0];
      data[idx + 1] = rgba[1];
      data[idx + 2] = rgba[2];
      data[idx + 3] = rgba[3];
    }
  }
}

test("removeOpaqueBackground removes gray checkerboard while preserving sprite body", () => {
  const w = 120;
  const h = 60;
  const data = makeCheckerboard(w, h, 8);
  // Paint a colored sprite with dark outline & white belly inside
  paintBox(data, w, 40, 15, 30, 30, [28, 28, 36, 255]);
  paintBox(data, w, 44, 19, 22, 22, [245, 245, 245, 255]);

  const res = removeOpaqueBackground({ width: w, height: h, data });
  assert.equal(res.removed, true);
  // Corner checkerboard is transparent
  assert.equal(res.image.data[3], 0);
  // Interior white belly stays opaque
  const bellyIdx = (30 * w + 55) * 4;
  assert.equal(res.image.data[bellyIdx + 3], 255);
  assert.equal(res.image.data[bellyIdx], 245);
});

test("white-background cleanup unmixes blended edge pixels while preserving enclosed white details", () => {
  const width = 80, height = 60;
  const data = new Uint8Array(width * height * 4).fill(255);
  paintBox(data, width, 20, 16, 26, 28, [20, 30, 50, 255]);
  // This fringe is half dark outline, half white matte, not solid gray art.
  paintBox(data, width, 19, 20, 1, 20, [138, 143, 153, 255]);
  paintBox(data, width, 46, 20, 1, 20, [138, 143, 153, 255]);
  paintBox(data, width, 26, 24, 10, 10, [255, 255, 255, 255]);
  const source = data.slice();
  const result = removeOpaqueBackground({ width, height, data });
  for (const x of [19, 46]) {
    const edge = (28 * width + x) * 4;
    assert.deepEqual([...result.image.data.slice(edge, edge + 3)], [20, 30, 50]);
    assert.ok(result.image.data[edge + 3] >= 120 && result.image.data[edge + 3] <= 135);
  }
  const whiteDetail = (28 * width + 30) * 4;
  assert.deepEqual([...result.image.data.slice(whiteDetail, whiteDetail + 4)], [255, 255, 255, 255]);
  assert.equal(result.image.data[3], 0);
  assert.deepEqual(data, source);
  assert.deepEqual(removeOpaqueBackground(result.image).image.data, result.image.data);
});

test("already transparent pixel art keeps its colors, white details, and alpha unchanged", () => {
  const width = 48, height = 48;
  const data = new Uint8Array(width * height * 4);
  paintBox(data, width, 8, 8, 30, 30, [25, 25, 45, 255]);
  paintBox(data, width, 9, 9, 5, 5, [255, 255, 255, 255]);
  paintBox(data, width, 7, 16, 1, 8, [200, 200, 210, 128]);
  const source = data.slice();
  const result = removeOpaqueBackground({ width, height, data });
  assert.equal(result.removed, false);
  assert.deepEqual(result.image.data, source);
});

test("normalizeSpritesheetImage extracts uneven 6x3 sprites and repacks into uniform grid", () => {
  const w = 360;
  const h = 180;
  const data = makeCheckerboard(w, h, 6);

  // Paint 3 rows x 6 uneven sprites
  const colPositions = [14, 72, 134, 192, 250, 308];
  const rowPositions = [10, 68, 126];
  for (let r = 0; r < rowPositions.length; r += 1) {
    for (let c = 0; c < colPositions.length; c += 1) {
      paintBox(data, w, colPositions[c], rowPositions[r], 32, 36, [255, 110, 160, 255]);
    }
  }

  const normalized = normalizeSpritesheetImage({ width: w, height: h, data });
  assert.equal(normalized.removedBackground, true);
  assert.equal(normalized.repacked, true);
  assert.equal(normalized.cols, 6);
  assert.equal(normalized.rows, 3);
  assert.equal(normalized.image.width % 6, 0);
  assert.equal(normalized.image.height % 3, 0);
});

test("guessSpritesheetLayout recognizes ~2:1 sheets like 2000x989 as 6x3", () => {
  const guessed = guessSpritesheetLayout(2000, 989);
  assert.equal(guessed.cols, 6);
  assert.equal(guessed.rows, 3);
});
