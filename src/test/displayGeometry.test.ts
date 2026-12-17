import test from "node:test";
import assert from "node:assert/strict";
import {
  clampRectToDisplays,
  findNearestDisplay,
  findNearbyPetPosition,
  snapRectToDisplay,
  type DisplayRect,
} from "../shared/displayGeometry";

const DUAL_MONITORS: DisplayRect[] = [
  { x: 0, y: 0, width: 1920, height: 1040 },
  { x: 1920, y: 0, width: 1920, height: 1080 },
];

test("new pets appear beside the previous pet at its current position and monitor", () => {
  const previous = { x: 2500, y: 400, width: 96, height: 104 };
  const pos = findNearbyPetPosition(previous, [previous], DUAL_MONITORS);
  assert.ok(pos);
  assert.equal(pos.y, previous.y);
  assert.equal(Math.abs(pos.x - previous.x), 102);
  assert.ok(pos.x > 1920);
});

test("nearby placement skips occupied slots and stays inside monitor edges", () => {
  const previous = { x: 1924, y: 4, width: 96, height: 104 };
  const neighbor = { ...previous, x: 2026 };
  const pos = findNearbyPetPosition(previous, [previous, neighbor], DUAL_MONITORS);
  assert.deepEqual(pos, { x: 1924, y: 112 });
});

test("nearby placement reports when the monitor has no free space", () => {
  const previous = { x: 4, y: 4, width: 96, height: 104 };
  assert.equal(findNearbyPetPosition(previous, [previous], [
    { x: 0, y: 0, width: 104, height: 112 },
  ]), null);
});

test("clampRectToDisplays allows crossing shared monitor seam without trapping", () => {
  // Dragging across the seam at x=1920 from monitor 1 to monitor 2
  const crossing = clampRectToDisplays(
    { x: 1890, y: 200, width: 84, height: 88 },
    DUAL_MONITORS,
  );
  assert.equal(crossing.x, 1890);
  assert.equal(crossing.y, 200);

  // Fully on second monitor
  const onSecond = clampRectToDisplays(
    { x: 2400, y: 300, width: 84, height: 88 },
    DUAL_MONITORS,
  );
  assert.equal(onSecond.x, 2400);
  assert.equal(onSecond.y, 300);

  // Outer left edge of monitor 1 and outer right edge of monitor 2 still clamp
  const leftOut = clampRectToDisplays(
    { x: -50, y: 200, width: 84, height: 88 },
    DUAL_MONITORS,
  );
  assert.equal(leftOut.x, 2);

  const rightOut = clampRectToDisplays(
    { x: 3900, y: 200, width: 84, height: 88 },
    DUAL_MONITORS,
  );
  assert.equal(rightOut.x, 3840 - 84 - 2);
});

test("findNearestDisplay selects second monitor when center crosses boundary", () => {
  const d1 = findNearestDisplay({ x: 1910, y: 300 }, DUAL_MONITORS);
  assert.equal(d1.x, 0);

  const d2 = findNearestDisplay({ x: 1930, y: 300 }, DUAL_MONITORS);
  assert.equal(d2.x, 1920);
});

test("snapRectToDisplay snaps to left, right, top, and bottom edges within snapMargin", () => {
  const wa = DUAL_MONITORS[1]; // [1920..3840, 0..1080]

  // Near left edge of monitor 2
  const snapLeft = snapRectToDisplay(
    { x: 1932, y: 300, width: 84, height: 88 },
    wa,
  );
  assert.deepEqual(snapLeft, { x: 1928, y: 300 });

  // Near right edge of monitor 2
  const snapRight = snapRectToDisplay(
    { x: 3840 - 84 - 18, y: 300, width: 84, height: 88 },
    wa,
  );
  assert.deepEqual(snapRight, { x: 3840 - 84 - 8, y: 300 });

  // Near top-right corner
  const snapCorner = snapRectToDisplay(
    { x: 3840 - 84 - 12, y: 14, width: 84, height: 88 },
    wa,
  );
  assert.deepEqual(snapCorner, { x: 3840 - 84 - 8, y: 8 });

  // Middle of screen stays unsnapped
  const center = snapRectToDisplay(
    { x: 2500, y: 500, width: 84, height: 88 },
    wa,
  );
  assert.deepEqual(center, { x: 2500, y: 500 });
});
