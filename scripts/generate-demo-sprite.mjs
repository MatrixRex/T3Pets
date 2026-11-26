import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outPath = join(root, "assets", "demo-pet-spritesheet.png");

const FRAME_W = 32;
const FRAME_H = 32;
const COLS = 6;
const ROWS = 3;
const IMG_W = FRAME_W * COLS;
const IMG_H = FRAME_H * ROWS;

// RGBA buffer initialized to transparent
const pixels = new Uint8Array(IMG_W * IMG_H * 4);

const COLORS = {
  outline: [28, 28, 36, 255],
  body: [245, 246, 250, 255],
  shade: [212, 216, 228, 255],
  belly: [255, 255, 255, 255],
  earPink: [251, 133, 162, 255],
  cheek: [253, 164, 175, 220],
  eye: [24, 24, 34, 255],
  eyeGlow: [56, 189, 248, 255],
  shadow: [10, 12, 18, 85],
  // Working props
  deskDark: [39, 44, 60, 255],
  deskLight: [71, 85, 105, 255],
  screen: [59, 130, 246, 255],
  screenGlow: [125, 211, 252, 255],
  sparkBlue: [96, 165, 250, 240],
  sparkCyan: [34, 211, 238, 240],
  // Completed props
  gold: [250, 204, 21, 255],
  emerald: [74, 222, 128, 255],
  sparkWhite: [255, 255, 255, 240],
};

function setPx(col, row, x, y, rgba) {
  if (x < 0 || x >= FRAME_W || y < 0 || y >= FRAME_H) return;
  const gx = col * FRAME_W + Math.round(x);
  const gy = row * FRAME_H + Math.round(y);
  const idx = (gy * IMG_W + gx) * 4;
  pixels[idx] = rgba[0];
  pixels[idx + 1] = rgba[1];
  pixels[idx + 2] = rgba[2];
  pixels[idx + 3] = rgba[3];
}

function fillRect(col, row, x, y, w, h, rgba) {
  for (let dy = 0; dy < h; dy += 1) {
    for (let dx = 0; dx < w; dx += 1) {
      setPx(col, row, x + dx, y + dy, rgba);
    }
  }
}

function drawGroundShadow(col, row, widthOffset = 0) {
  const x0 = 9 - widthOffset;
  const w = 14 + widthOffset * 2;
  fillRect(col, row, x0, 28, w, 2, COLORS.shadow);
  fillRect(col, row, x0 + 2, 27, w - 4, 1, COLORS.shadow);
}

function drawCatBase(col, row, opts = {}) {
  const {
    dy = 0,
    blink = false,
    happyEyes = false,
    tailMode = 0, // 0..5 sway
    earTwitch = false,
    pawsUp = false,
    typingFrame = -1,
    leanForward = false,
  } = opts;

  const yOff = dy;

  // Tail behind body
  const tailX = leanForward ? 7 : 6;
  const tailTips = [
    [tailX, 21, tailX - 1, 19, tailX, 17],
    [tailX, 21, tailX - 2, 20, tailX - 2, 18],
    [tailX, 21, tailX - 2, 21, tailX - 3, 20],
    [tailX, 21, tailX - 2, 20, tailX - 1, 18],
    [tailX, 21, tailX - 1, 19, tailX + 1, 17],
    [tailX, 21, tailX, 19, tailX + 1, 18],
  ];
  const t = tailTips[tailMode % tailTips.length];
  for (let i = 0; i < 3; i += 1) {
    const tx = t[i * 2];
    const ty = t[i * 2 + 1] + yOff;
    fillRect(col, row, tx - 1, ty - 1, 3, 3, COLORS.outline);
    setPx(col, row, tx, ty, i === 2 ? COLORS.body : COLORS.shade);
    setPx(col, row, tx, ty - 1, COLORS.body);
  }

  // Body outline + fill (chubby oval)
  fillRect(col, row, 9, 16 + yOff, 14, 11, COLORS.outline);
  fillRect(col, row, 8, 18 + yOff, 16, 8, COLORS.outline);
  fillRect(col, row, 10, 17 + yOff, 12, 9, COLORS.body);
  fillRect(col, row, 9, 19 + yOff, 14, 6, COLORS.body);

  // Shading along bottom & left of body
  fillRect(col, row, 10, 24 + yOff, 12, 2, COLORS.shade);
  fillRect(col, row, 9, 20 + yOff, 2, 4, COLORS.shade);
  // Belly highlight
  fillRect(col, row, 13, 19 + yOff, 6, 5, COLORS.belly);

  // Feet
  if (!pawsUp) {
    fillRect(col, row, 10, 26 + yOff, 4, 2, COLORS.outline);
    fillRect(col, row, 11, 26 + yOff, 2, 1, COLORS.body);
    fillRect(col, row, 18, 26 + yOff, 4, 2, COLORS.outline);
    fillRect(col, row, 19, 26 + yOff, 2, 1, COLORS.body);
  } else {
    // Tucked jumping feet
    fillRect(col, row, 11, 26 + yOff, 3, 2, COLORS.outline);
    fillRect(col, row, 12, 26 + yOff, 1, 1, COLORS.body);
    fillRect(col, row, 18, 26 + yOff, 3, 2, COLORS.outline);
    fillRect(col, row, 19, 26 + yOff, 1, 1, COLORS.body);
  }

  // Head position
  const hx = leanForward ? 1 : 0;
  const hy = yOff + (leanForward ? 1 : 0);

  // Ears
  const leftEarY = earTwitch ? 5 + hy : 6 + hy;
  // Left ear
  fillRect(col, row, 9 + hx, leftEarY, 4, 4, COLORS.outline);
  fillRect(col, row, 10 + hx, leftEarY - 1, 2, 1, COLORS.outline);
  fillRect(col, row, 10 + hx, leftEarY + 1, 2, 3, COLORS.body);
  setPx(col, row, 11 + hx, leftEarY + 2, COLORS.earPink);

  // Right ear
  fillRect(col, row, 19 + hx, 6 + hy, 4, 4, COLORS.outline);
  fillRect(col, row, 20 + hx, 5 + hy, 2, 1, COLORS.outline);
  fillRect(col, row, 20 + hx, 7 + hy, 2, 3, COLORS.body);
  setPx(col, row, 20 + hx, 8 + hy, COLORS.earPink);

  // Head silhouette
  fillRect(col, row, 8 + hx, 9 + hy, 16, 9, COLORS.outline);
  fillRect(col, row, 9 + hx, 8 + hy, 14, 11, COLORS.outline);
  fillRect(col, row, 9 + hx, 10 + hy, 14, 7, COLORS.body);
  fillRect(col, row, 10 + hx, 9 + hy, 12, 9, COLORS.body);

  // Subtle top head tuft / shading
  fillRect(col, row, 10 + hx, 16 + hy, 12, 2, COLORS.shade);
  fillRect(col, row, 12 + hx, 11 + hy, 8, 5, COLORS.belly);

  // Cheeks
  fillRect(col, row, 10 + hx, 14 + hy, 2, 1, COLORS.cheek);
  fillRect(col, row, 20 + hx, 14 + hy, 2, 1, COLORS.cheek);

  // Eyes
  if (happyEyes) {
    // ^ ^ joyful eyes
    setPx(col, row, 11 + hx, 13 + hy, COLORS.eye);
    setPx(col, row, 12 + hx, 12 + hy, COLORS.eye);
    setPx(col, row, 13 + hx, 13 + hy, COLORS.eye);
    setPx(col, row, 18 + hx, 13 + hy, COLORS.eye);
    setPx(col, row, 19 + hx, 12 + hy, COLORS.eye);
    setPx(col, row, 20 + hx, 13 + hy, COLORS.eye);
  } else if (blink) {
    fillRect(col, row, 11 + hx, 13 + hy, 3, 1, COLORS.eye);
    fillRect(col, row, 18 + hx, 13 + hy, 3, 1, COLORS.eye);
  } else {
    fillRect(col, row, 11 + hx, 12 + hy, 2, 2, COLORS.eye);
    fillRect(col, row, 19 + hx, 12 + hy, 2, 2, COLORS.eye);
    // Eye sparkle
    setPx(col, row, 11 + hx, 12 + hy, COLORS.belly);
    setPx(col, row, 19 + hx, 12 + hy, COLORS.belly);
    if (typingFrame >= 0) {
      // Subtle cyan reflection in eyes when working
      setPx(col, row, 12 + hx, 13 + hy, COLORS.eyeGlow);
      setPx(col, row, 20 + hx, 13 + hy, COLORS.eyeGlow);
    }
  }

  // Cute nose / mouth
  setPx(col, row, 15 + hx, 14 + hy, COLORS.earPink);
  setPx(col, row, 16 + hx, 14 + hy, COLORS.earPink);
  if (happyEyes) {
    setPx(col, row, 15 + hx, 15 + hy, COLORS.eye);
    setPx(col, row, 16 + hx, 15 + hy, COLORS.eye);
  }

  // Front paws
  if (pawsUp) {
    // Raised cheering paws
    fillRect(col, row, 6, 15 + yOff, 3, 3, COLORS.outline);
    fillRect(col, row, 7, 16 + yOff, 1, 1, COLORS.body);
    fillRect(col, row, 23, 15 + yOff, 3, 3, COLORS.outline);
    fillRect(col, row, 24, 16 + yOff, 1, 1, COLORS.body);
  } else if (typingFrame >= 0) {
    // Alternating typing paws
    const leftUp = typingFrame % 2 === 0;
    const lpY = leftUp ? 20 + yOff : 22 + yOff;
    const rpY = leftUp ? 22 + yOff : 20 + yOff;
    fillRect(col, row, 11, lpY, 3, 3, COLORS.outline);
    setPx(col, row, 12, lpY + 1, COLORS.body);
    fillRect(col, row, 19, rpY, 3, 3, COLORS.outline);
    setPx(col, row, 20, rpY + 1, COLORS.body);
  } else {
    // Resting front paws
    fillRect(col, row, 12, 22 + yOff, 3, 3, COLORS.outline);
    setPx(col, row, 13, 23 + yOff, COLORS.body);
    fillRect(col, row, 17, 22 + yOff, 3, 3, COLORS.outline);
    setPx(col, row, 18, 23 + yOff, COLORS.body);
  }
}

function drawSparkle(col, row, cx, cy, color, big = false) {
  setPx(col, row, cx, cy, COLORS.sparkWhite);
  setPx(col, row, cx - 1, cy, color);
  setPx(col, row, cx + 1, cy, color);
  setPx(col, row, cx, cy - 1, color);
  setPx(col, row, cx, cy + 1, color);
  if (big) {
    setPx(col, row, cx - 2, cy, color);
    setPx(col, row, cx + 2, cy, color);
    setPx(col, row, cx, cy - 2, color);
    setPx(col, row, cx, cy + 2, color);
  }
}

// Row 0: IDLE (calm breathing, tail sway, eye blink)
for (let c = 0; c < COLS; c += 1) {
  const bob = c === 2 || c === 3 ? 1 : 0;
  drawGroundShadow(c, 0, 0);
  drawCatBase(c, 0, {
    dy: bob,
    blink: c === 4,
    tailMode: c,
    earTwitch: c === 1,
  });
}

// Row 1: WORKING (mini laptop + fast typing paws + rising code sparks)
for (let c = 0; c < COLS; c += 1) {
  const bob = c % 2 === 0 ? 0 : 1;
  drawGroundShadow(c, 1, 1);
  drawCatBase(c, 1, {
    dy: bob,
    tailMode: (c * 2) % COLS,
    typingFrame: c,
    leanForward: true,
  });

  // Mini glowing terminal/laptop in front (bottom-right/center)
  fillRect(c, 1, 13, 23, 12, 5, COLORS.outline);
  fillRect(c, 1, 14, 24, 10, 3, COLORS.deskDark);
  // Open angled screen on right side
  fillRect(c, 1, 19, 18, 7, 6, COLORS.outline);
  fillRect(c, 1, 20, 19, 5, 4, COLORS.screen);
  // Animated code lines on screen
  const lineShift = c % 3;
  fillRect(c, 1, 21, 19 + (lineShift % 2), 3, 1, COLORS.screenGlow);
  fillRect(c, 1, 21, 21, 2 + (c % 2), 1, COLORS.belly);
  // Keyboard keys glow
  setPx(c, 1, 15 + (c % 3), 25, COLORS.screenGlow);
  setPx(c, 1, 18 - (c % 2), 25, COLORS.deskLight);

  // Floating code sparks rising above laptop
  const sparkY1 = 15 - (c % 4) * 2;
  const sparkY2 = 13 - ((c + 2) % 4) * 2;
  setPx(c, 1, 24 + (c % 2), sparkY1, COLORS.sparkCyan);
  setPx(c, 1, 22 - (c % 2), sparkY2, COLORS.sparkBlue);
  if (c % 2 === 0) {
    setPx(c, 1, 25, sparkY1 - 1, COLORS.sparkWhite);
  }
}

// Row 2: COMPLETED (happy jump + raised paws + gold/emerald celebration sparkles)
const jumpHeights = [0, -2, -4, -3, -1, 0];
for (let c = 0; c < COLS; c += 1) {
  const dy = jumpHeights[c];
  const shadowShrink = dy <= -3 ? -2 : dy < 0 ? -1 : 0;
  drawGroundShadow(c, 2, shadowShrink);
  drawCatBase(c, 2, {
    dy,
    happyEyes: true,
    pawsUp: c >= 1 && c <= 4,
    tailMode: c,
  });

  // Celebration stars / sparkles
  if (c === 1 || c === 2) {
    drawSparkle(c, 2, 5, 8, COLORS.gold, c === 2);
    drawSparkle(c, 2, 27, 10, COLORS.emerald, false);
  } else if (c === 3 || c === 4) {
    drawSparkle(c, 2, 26, 7, COLORS.gold, c === 3);
    drawSparkle(c, 2, 6, 11, COLORS.emerald, true);
  } else if (c === 5) {
    drawSparkle(c, 2, 8, 6, COLORS.gold, false);
    drawSparkle(c, 2, 24, 6, COLORS.emerald, false);
  } else {
    setPx(c, 2, 7, 10, COLORS.gold);
    setPx(c, 2, 25, 10, COLORS.emerald);
  }
}

// Encode RGBA buffer as PNG
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(IMG_W, 0);
ihdr.writeUInt32BE(IMG_H, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // color type RGBA
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;

const rawRows = Buffer.alloc(IMG_H * (1 + IMG_W * 4));
for (let y = 0; y < IMG_H; y += 1) {
  const rowStart = y * (1 + IMG_W * 4);
  rawRows[rowStart] = 0; // filter None
  rawRows.set(pixels.subarray(y * IMG_W * 4, (y + 1) * IMG_W * 4), rowStart + 1);
}

const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  makeChunk("IHDR", ihdr),
  makeChunk("IDAT", deflateSync(rawRows)),
  makeChunk("IEND", Buffer.alloc(0)),
]);

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, png);
console.log(`Generated ${outPath} (${IMG_W}x${IMG_H})`);

// Generate 27x9 pixel-art official model overlay badges (9x9 each: Claude, Codex, Antigravity)
const OV_SIZE = 9;
const OV_COLS = 3;
const OV_W = OV_SIZE * OV_COLS;
const OV_H = OV_SIZE;
const ovPixels = new Uint8Array(OV_W * OV_H * 4);

function setOvPx(slot, x, y, rgba) {
  if (x < 0 || x >= OV_SIZE || y < 0 || y >= OV_SIZE) return;
  const gx = slot * OV_SIZE + x;
  const idx = (y * OV_W + gx) * 4;
  ovPixels[idx] = rgba[0];
  ovPixels[idx + 1] = rgba[1];
  ovPixels[idx + 2] = rgba[2];
  ovPixels[idx + 3] = rgba[3];
}

function drawBadgeBase(slot, colorAt) {
  const outline = [22, 22, 30, 255];
  for (let y = 0; y < OV_SIZE; y += 1) {
    for (let x = 0; x < OV_SIZE; x += 1) {
      const isCorner = (x === 0 || x === OV_SIZE - 1) && (y === 0 || y === OV_SIZE - 1);
      if (isCorner) continue;
      const isEdge = x === 0 || x === OV_SIZE - 1 || y === 0 || y === OV_SIZE - 1;
      setOvPx(slot, x, y, isEdge ? outline : colorAt(x, y));
    }
  }
}

// Slot 0: Claude official logo (warm cream badge + terracotta #D97757 radiating starburst)
const claudeBg = [250, 245, 238, 255];
const claudeOrange = [217, 119, 87, 255];
const claudeLight = [232, 152, 122, 255];
drawBadgeBase(0, () => claudeBg);
// Center + cardinal & radiating diagonal spokes
setOvPx(0, 4, 4, claudeOrange);
setOvPx(0, 4, 2, claudeOrange); setOvPx(0, 4, 3, claudeOrange);
setOvPx(0, 4, 5, claudeOrange); setOvPx(0, 4, 6, claudeOrange);
setOvPx(0, 2, 4, claudeOrange); setOvPx(0, 3, 4, claudeOrange);
setOvPx(0, 5, 4, claudeOrange); setOvPx(0, 6, 4, claudeOrange);
// Asymmetric sunburst diagonals
setOvPx(0, 2, 2, claudeOrange); setOvPx(0, 3, 3, claudeOrange);
setOvPx(0, 6, 2, claudeOrange); setOvPx(0, 5, 3, claudeOrange);
setOvPx(0, 2, 6, claudeOrange); setOvPx(0, 3, 5, claudeOrange);
setOvPx(0, 6, 6, claudeOrange); setOvPx(0, 5, 5, claudeOrange);
setOvPx(0, 3, 2, claudeLight); setOvPx(0, 6, 3, claudeLight);
setOvPx(0, 2, 5, claudeLight); setOvPx(0, 5, 6, claudeLight);

// Slot 1: OpenAI Codex official logo (blue-violet gradient #B1A7FF -> #7A9DFF -> #3941FF + white ">_")
function codexGrad(x, y) {
  const t = (x + y - 2) / 12; // 0..1 top-left to bottom-right
  const r = Math.round(177 + (57 - 177) * t);
  const g = Math.round(167 + (65 - 167) * t);
  const b = Math.round(255 + (255 - 255) * t);
  return [r, g, b, 255];
}
drawBadgeBase(1, codexGrad);
const white = [255, 255, 255, 255];
// Crisp ">"
setOvPx(1, 2, 3, white);
setOvPx(1, 3, 4, white);
setOvPx(1, 2, 5, white);
// Crisp "_"
setOvPx(1, 4, 6, white);
setOvPx(1, 5, 6, white);
setOvPx(1, 6, 6, white);

// Slot 2: Google Antigravity official logo (clean light tile + 4-color Google curved arch)
const agyBg = [248, 250, 252, 255];
drawBadgeBase(2, () => agyBg);
const gRed = [234, 67, 53, 255];
const gYellow = [251, 188, 5, 255];
const gBlue = [66, 133, 244, 255];
const gGreen = [52, 168, 83, 255];
// Smooth symmetric curved arch with flared feet
setOvPx(2, 1, 6, gRed);
setOvPx(2, 2, 5, gRed);
setOvPx(2, 2, 4, gYellow);
setOvPx(2, 3, 3, gYellow);
setOvPx(2, 3, 2, gYellow);
setOvPx(2, 4, 2, gBlue);
setOvPx(2, 5, 2, gBlue);
setOvPx(2, 5, 3, gBlue);
setOvPx(2, 6, 4, gGreen);
setOvPx(2, 6, 5, gGreen);
setOvPx(2, 7, 6, gGreen);

const ovIhdr = Buffer.alloc(13);
ovIhdr.writeUInt32BE(OV_W, 0);
ovIhdr.writeUInt32BE(OV_H, 4);
ovIhdr[8] = 8;
ovIhdr[9] = 6;
ovIhdr[10] = 0;
ovIhdr[11] = 0;
ovIhdr[12] = 0;

const ovRawRows = Buffer.alloc(OV_H * (1 + OV_W * 4));
for (let y = 0; y < OV_H; y += 1) {
  const rowStart = y * (1 + OV_W * 4);
  ovRawRows[rowStart] = 0;
  ovRawRows.set(ovPixels.subarray(y * OV_W * 4, (y + 1) * OV_W * 4), rowStart + 1);
}

const ovPng = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  makeChunk("IHDR", ovIhdr),
  makeChunk("IDAT", deflateSync(ovRawRows)),
  makeChunk("IEND", Buffer.alloc(0)),
]);

const ovOutPath = join(root, "assets", "model-overlays.png");
writeFileSync(ovOutPath, ovPng);
console.log(`Generated ${ovOutPath} (${OV_W}x${OV_H})`);
