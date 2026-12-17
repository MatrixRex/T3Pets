import type { RgbaImage } from "./spriteNormalizer";

export interface PixelizerOptions {
  frameSize: 16 | 32 | 64;
  colors: 16 | 32 | 64;
  removeSpeckles: boolean;
}

type Color = { rgb: number[]; count: number };

function paletteFor(data: Uint8Array, limit: number): number[][] {
  const histogram = new Map<number, Color>();
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    const key = (data[i] >> 3) * 1024 + (data[i + 1] >> 3) * 32 + (data[i + 2] >> 3);
    const color = histogram.get(key) ?? { rgb: [0, 0, 0], count: 0 };
    for (let c = 0; c < 3; c++) color.rgb[c] += data[i + c];
    color.count++;
    histogram.set(key, color);
  }
  const colors = [...histogram.values()];
  for (const color of colors) color.rgb = color.rgb.map(v => v / color.count);
  if (!colors.length) return [];
  const boxes = [colors];
  // Weighted median cut keeps uncommon accents while merging noisy shades.
  while (boxes.length < limit) {
    let best = -1;
    let channel = 0;
    let score = -1;
    for (let b = 0; b < boxes.length; b++) {
      if (boxes[b].length < 2) continue;
      const weight = boxes[b].reduce((sum, c) => sum + c.count, 0);
      for (let c = 0; c < 3; c++) {
        const values = boxes[b].map(color => color.rgb[c]);
        const candidate = (Math.max(...values) - Math.min(...values)) * Math.sqrt(weight);
        if (candidate > score) { best = b; channel = c; score = candidate; }
      }
    }
    if (best < 0) break;
    const box = boxes[best].sort((a, b) => a.rgb[channel] - b.rgb[channel]);
    const half = box.reduce((sum, c) => sum + c.count, 0) / 2;
    let sum = 0;
    let split = 1;
    for (; split < box.length; split++) {
      sum += box[split - 1].count;
      if (sum >= half) break;
    }
    boxes.splice(best, 1, box.slice(0, split), box.slice(split));
  }
  return boxes.map(box => {
    const weight = box.reduce((sum, c) => sum + c.count, 0);
    return [0, 1, 2].map(c => Math.round(box.reduce((sum, color) => sum + color.rgb[c] * color.count, 0) / weight));
  });
}

/** Processes each frame separately, with a single palette for the whole animation. */
export function pixelizeSpritesheet(
  image: RgbaImage, cols: number, rows: number, options: PixelizerOptions,
): RgbaImage {
  if (![16, 32, 64].includes(options?.frameSize) || ![16, 32, 64].includes(options?.colors) ||
      typeof options.removeSpeckles !== "boolean") throw new Error("Invalid pixelizer options.");
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols > 32 || rows > 32 ||
      !Number.isInteger(image.width) || !Number.isInteger(image.height) || image.width < cols || image.height < rows ||
      image.data.length !== image.width * image.height * 4) throw new Error("Invalid spritesheet grid or image.");
  const size = options.frameSize;
  const width = cols * size;
  const height = rows * size;
  const data = new Uint8Array(width * height * 4);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const left = Math.floor(col * image.width / cols);
      const top = Math.floor(row * image.height / rows);
      const sw = Math.floor((col + 1) * image.width / cols) - left;
      const sh = Math.floor((row + 1) * image.height / rows) - top;
      const scale = Math.min(size / sw, size / sh);
      const dw = Math.max(1, Math.round(sw * scale));
      const dh = Math.max(1, Math.round(sh * scale));
      const offsetX = Math.floor((size - dw) / 2);
      const offsetY = size - dh;
      for (let y = 0; y < dh; y++) {
        for (let x = 0; x < dw; x++) {
          // Area coverage removes translucent fringes without sampling adjacent frames.
          const x0 = x * sw / dw, x1 = (x + 1) * sw / dw;
          const y0 = y * sh / dh, y1 = (y + 1) * sh / dh;
          let alpha = 0;
          const buckets = new Map<number, { weight: number; rgb: number[] }>();
          for (let sy = Math.floor(y0); sy < Math.ceil(y1); sy++) {
            for (let sx = Math.floor(x0); sx < Math.ceil(x1); sx++) {
              const i = ((top + sy) * image.width + left + sx) * 4;
              const area = (Math.min(sx + 1, x1) - Math.max(sx, x0)) * (Math.min(sy + 1, y1) - Math.max(sy, y0));
              const weight = area * image.data[i + 3] / 255;
              alpha += weight;
              if (!weight) continue;
              const key = (image.data[i] >> 4) * 256 + (image.data[i + 1] >> 4) * 16 + (image.data[i + 2] >> 4);
              const bucket = buckets.get(key) ?? { weight: 0, rgb: [0, 0, 0] };
              bucket.weight += weight;
              for (let c = 0; c < 3; c++) bucket.rgb[c] += image.data[i + c] * weight;
              buckets.set(key, bucket);
            }
          }
          if (alpha < (x1 - x0) * (y1 - y0) * 0.5) continue;
          const dominant = [...buckets.values()].sort((a, b) => b.weight - a.weight)[0];
          if (!dominant) continue;
          const dest = ((row * size + offsetY + y) * width + col * size + offsetX + x) * 4;
          for (let c = 0; c < 3; c++) data[dest + c] = Math.round(dominant.rgb[c] / dominant.weight);
          data[dest + 3] = 255;
        }
      }
      if (options.removeSpeckles) {
        const isolated: number[] = [];
        for (let y = 0; y < size; y++) {
          for (let x = 0; x < size; x++) {
            const i = ((row * size + y) * width + col * size + x) * 4;
            if (!data[i + 3]) continue;
            let neighbors = 0;
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
              if ((!dx && !dy) || x + dx < 0 || y + dy < 0 || x + dx >= size || y + dy >= size) continue;
              if (data[i + (dy * width + dx) * 4 + 3]) neighbors++;
            }
            if (!neighbors) isolated.push(i);
          }
        }
        for (const i of isolated) data.fill(0, i, i + 4);
      }
    }
  }
  const palette = paletteFor(data, options.colors);
  const cache = new Map<number, number[]>();
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    const key = data[i] * 65536 + data[i + 1] * 256 + data[i + 2];
    let color = cache.get(key);
    if (!color) {
      let distance = Infinity;
      for (const candidate of palette) {
        const next = candidate.reduce((sum, value, c) => sum + (value - data[i + c]) ** 2, 0);
        if (next < distance) { distance = next; color = candidate; }
      }
      cache.set(key, color!);
    }
    data.set(color!, i);
  }
  return { width, height, data };
}
