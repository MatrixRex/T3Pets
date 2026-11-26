import type {
  BubbleThread,
  ModelBrand,
  PetAnimationState,
  PetSpritesheetConfig,
  PetStateAnimConfig,
} from "./types";

export const DEMO_SPRITESHEET_ID = "demo";

export const PET_MAKER_PROMPT = `Create a 2D pixel-art desktop pet spritesheet PNG on a solid flat pure white (#FFFFFF) or magenta (#FF00FF) background (or true alpha transparency) — NEVER draw a checkerboard pattern.
Grid layout: exactly 6 columns x 3 rows (192x96 px or 768x384 px, square cells, 2:1 aspect ratio) with generous equal spacing between frames, NO grid lines, NO borders, and NO text labels.
Keep the character centered and grounded at the same baseline near the bottom of each cell, facing forward with a crisp dark outline (#1C1C24) so it stays readable on both light and dark wallpapers.

- Row 1 (top, 6 frames — Idle): calm resting pose with subtle breathing, tail/ear motion, and an eye blink on frame 5.
- Row 2 (middle, 6 frames — Working): focused at a tiny glowing laptop/workbench with alternating typing paws and rising blue/cyan energy sparks.
- Row 3 (bottom, 6 frames — Completed): joyful hop/jump celebration with happy ^ ^ eyes, raised paws, and gold/green star sparkles.

Output as a crisp pixel-art image with clean non-overlapping cells.`;

export const DEFAULT_DEMO_SPRITESHEET: PetSpritesheetConfig = {
  id: DEMO_SPRITESHEET_ID,
  name: "Demo Cyber-Cat",
  source: "demo",
  fileName: "demo-pet-spritesheet.png",
  cols: 6,
  rows: 3,
  pixelArt: true,
  states: {
    idle: { row: 0, frames: 6, fps: 5 },
    working: { row: 1, frames: 6, fps: 9 },
    completed: { row: 2, frames: 6, fps: 8 },
  },
};

export function clampInt(val: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.round(val)));
}

export function derivePetState(
  thread: Pick<BubbleThread, "isLive" | "hasUnread" | "attentionKind" | "pendingRequestId">,
): PetAnimationState {
  if (thread.pendingRequestId) return "idle";
  if (thread.isLive) return "working";
  if (thread.hasUnread || thread.attentionKind === "reply") return "completed";
  return "idle";
}

export function deriveModelBrand(
  modelSelection?: {
    provider?: string | null;
    instanceId?: string | null;
    model?: string | null;
  } | null,
): ModelBrand {
  if (!modelSelection) return null;
  const combined = [
    modelSelection.provider,
    modelSelection.instanceId,
    modelSelection.model,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  if (!combined) return null;
  if (/\b(claude|anthropic|sonnet|opus|haiku)\b|claude-/.test(combined)) {
    return "claude";
  }
  if (/\b(codex|openai|o1|o3|o4)\b|gpt-/.test(combined)) {
    return "codex";
  }
  if (/\b(antigravity|agy|gemini|hydrogen)\b|gemini-/.test(combined)) {
    return "antigravity";
  }
  return null;
}

export function guessSpritesheetLayout(
  width: number,
  height: number,
): {
  cols: number;
  rows: number;
  pixelArt: boolean;
  states: Record<PetAnimationState, PetStateAnimConfig>;
} {
  if (width > 0 && height > 0) {
    // 3-row sheet (Idle / Working / Completed), exact or ~2:1 aspect ratio
    if (height % 3 === 0) {
      const frameH = height / 3;
      if (frameH >= 8 && width >= frameH && width % frameH === 0) {
        const cols = clampInt(width / frameH, 1, 24, 4);
        return {
          cols,
          rows: 3,
          pixelArt: frameH <= 64,
          states: {
            idle: { row: 0, frames: cols, fps: 6 },
            working: { row: 1, frames: cols, fps: 9 },
            completed: { row: 2, frames: cols, fps: 8 },
          },
        };
      }
    }

    // Approximate 6x3 sheet when AI generator outputs slightly non-divisible dims (e.g. 2000x989)
    const ratio = width / height;
    if (ratio >= 1.75 && ratio <= 2.3) {
      return {
        cols: 6,
        rows: 3,
        pixelArt: true,
        states: {
          idle: { row: 0, frames: 6, fps: 6 },
          working: { row: 1, frames: 6, fps: 9 },
          completed: { row: 2, frames: 6, fps: 8 },
        },
      };
    }

    // Single horizontal strip of square frames
    if (width >= height && width % height === 0 && width / height >= 2) {
      const cols = clampInt(width / height, 1, 24, 4);
      return {
        cols,
        rows: 1,
        pixelArt: height <= 64,
        states: {
          idle: { row: 0, frames: cols, fps: 6 },
          working: { row: 0, frames: cols, fps: 10 },
          completed: { row: 0, frames: cols, fps: 9 },
        },
      };
    }

    // 4-row sheet (common RPG/pet sprite format)
    if (height % 4 === 0) {
      const frameH = height / 4;
      if (frameH >= 8 && width >= frameH && width % frameH === 0) {
        const cols = clampInt(width / frameH, 1, 24, 4);
        return {
          cols,
          rows: 4,
          pixelArt: frameH <= 64,
          states: {
            idle: { row: 0, frames: cols, fps: 6 },
            working: { row: 1, frames: cols, fps: 9 },
            completed: { row: 2, frames: cols, fps: 8 },
          },
        };
      }
    }
  }

  return {
    cols: 4,
    rows: 3,
    pixelArt: true,
    states: {
      idle: { row: 0, frames: 4, fps: 6 },
      working: { row: 1, frames: 4, fps: 9 },
      completed: { row: 2, frames: 4, fps: 8 },
    },
  };
}

export function normalizeSpritesheetConfig(
  raw: Partial<PetSpritesheetConfig>,
  fallback: PetSpritesheetConfig = DEFAULT_DEMO_SPRITESHEET,
): PetSpritesheetConfig {
  const cols = clampInt(Number(raw.cols), 1, 32, fallback.cols);
  const rows = clampInt(Number(raw.rows), 1, 32, fallback.rows);
  const normalizeState = (
    key: PetAnimationState,
    defaultRowOffset: number,
  ): PetStateAnimConfig => {
    const src = raw.states?.[key] ?? fallback.states[key];
    return {
      row: clampInt(Number(src?.row), 0, rows - 1, Math.min(defaultRowOffset, rows - 1)),
      frames: clampInt(Number(src?.frames), 1, cols, cols),
      fps: clampInt(Number(src?.fps), 1, 30, fallback.states[key].fps),
    };
  };

  return {
    id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : fallback.id,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : fallback.name,
    source: raw.source === "custom" ? "custom" : "demo",
    fileName:
      typeof raw.fileName === "string" && raw.fileName.trim()
        ? raw.fileName.trim()
        : fallback.fileName,
    cols,
    rows,
    pixelArt: typeof raw.pixelArt === "boolean" ? raw.pixelArt : fallback.pixelArt,
    states: {
      idle: normalizeState("idle", 0),
      working: normalizeState("working", 1),
      completed: normalizeState("completed", 2),
    },
  };
}
