export interface DisplayRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Finds the closest unoccupied pet-sized slot on the anchor pet's display. */
export function findNearbyPetPosition(
  anchor: DisplayRect,
  occupied: DisplayRect[],
  displays: DisplayRect[],
  gap = { x: 6, y: 4 },
): { x: number; y: number } | null {
  const area = findNearestDisplay(
    { x: anchor.x + anchor.width / 2, y: anchor.y + anchor.height / 2 },
    displays,
  );
  if (area.width < anchor.width + 8 || area.height < anchor.height + 8) return null;
  const stepX = anchor.width + gap.x;
  const stepY = anchor.height + gap.y;
  const columns = Math.ceil(area.width / stepX);
  const rows = Math.ceil(area.height / stepY);
  let best: { x: number; y: number } | null = null;
  let bestDistance = Infinity;
  for (let col = -columns; col <= columns; col++) {
    const x = clamp(anchor.x + col * stepX, area.x + 4, area.x + area.width - anchor.width - 4);
    for (let row = -rows; row <= rows; row++) {
      const y = clamp(anchor.y + row * stepY, area.y + 4, area.y + area.height - anchor.height - 4);
      const distance = (x - anchor.x) ** 2 + (y - anchor.y) ** 2;
      if (distance >= bestDistance) continue;
      const blocked = occupied.some(rect =>
        x < rect.x + rect.width + gap.x && x + anchor.width + gap.x > rect.x &&
        y < rect.y + rect.height + gap.y && y + anchor.height + gap.y > rect.y,
      );
      if (!blocked) {
        best = { x, y };
        bestDistance = distance;
      }
    }
  }
  return best;
}

function clamp(val: number, min: number, max: number): number {
  if (min > max) return min;
  return Math.max(min, Math.min(max, val));
}

export function findNearestDisplay(
  point: { x: number; y: number },
  displays: DisplayRect[],
): DisplayRect {
  if (displays.length === 0) {
    return { x: 0, y: 0, width: 1920, height: 1080 };
  }
  let best = displays[0];
  let bestDistSq = Infinity;

  for (const d of displays) {
    const cx = clamp(point.x, d.x, d.x + d.width);
    const cy = clamp(point.y, d.y, d.y + d.height);
    const dx = point.x - cx;
    const dy = point.y - cy;
    const distSq = dx * dx + dy * dy;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      best = d;
      if (distSq === 0) break;
    }
  }
  return best;
}

/**
 * Clamps a window rectangle across all available displays so it cannot be lost off-screen,
 * while allowing free dragging across internal monitor seams in multi-monitor setups.
 */
export function clampRectToDisplays(
  rect: DisplayRect,
  displays: DisplayRect[],
  padding = 2,
): { x: number; y: number } {
  if (displays.length === 0) {
    return { x: Math.round(rect.x), y: Math.round(rect.y) };
  }

  const center = {
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
  };
  const nearest = findNearestDisplay(center, displays);

  const hasLeftNeighbor = displays.some(
    (d) =>
      d !== nearest &&
      d.x < nearest.x &&
      d.y < nearest.y + nearest.height + 40 &&
      d.y + d.height > nearest.y - 40,
  );
  const hasRightNeighbor = displays.some(
    (d) =>
      d !== nearest &&
      d.x + d.width > nearest.x + nearest.width &&
      d.y < nearest.y + nearest.height + 40 &&
      d.y + d.height > nearest.y - 40,
  );
  const hasTopNeighbor = displays.some(
    (d) =>
      d !== nearest &&
      d.y < nearest.y &&
      d.x < nearest.x + nearest.width + 40 &&
      d.x + d.width > nearest.x - 40,
  );
  const hasBottomNeighbor = displays.some(
    (d) =>
      d !== nearest &&
      d.y + d.height > nearest.y + nearest.height &&
      d.x < nearest.x + nearest.width + 40 &&
      d.x + d.width > nearest.x - 40,
  );

  const globalMinX = Math.min(...displays.map((d) => d.x));
  const globalMaxX = Math.max(...displays.map((d) => d.x + d.width));
  const globalMinY = Math.min(...displays.map((d) => d.y));
  const globalMaxY = Math.max(...displays.map((d) => d.y + d.height));

  const minX = (hasLeftNeighbor ? globalMinX : nearest.x) + padding;
  const maxX = (hasRightNeighbor ? globalMaxX : nearest.x + nearest.width) - rect.width - padding;
  const minY = (hasTopNeighbor ? globalMinY : nearest.y) + padding;
  const maxY = (hasBottomNeighbor ? globalMaxY : nearest.y + nearest.height) - rect.height - padding;

  return {
    x: Math.round(clamp(rect.x, minX, maxX)),
    y: Math.round(clamp(rect.y, minY, maxY)),
  };
}

/**
 * Clamps a window rect inside its target display's workArea and snaps to nearby edges.
 */
export function snapRectToDisplay(
  rect: DisplayRect,
  workArea: DisplayRect,
  options?: { snapMargin?: number; edgeInset?: number; snapY?: boolean },
): { x: number; y: number } {
  const snapMargin = options?.snapMargin ?? 28;
  const edgeInset = options?.edgeInset ?? 8;
  const snapY = options?.snapY ?? true;

  let x = clamp(rect.x, workArea.x + 4, workArea.x + workArea.width - rect.width - 4);
  let y = clamp(rect.y, workArea.y + 4, workArea.y + workArea.height - rect.height - 4);

  if (Math.abs(x - workArea.x) <= snapMargin) {
    x = workArea.x + edgeInset;
  } else if (Math.abs(x + rect.width - (workArea.x + workArea.width)) <= snapMargin) {
    x = workArea.x + workArea.width - rect.width - edgeInset;
  }

  if (snapY) {
    if (Math.abs(y - workArea.y) <= snapMargin) {
      y = workArea.y + edgeInset;
    } else if (Math.abs(y + rect.height - (workArea.y + workArea.height)) <= snapMargin) {
      y = workArea.y + workArea.height - rect.height - edgeInset;
    }
  }

  return { x: Math.round(x), y: Math.round(y) };
}
