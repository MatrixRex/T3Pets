export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface NormalizedSpritesheetResult {
  image: RgbaImage;
  cols: number;
  rows: number;
  pixelArt: boolean;
  repacked: boolean;
  removedBackground: boolean;
}

interface RgbColor {
  r: number;
  g: number;
  b: number;
}

function colorDist(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number,
): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function saturation(r: number, g: number, b: number): number {
  return Math.max(r, g, b) - Math.min(r, g, b);
}

export function hasTransparency(img: RgbaImage): boolean {
  const { data } = img;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 245) return true;
  }
  return false;
}

function detectBorderBackgroundColors(img: RgbaImage): {
  colors: RgbColor[];
  isNeutral: boolean;
} {
  const { width, height, data } = img;
  const buckets = new Map<
    string,
    { count: number; sumR: number; sumG: number; sumB: number }
  >();
  let totalSamples = 0;

  const addSample = (x: number, y: number) => {
    const idx = (y * width + x) * 4;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    const key = `${r >> 4},${g >> 4},${b >> 4}`;
    const entry = buckets.get(key) ?? { count: 0, sumR: 0, sumG: 0, sumB: 0 };
    entry.count += 1;
    entry.sumR += r;
    entry.sumG += g;
    entry.sumB += b;
    buckets.set(key, entry);
    totalSamples += 1;
  };

  const stepX = Math.max(1, Math.floor(width / 200));
  const stepY = Math.max(1, Math.floor(height / 200));
  for (let x = 0; x < width; x += stepX) {
    addSample(x, 0);
    addSample(x, height - 1);
  }
  for (let y = 0; y < height; y += stepY) {
    addSample(0, y);
    addSample(width - 1, y);
  }

  const sorted = Array.from(buckets.values())
    .sort((a, b) => b.count - a.count)
    .map((e) => ({
      count: e.count,
      r: Math.round(e.sumR / e.count),
      g: Math.round(e.sumG / e.count),
      b: Math.round(e.sumB / e.count),
    }));

  if (sorted.length === 0 || totalSamples === 0) {
    return { colors: [], isNeutral: false };
  }

  const top1 = sorted[0];
  if (top1.count / totalSamples < 0.2) {
    return { colors: [], isNeutral: false };
  }

  const colors: RgbColor[] = [{ r: top1.r, g: top1.g, b: top1.b }];
  // Check for second checkerboard color on borders
  const top2 = sorted.find(
    (c) =>
      c.count / totalSamples >= 0.14 &&
      colorDist(c.r, c.g, c.b, top1.r, top1.g, top1.b) >= 24,
  );
  if (top2 && top1.count / totalSamples + top2.count / totalSamples >= 0.55) {
    colors.push({ r: top2.r, g: top2.g, b: top2.b });
  } else if (top1.count / totalSamples < 0.45) {
    return { colors: [], isNeutral: false };
  }

  const isNeutral = colors.every((c) => saturation(c.r, c.g, c.b) <= 22);
  return { colors, isNeutral };
}

/** Unmix a white matte from pale boundary pixels, using nearby interior colors.
 * C = alpha * foreground + (1 - alpha) * background. Only a narrow exterior
 * band is eligible; enclosed white details and already transparent art stay intact.
 */
function removeWhiteMatteFringe(img: RgbaImage, out: Uint8Array, background: RgbColor): void {
  const { width, height, data } = img;
  const band = Math.max(1, Math.min(4, Math.round(Math.min(width, height) / 128)));
  const distance = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0, tail = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const pos = y * width + x;
    if (!out[pos * 4 + 3]) continue;
    let touchesBackground = false;
    for (let dy = -1; dy <= 1 && !touchesBackground; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && ny >= 0 && nx < width && ny < height && !out[(ny * width + nx) * 4 + 3]) {
        touchesBackground = true; break;
      }
    }
    if (touchesBackground) { distance[pos] = 1; queue[tail++] = pos; }
  }
  while (head < tail) {
    const pos = queue[head++];
    if (distance[pos] > band) continue;
    const x = pos % width, y = Math.floor(pos / width);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const next = ny * width + nx;
      if (!distance[next] && out[next * 4 + 3]) { distance[next] = distance[pos] + 1; queue[tail++] = next; }
    }
  }
  const bg = [background.r, background.g, background.b];
  const radius = band * 2 + 2;
  for (let n = 0; n < tail; n++) {
    const pos = queue[n], i = pos * 4;
    if (distance[pos] > band) continue;
    const color: [number, number, number] = [data[i], data[i + 1], data[i + 2]];
    if (Math.min(...color) < 100 || saturation(...color) > 48) continue;
    const x = pos % width, y = Math.floor(pos / width);
    let bestScore = Infinity, bestAlpha = 1, bestIndex = -1;
    for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const candidate = ny * width + nx, j = candidate * 4;
      if (distance[candidate] !== band + 1 || data[j + 3] < 245) continue;
      const fg: [number, number, number] = [data[j], data[j + 1], data[j + 2]];
      if ((fg[0] + fg[1] + fg[2]) / 3 > 180) continue;
      const vector = fg.map((v, c) => v - bg[c]);
      const lengthSq = vector.reduce((sum, v) => sum + v * v, 0);
      if (!lengthSq) continue;
      const alpha = color.reduce((sum, v, c) => sum + (v - bg[c]) * vector[c], 0) / lengthSq;
      if (alpha < 0.05 || alpha >= 0.98 || colorDist(...color, ...fg) < 24) continue;
      const residual = color.reduce((sum, v, c) => sum + (v - (alpha * fg[c] + (1 - alpha) * bg[c])) ** 2, 0);
      if (residual > 100) continue;
      const score = dx * dx + dy * dy + residual * 0.25;
      if (score < bestScore) { bestScore = score; bestAlpha = alpha; bestIndex = j; }
    }
    if (bestIndex >= 0) {
      out[i] = data[bestIndex]; out[i + 1] = data[bestIndex + 1]; out[i + 2] = data[bestIndex + 2];
      out[i + 3] = Math.round(data[i + 3] * bestAlpha);
    }
  }
}

/**
 * Flood-fills from all 4 image edges to remove solid or checkerboard backgrounds on opaque sheets.
 */
export function removeOpaqueBackground(img: RgbaImage): {
  image: RgbaImage;
  removed: boolean;
} {
  if (hasTransparency(img)) {
    return { image: img, removed: false };
  }

  const { colors, isNeutral } = detectBorderBackgroundColors(img);
  if (colors.length === 0) {
    return { image: img, removed: false };
  }

  const { width, height, data } = img;
  const out = new Uint8Array(data);
  const visited = new Uint8Array(width * height);
  const tolerance = colors.length > 1 ? 26 : 30;

  const minNeutralBg = isNeutral ? Math.min(...colors.map((c) => (c.r + c.g + c.b) / 3)) : 0;
  const maxNeutralBg = isNeutral ? Math.max(...colors.map((c) => (c.r + c.g + c.b) / 3)) : 0;

  const matchesBg = (idx: number, tol: number): boolean => {
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    const sat = saturation(r, g, b);
    if (isNeutral && sat > 24) return false;
    for (const bg of colors) {
      if (colorDist(r, g, b, bg.r, bg.g, bg.b) <= tol) {
        return true;
      }
    }
    // JPEG compression blends adjacent checkerboard tiles into intermediate neutral grays
    if (colors.length >= 2 && isNeutral && sat <= 18) {
      const luma = (r + g + b) / 3;
      if (luma >= minNeutralBg - 16 && luma <= maxNeutralBg + 16) {
        return true;
      }
    }
    return false;
  };

  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;

  const tryEnqueue = (x: number, y: number) => {
    const pos = y * width + x;
    if (visited[pos]) return;
    if (!matchesBg(pos * 4, tolerance)) return;
    visited[pos] = 1;
    queue[tail++] = pos;
  };

  for (let x = 0; x < width; x += 1) {
    tryEnqueue(x, 0);
    tryEnqueue(x, height - 1);
  }
  for (let y = 0; y < height; y += 1) {
    tryEnqueue(0, y);
    tryEnqueue(width - 1, y);
  }

  while (head < tail) {
    const pos = queue[head++];
    out[pos * 4 + 3] = 0;
    const x = pos % width;
    const y = (pos - x) / width;

    if (x > 0) tryEnqueue(x - 1, y);
    if (x + 1 < width) tryEnqueue(x + 1, y);
    if (y > 0) tryEnqueue(x, y - 1);
    if (y + 1 < height) tryEnqueue(x, y + 1);
  }

  // Also clear small enclosed checkerboard pockets when 2-color neutral checkerboard is present
  if (colors.length === 2 && isNeutral) {
    for (let i = 0; i < width * height; i += 1) {
      if (visited[i]) continue;
      const idx = i * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      if (saturation(r, g, b) <= 14) {
        const minDist = Math.min(
          colorDist(r, g, b, colors[0].r, colors[0].g, colors[0].b),
          colorDist(r, g, b, colors[1].r, colors[1].g, colors[1].b),
        );
        if (minDist <= 14) {
          out[idx + 3] = 0;
          visited[i] = 1;
        }
      }
    }
  }

  // 1px JPEG/anti-alias fringe cleanup bordering transparent pixels
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const pos = y * width + x;
      if (out[pos * 4 + 3] === 0) continue;
      const hasTransparentNeighbor =
        out[(pos - 1) * 4 + 3] === 0 ||
        out[(pos + 1) * 4 + 3] === 0 ||
        out[(pos - width) * 4 + 3] === 0 ||
        out[(pos + width) * 4 + 3] === 0;
      if (!hasTransparentNeighbor) continue;
      if (matchesBg(pos * 4, tolerance + 14)) {
        out[pos * 4 + 3] = 0;
      }
    }
  }

  if (tail > 0 && colors.length === 1 && isNeutral && Math.min(colors[0].r, colors[0].g, colors[0].b) >= 245) {
    removeWhiteMatteFringe(img, out, colors[0]);
  }

  return {
    image: { width, height, data: out },
    removed: tail > 0,
  };
}

interface Band {
  start: number;
  end: number;
}

function findInkSegments(
  counts: Int32Array,
  minGap: number,
  minSize: number,
  noiseFloor = 0,
): Band[] {
  const raw: Band[] = [];
  let inSeg = false;
  let segStart = 0;
  for (let i = 0; i < counts.length; i += 1) {
    if (counts[i] > noiseFloor) {
      if (!inSeg) {
        inSeg = true;
        segStart = i;
      }
    } else if (inSeg) {
      inSeg = false;
      raw.push({ start: segStart, end: i - 1 });
    }
  }
  if (inSeg) raw.push({ start: segStart, end: counts.length - 1 });

  if (raw.length === 0) return [];

  const merged: Band[] = [{ ...raw[0] }];
  for (let i = 1; i < raw.length; i += 1) {
    const prev = merged[merged.length - 1];
    const gap = raw[i].start - prev.end - 1;
    if (gap <= minGap) {
      prev.end = raw[i].end;
    } else {
      merged.push({ ...raw[i] });
    }
  }

  return merged.filter((b) => b.end - b.start + 1 >= minSize);
}

/**
 * Merges smallest gaps between segments until segment count <= targetCount.
 */
function mergeToTargetSegments(segments: Band[], targetCount: number): Band[] {
  const list = segments.map((s) => ({ ...s }));
  while (list.length > targetCount && list.length > 1) {
    let minGap = Infinity;
    let minIdx = 0;
    for (let i = 0; i < list.length - 1; i += 1) {
      const gap = list[i + 1].start - list[i].end - 1;
      if (gap < minGap) {
        minGap = gap;
        minIdx = i;
      }
    }
    list[minIdx].end = list[minIdx + 1].end;
    list.splice(minIdx + 1, 1);
  }
  return list;
}

function tightenBox(
  img: RgbaImage,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): { x0: number; y0: number; x1: number; y1: number } | null {
  const { width, data } = img;
  let minX = x1;
  let minY = y1;
  let maxX = x0;
  let maxY = y0;
  let found = false;

  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const a = data[(y * width + x) * 4 + 3];
      if (a > 20) {
        found = true;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return found ? { x0: minX, y0: minY, x1: maxX, y1: maxY } : null;
}

function blitScaledBox(
  src: RgbaImage,
  box: { x0: number; y0: number; x1: number; y1: number },
  dst: Uint8Array,
  dstWidth: number,
  dstX: number,
  dstY: number,
  dstW: number,
  dstH: number,
): void {
  const srcW = box.x1 - box.x0 + 1;
  const srcH = box.y1 - box.y0 + 1;
  if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) return;

  for (let dy = 0; dy < dstH; dy += 1) {
    const sy = box.y0 + Math.min(srcH - 1, Math.floor((dy * srcH) / dstH));
    for (let dx = 0; dx < dstW; dx += 1) {
      const sx = box.x0 + Math.min(srcW - 1, Math.floor((dx * srcW) / dstW));
      const sIdx = (sy * src.width + sx) * 4;
      const dIdx = ((dstY + dy) * dstWidth + (dstX + dx)) * 4;
      dst[dIdx] = src.data[sIdx];
      dst[dIdx + 1] = src.data[sIdx + 1];
      dst[dIdx + 2] = src.data[sIdx + 2];
      dst[dIdx + 3] = src.data[sIdx + 3];
    }
  }
}

/**
 * Detects individual sprite rows/frames by alpha projection and repacks them into
 * a uniform, aligned spritesheet grid when spacing is irregular or oversized.
 */
export function normalizeSpritesheetImage(img: RgbaImage): NormalizedSpritesheetResult {
  const { image: cleaned, removed } = removeOpaqueBackground(img);
  const { width, height, data } = cleaned;

  const rowCounts = new Int32Array(height);
  let maxRowCount = 0;
  for (let y = 0; y < height; y += 1) {
    let count = 0;
    const rowOff = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      if (data[rowOff + x * 4 + 3] > 24) count += 1;
    }
    rowCounts[y] = count;
    if (count > maxRowCount) maxRowCount = count;
  }

  const rowNoiseFloor = maxRowCount >= 80 ? Math.floor(maxRowCount * 0.02) : 0;
  let rowBands = findInkSegments(
    rowCounts,
    Math.max(4, Math.round(height * 0.015)),
    Math.max(8, Math.round(height * 0.04)),
    rowNoiseFloor,
  );

  // If no clear bands or single tiny band, return without repacking
  if (rowBands.length === 0) {
    return {
      image: cleaned,
      cols: 4,
      rows: 3,
      pixelArt: true,
      repacked: false,
      removedBackground: removed,
    };
  }

  // Cap unreasonable noise bands to 6 max
  if (rowBands.length > 6) {
    rowBands = mergeToTargetSegments(rowBands, 3);
  }

  const rowFrames: Array<{
    baselineY: number;
    boxes: Array<{ x0: number; y0: number; x1: number; y1: number }>;
  }> = [];

  for (const rb of rowBands) {
    const colCounts = new Int32Array(width);
    let maxColCount = 0;
    for (let x = 0; x < width; x += 1) {
      let count = 0;
      for (let y = rb.start; y <= rb.end; y += 1) {
        if (data[(y * width + x) * 4 + 3] > 24) count += 1;
      }
      colCounts[x] = count;
      if (count > maxColCount) maxColCount = count;
    }

    // Merge small horizontal gaps (e.g. floating sparkles next to character)
    const minHNoise = Math.max(4, Math.round(width * 0.008));
    const colNoiseFloor = maxColCount >= 40 ? Math.floor(maxColCount * 0.01) : 0;
    let colBands = findInkSegments(
      colCounts,
      Math.max(8, Math.round(width * 0.022)),
      minHNoise,
      colNoiseFloor,
    );

    // If too many segments due to wide sparkles, merge smallest gaps down to <= 8
    if (colBands.length > 8) {
      colBands = mergeToTargetSegments(colBands, 6);
    }

    const boxes: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
    let maxBottom = rb.start;
    for (const cb of colBands) {
      const tight = tightenBox(cleaned, cb.start, rb.start, cb.end, rb.end);
      if (tight) {
        boxes.push(tight);
        if (tight.y1 > maxBottom) maxBottom = tight.y1;
      }
    }

    if (boxes.length > 0) {
      rowFrames.push({ baselineY: maxBottom, boxes });
    }
  }

  if (rowFrames.length === 0) {
    return {
      image: cleaned,
      cols: 4,
      rows: 3,
      pixelArt: true,
      repacked: false,
      removedBackground: removed,
    };
  }

  const cols = Math.max(...rowFrames.map((r) => r.boxes.length));
  const rows = rowFrames.length;

  // Check if source is already a clean exact-dimension pixel-art sheet with transparency preserved
  const alreadyCleanGrid =
    !removed &&
    width % cols === 0 &&
    height % rows === 0 &&
    width / cols <= 128 &&
    height / rows <= 128 &&
    rowFrames.every((r) => r.boxes.length === cols);

  if (alreadyCleanGrid) {
    return {
      image: cleaned,
      cols,
      rows,
      pixelArt: width / cols <= 64,
      repacked: false,
      removedBackground: false,
    };
  }

  // Compute uniform cell size grounded to each row's baseline
  let maxBoxW = 1;
  let maxBoxH = 1;
  for (const rf of rowFrames) {
    for (const box of rf.boxes) {
      const bw = box.x1 - box.x0 + 1;
      const bhFromBaseline = rf.baselineY - box.y0 + 1;
      if (bw > maxBoxW) maxBoxW = bw;
      if (bhFromBaseline > maxBoxH) maxBoxH = bhFromBaseline;
    }
  }

  const rawCell = Math.max(maxBoxW, maxBoxH);
  const pad = Math.max(2, Math.round(rawCell * 0.06));
  const rawPadded = rawCell + pad * 2;
  const targetCell = rawPadded > 96 ? 96 : rawPadded;
  const scale = targetCell / rawPadded;

  const outW = targetCell * cols;
  const outH = targetCell * rows;
  const outData = new Uint8Array(outW * outH * 4);

  for (let r = 0; r < rows; r += 1) {
    const rf = rowFrames[r];
    for (let c = 0; c < rf.boxes.length; c += 1) {
      const box = rf.boxes[c];
      const bw = box.x1 - box.x0 + 1;
      const bh = box.y1 - box.y0 + 1;
      const bottomOffset = rf.baselineY - box.y1;

      const dw = Math.max(1, Math.round(bw * scale));
      const dh = Math.max(1, Math.round(bh * scale));
      const scaledPad = Math.max(1, Math.round(pad * scale));
      const scaledBottomOff = Math.round(bottomOffset * scale);

      const dstX = c * targetCell + Math.round((targetCell - dw) / 2);
      const dstY =
        r * targetCell +
        Math.max(0, targetCell - scaledPad - scaledBottomOff - dh);

      blitScaledBox(cleaned, box, outData, outW, dstX, dstY, dw, dh);
    }
  }

  return {
    image: { width: outW, height: outH, data: outData },
    cols,
    rows,
    pixelArt: true,
    repacked: true,
    removedBackground: removed,
  };
}
