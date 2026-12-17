import { app, nativeImage, safeStorage } from "electron";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  DEFAULT_DEMO_SPRITESHEET,
  DEMO_SPRITESHEET_ID,
  clampInt,
  guessSpritesheetLayout,
  normalizeSpritesheetConfig,
} from "../shared/petSprites";
import { encodeRgbaPng } from "../shared/pngEncode";
import { normalizeSpritesheetImage, removeOpaqueBackground, hasTransparency } from "../shared/spriteNormalizer";
import { pixelizeSpritesheet, type PixelizerOptions } from "../shared/pixelizer";
import type {
  AppConfig,
  PetResolvedSpritesheet,
  PetSpritesheetConfig,
} from "../shared/types";

const DEFAULT_CONFIG: AppConfig = {
  serverOrigin: null,
  encryptedToken: null,
  plainToken: null,
  dockPosition: null,
  petPositions: {},
  activeSpritesheetId: DEMO_SPRITESHEET_ID,
  customSpritesheets: [],
  petSpritesheetByThread: {},
  filterMode: "active",
  maxBubbles: 8,
  autoCollapseOnSend: true,
  dismissedThreadIds: [],
  keptThreadIds: [],
  readMarkers: {},
};

function configPath(): string {
  return join(app.getPath("userData"), "t3pets-config.json");
}

export function spritesheetsDir(): string {
  return join(app.getPath("userData"), "spritesheets");
}

export function resolveDemoAssetPath(fileName: string): string {
  const distPath = join(__dirname, "..", "assets", fileName);
  if (existsSync(distPath)) return distPath;
  const srcPath = join(__dirname, "..", "..", "assets", fileName);
  return srcPath;
}

export function resolveModelOverlayUrl(): string {
  return pathToFileURL(resolveDemoAssetPath("model-overlays.png")).toString();
}

function sanitizePositions(
  raw: unknown,
): Record<string, { x: number; y: number }> {
  if (!raw || typeof raw !== "object") return {};
  const result: Record<string, { x: number; y: number }> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (
      v &&
      typeof v === "object" &&
      typeof (v as { x?: unknown }).x === "number" &&
      typeof (v as { y?: unknown }).y === "number" &&
      Number.isFinite((v as { x: number }).x) &&
      Number.isFinite((v as { y: number }).y)
    ) {
      result[k] = {
        x: Math.round((v as { x: number }).x),
        y: Math.round((v as { y: number }).y),
      };
    }
  }
  return result;
}

function sanitizeStringMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object") return {};
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string" && v.trim()) {
      result[k] = v.trim();
    }
  }
  return result;
}

export function loadConfig(): AppConfig {
  try {
    const raw = readFileSync(configPath(), "utf8");
    const parsed = JSON.parse(raw) as Partial<AppConfig>;
    const rawCustom: unknown[] = Array.isArray(parsed.customSpritesheets)
      ? parsed.customSpritesheets
      : [];
    const customSpritesheets = rawCustom
      .filter((item): item is Partial<PetSpritesheetConfig> => Boolean(item && typeof item === "object"))
      .map((item) =>
        normalizeSpritesheetConfig(
          { ...item, source: "custom" },
          {
            ...DEFAULT_DEMO_SPRITESHEET,
            id: item.id || randomUUID(),
            name: item.name || "Custom Pet",
            source: "custom",
            fileName: item.fileName || "",
          },
        ),
      )
      .filter((sheet) => Boolean(sheet.fileName));

    return {
      ...DEFAULT_CONFIG,
      ...parsed,
      petPositions: sanitizePositions(parsed.petPositions),
      customSpritesheets,
      petSpritesheetByThread: sanitizeStringMap(parsed.petSpritesheetByThread),
      keptThreadIds: Array.isArray(parsed.keptThreadIds)
        ? parsed.keptThreadIds.filter((id): id is string => typeof id === "string")
        : [],
      readMarkers: sanitizeStringMap(parsed.readMarkers),
      activeSpritesheetId:
        typeof parsed.activeSpritesheetId === "string" && parsed.activeSpritesheetId.trim()
          ? parsed.activeSpritesheetId.trim()
          : DEMO_SPRITESHEET_ID,
    };
  } catch {
    return {
      ...DEFAULT_CONFIG,
      petPositions: {},
      customSpritesheets: [],
      petSpritesheetByThread: {},
    };
  }
}

export function saveConfig(next: AppConfig): void {
  const path = configPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(next, null, 2), "utf8");
}

export function resolveSpritesheet(
  config: AppConfig,
  requestedId?: string,
): PetResolvedSpritesheet {
  const all: PetSpritesheetConfig[] = [
    DEFAULT_DEMO_SPRITESHEET,
    ...(config.customSpritesheets ?? []),
  ];
  const targetId = requestedId || config.activeSpritesheetId || DEMO_SPRITESHEET_ID;
  let chosen = all.find((s) => s.id === targetId);
  if (!chosen) {
    chosen = all.find((s) => s.id === config.activeSpritesheetId) ?? DEFAULT_DEMO_SPRITESHEET;
  }

  let absPath =
    chosen.source === "custom"
      ? join(spritesheetsDir(), chosen.fileName)
      : resolveDemoAssetPath(chosen.fileName);

  if (!existsSync(absPath)) {
    chosen = DEFAULT_DEMO_SPRITESHEET;
    absPath = resolveDemoAssetPath(chosen.fileName);
  }

  let imageWidth: number | undefined;
  let imageHeight: number | undefined;
  try {
    const size = nativeImage.createFromPath(absPath).getSize();
    if (size.width > 0 && size.height > 0) {
      imageWidth = size.width;
      imageHeight = size.height;
    }
  } catch {
    // ignore image metadata read error
  }

  return {
    ...chosen,
    imageUrl: pathToFileURL(absPath).toString(),
    imageWidth,
    imageHeight,
  };
}

export function listResolvedSpritesheets(config: AppConfig): PetResolvedSpritesheet[] {
  const sheets: PetSpritesheetConfig[] = [
    DEFAULT_DEMO_SPRITESHEET,
    ...(config.customSpritesheets ?? []),
  ];
  return sheets.map((s) => resolveSpritesheet(config, s.id));
}

export function importCustomSpritesheetFile(sourceFilePath: string): PetSpritesheetConfig {
  const ext = extname(sourceFilePath).toLowerCase() || ".png";
  const dir = spritesheetsDir();
  mkdirSync(dir, { recursive: true });

  const id = `custom-${randomUUID()}`;
  const friendlyName =
    basename(sourceFilePath, ext).replace(/[_-]+/g, " ").trim() || "Custom Pet";

  const img = nativeImage.createFromPath(sourceFilePath);
  const size = img.getSize();
  const bitmap = size.width > 0 && size.height > 0 ? img.toBitmap() : null;

  if (bitmap && bitmap.length === size.width * size.height * 4) {
    // Electron nativeImage.toBitmap() is BGRA; convert to RGBA for processing
    const rgba = new Uint8Array(bitmap.length);
    for (let i = 0; i < bitmap.length; i += 4) {
      rgba[i] = bitmap[i + 2];
      rgba[i + 1] = bitmap[i + 1];
      rgba[i + 2] = bitmap[i];
      rgba[i + 3] = bitmap[i + 3];
    }

    const normalized = normalizeSpritesheetImage({
      width: size.width,
      height: size.height,
      data: rgba,
    });

    if (normalized.repacked || normalized.removedBackground) {
      const fileName = `${id}.png`;
      const destPath = join(dir, fileName);
      const pngBuf = encodeRgbaPng(
        normalized.image.width,
        normalized.image.height,
        normalized.image.data,
      );
      writeFileSync(destPath, pngBuf);

      const cols = clampInt(normalized.cols, 1, 32, 6);
      const rows = clampInt(normalized.rows, 1, 32, 3);
      return {
        id,
        name: friendlyName,
        source: "custom",
        fileName,
        cols,
        rows,
        pixelArt: normalized.pixelArt,
        states: {
          idle: { row: 0, frames: cols, fps: 6 },
          working: { row: Math.min(1, rows - 1), frames: cols, fps: 9 },
          completed: { row: Math.min(2, rows - 1), frames: cols, fps: 8 },
        },
      };
    }
  }

  const fileName = `${id}${ext}`;
  const destPath = join(dir, fileName);
  copyFileSync(sourceFilePath, destPath);
  const layout = guessSpritesheetLayout(size.width, size.height);

  return {
    id,
    name: friendlyName,
    source: "custom",
    fileName,
    cols: layout.cols,
    rows: layout.rows,
    pixelArt: layout.pixelArt,
    states: layout.states,
  };
}

export function removeCustomSpritesheet(config: AppConfig, id: string): AppConfig {
  const existing = config.customSpritesheets.find((s) => s.id === id);
  if (existing) {
    try {
      rmSync(join(spritesheetsDir(), existing.fileName), { force: true });
    } catch {
      // ignore file delete error
    }
  }
  const customSpritesheets = config.customSpritesheets.filter((s) => s.id !== id);
  const petSpritesheetByThread: Record<string, string> = {};
  for (const [tid, sid] of Object.entries(config.petSpritesheetByThread)) {
    if (sid !== id) petSpritesheetByThread[tid] = sid;
  }
  const activeSpritesheetId =
    config.activeSpritesheetId === id ? DEMO_SPRITESHEET_ID : config.activeSpritesheetId;

  return {
    ...config,
    customSpritesheets,
    petSpritesheetByThread,
    activeSpritesheetId,
  };
}

export function pixelizePetSkin(config: AppConfig, sheetId: string, options: PixelizerOptions, saveCopy: boolean) {
  const source = sheetId === DEMO_SPRITESHEET_ID ? DEFAULT_DEMO_SPRITESHEET
    : config.customSpritesheets.find(sheet => sheet.id === sheetId);
  if (!source) throw new Error("This skin no longer exists. Select another skin.");
  const sourcePath = source.source === "custom" ? join(spritesheetsDir(), source.fileName) : resolveDemoAssetPath(source.fileName);
  const img = nativeImage.createFromPath(sourcePath);
  const { width, height } = img.getSize();
  if (!width || !height) throw new Error("Could not read this skin's image.");
  if (width * height > 16_000_000) throw new Error("Use a spritesheet smaller than 16 megapixels.");
  const bitmap = img.toBitmap();
  const rgba = new Uint8Array(bitmap.length);
  for (let i = 0; i < bitmap.length; i += 4) {
    rgba[i] = bitmap[i + 2]; rgba[i + 1] = bitmap[i + 1];
    rgba[i + 2] = bitmap[i]; rgba[i + 3] = bitmap[i + 3];
  }
  const output = pixelizeSpritesheet({ width, height, data: rgba }, source.cols, source.rows, options);
  const png = encodeRgbaPng(output.width, output.height, output.data);
  const sheet: PetResolvedSpritesheet = {
    ...source, pixelArt: true,
    imageWidth: output.width, imageHeight: output.height,
    imageUrl: `data:image/png;base64,${png.toString("base64")}`,
  };
  if (saveCopy) {
    sheet.id = `custom-${randomUUID()}`;
    sheet.source = "custom";
    sheet.name = `${source.name} Pixel ${options.frameSize}`;
    sheet.fileName = `${sheet.id}.png`;
    mkdirSync(spritesheetsDir(), { recursive: true });
    const target = join(spritesheetsDir(), sheet.fileName);
    writeFileSync(target, png);
    sheet.imageUrl = pathToFileURL(target).toString();
  }
  return sheet;
}

export function importGeneratedPetImage(bytes: Buffer, name: string): PetSpritesheetConfig {
  const img = nativeImage.createFromBuffer(bytes);
  const { width, height } = img.getSize();
  if (width < 192 || height < 96 || width * height > 16_000_000) {
    throw new Error("The generated image has unsupported dimensions. Try another T3 setup.");
  }
  const bitmap = img.toBitmap();
  const data = new Uint8Array(bitmap.length);
  for (let i = 0; i < bitmap.length; i += 4) {
    data[i] = bitmap[i + 2]; data[i + 1] = bitmap[i + 1];
    data[i + 2] = bitmap[i]; data[i + 3] = bitmap[i + 3];
  }
  const cleaned = removeOpaqueBackground({ width, height, data }).image;
  if (!hasTransparency(cleaned)) throw new Error("Could not remove the generated background. Try a simpler pet description.");
  const normalized = normalizeSpritesheetImage(cleaned);
  // Use detected frame boundaries when all 18 frames are identifiable; otherwise
  // respect the exact 6×3 grid requested from the model.
  const source = normalized.cols === 6 && normalized.rows === 3 ? normalized.image : cleaned;
  const output = pixelizeSpritesheet(source, 6, 3, { frameSize: 64, colors: 32, removeSpeckles: true });
  for (let row = 0; row < 3; row++) for (let col = 0; col < 6; col++) {
    let ink = 0;
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
      if (output.data[((row * 64 + y) * output.width + col * 64 + x) * 4 + 3]) ink++;
    }
    if (ink < 4 || ink > 64 * 64 * 0.95) throw new Error("The generated spritesheet has blank frames or an uncleared background. Try another description.");
  }
  const id = `custom-${randomUUID()}`;
  const fileName = `${id}.png`;
  mkdirSync(spritesheetsDir(), { recursive: true });
  writeFileSync(join(spritesheetsDir(), fileName), encodeRgbaPng(output.width, output.height, output.data));
  return {
    id, name, fileName, source: "custom", cols: 6, rows: 3, pixelArt: true,
    states: {
      idle: { row: 0, frames: 6, fps: 5 },
      working: { row: 1, frames: 6, fps: 9 },
      completed: { row: 2, frames: 6, fps: 8 },
    },
  };
}

export function readStoredToken(config: AppConfig): string | null {
  if (config.encryptedToken && safeStorage.isEncryptionAvailable()) {
    try {
      const buf = Buffer.from(config.encryptedToken, "base64");
      const token = safeStorage.decryptString(buf).trim();
      if (token) return token;
    } catch {
      // fall through
    }
  }
  return config.plainToken?.trim() || null;
}

export function writeStoredToken(config: AppConfig, token: string | null): AppConfig {
  if (!token) {
    return { ...config, encryptedToken: null, plainToken: null };
  }
  if (safeStorage.isEncryptionAvailable()) {
    const encrypted = safeStorage.encryptString(token).toString("base64");
    return { ...config, encryptedToken: encrypted, plainToken: null };
  }
  return { ...config, encryptedToken: null, plainToken: token };
}
