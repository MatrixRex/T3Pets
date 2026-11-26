import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_DEMO_SPRITESHEET,
  PET_MAKER_PROMPT,
  deriveModelBrand,
  derivePetState,
  guessSpritesheetLayout,
  normalizeSpritesheetConfig,
} from "../shared/petSprites";
import { T3Store } from "../main/t3Store";

test("derivePetState maps working, completed, and idle accurately", () => {
  assert.equal(
    derivePetState({
      isLive: true,
      hasUnread: false,
      attentionKind: null,
      pendingRequestId: null,
    }),
    "working",
  );

  assert.equal(
    derivePetState({
      isLive: true,
      hasUnread: false,
      attentionKind: "approval",
      pendingRequestId: "req-1",
    }),
    "idle",
  );

  assert.equal(
    derivePetState({
      isLive: false,
      hasUnread: true,
      attentionKind: "reply",
      pendingRequestId: null,
    }),
    "completed",
  );

  assert.equal(
    derivePetState({
      isLive: false,
      hasUnread: false,
      attentionKind: null,
      pendingRequestId: null,
    }),
    "idle",
  );
});

test("guessSpritesheetLayout detects 3-row, 1-row, and 4-row sprite sheets", () => {
  const threeRow = guessSpritesheetLayout(192, 96);
  assert.equal(threeRow.cols, 6);
  assert.equal(threeRow.rows, 3);
  assert.equal(threeRow.pixelArt, true);
  assert.equal(threeRow.states.idle.row, 0);
  assert.equal(threeRow.states.working.row, 1);
  assert.equal(threeRow.states.completed.row, 2);

  const singleRow = guessSpritesheetLayout(256, 64);
  assert.equal(singleRow.cols, 4);
  assert.equal(singleRow.rows, 1);
  assert.equal(singleRow.states.working.row, 0);

  const fourRow = guessSpritesheetLayout(128, 128);
  assert.equal(fourRow.cols, 4);
  assert.equal(fourRow.rows, 4);
});

test("normalizeSpritesheetConfig clamps out-of-bounds state rows, frames, and fps", () => {
  const normalized = normalizeSpritesheetConfig(
    {
      id: "custom-1",
      name: "My Buddy",
      source: "custom",
      fileName: "buddy.png",
      cols: 4,
      rows: 2,
      pixelArt: false,
      states: {
        idle: { row: -1, frames: 99, fps: 0 },
        working: { row: 1, frames: 3, fps: 12 },
        completed: { row: 9, frames: 0, fps: 99 },
      },
    },
    DEFAULT_DEMO_SPRITESHEET,
  );

  assert.equal(normalized.cols, 4);
  assert.equal(normalized.rows, 2);
  assert.equal(normalized.pixelArt, false);
  assert.deepEqual(normalized.states.idle, { row: 0, frames: 4, fps: 1 });
  assert.deepEqual(normalized.states.working, { row: 1, frames: 3, fps: 12 });
  assert.deepEqual(normalized.states.completed, { row: 1, frames: 1, fps: 30 });
});

test("T3Store transitions petState from working to completed to idle when opened", () => {
  const store = new T3Store({
    getToken: () => "test-token",
    saveToken: () => {},
    getOriginOverride: () => "http://127.0.0.1:3773",
    filterMode: "active",
    maxBubbles: 8,
  });

  store.handleShellChunk([
    {
      kind: "snapshot",
      snapshot: {
        snapshotSequence: 1,
        projects: [{ id: "p1", title: "T3Pets" }],
        threads: [
          {
            id: "t1",
            projectId: "p1",
            title: "Build Pets",
            status: "running",
            activeRunId: "r1",
            updatedAt: "2026-11-26T10:00:00Z",
            settledAt: null,
          },
        ],
      },
    },
  ]);

  assert.equal(store.getBubbleThreads()[0].petState, "working");

  store.handleShellChunk([
    {
      kind: "thread.updated",
      thread: {
        id: "t1",
        projectId: "p1",
        title: "Build Pets",
        status: "completed",
        activeRunId: null,
        latestRunCompletedAt: "2026-11-26T10:01:00Z",
        latestVisibleMessage: { id: "m2", role: "assistant", text: "All done!" },
        updatedAt: "2026-11-26T10:01:00Z",
        settledAt: null,
      },
    },
  ]);

  assert.equal(store.getBubbleThreads()[0].petState, "completed");

  store.openThread("t1");
  assert.equal(store.getBubbleThreads()[0].petState, "idle");
});

test("deriveModelBrand identifies claude, codex, and antigravity models and exposes PET_MAKER_PROMPT", () => {
  assert.equal(deriveModelBrand({ provider: "anthropic", model: "claude-sonnet-4" }), "claude");
  assert.equal(deriveModelBrand({ model: "claude-opus-4-1" }), "claude");
  assert.equal(deriveModelBrand({ provider: "codex", model: "gpt-5.3-codex" }), "codex");
  assert.equal(deriveModelBrand({ model: "o3-mini" }), "codex");
  assert.equal(deriveModelBrand({ provider: "antigravity", model: "gemini-4-hydrogen" }), "antigravity");
  assert.equal(deriveModelBrand({ instanceId: "agy-main", model: "gemini-2.5-pro" }), "antigravity");
  assert.equal(deriveModelBrand({ model: "custom-local-llama" }), null);
  assert.equal(deriveModelBrand(null), null);

  assert.match(PET_MAKER_PROMPT, /6 columns x 3 rows/i);
  assert.match(PET_MAKER_PROMPT, /Idle/i);
  assert.match(PET_MAKER_PROMPT, /Working/i);
  assert.match(PET_MAKER_PROMPT, /Completed/i);
});
