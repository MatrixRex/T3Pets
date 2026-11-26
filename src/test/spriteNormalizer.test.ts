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
