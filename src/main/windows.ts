import { BrowserWindow, Menu, Tray, dialog, nativeImage, screen, shell } from "electron";
import { copyFileSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import {
  clampRectToDisplays,
  findNearestDisplay,
  findNearbyPetPosition,
  snapRectToDisplay,
  type DisplayRect,
} from "../shared/displayGeometry";
import { DEFAULT_DEMO_SPRITESHEET, DEMO_SPRITESHEET_ID } from "../shared/petSprites";
import type {
  AppConfig,
  BubbleThread,
  DockStatePayload,
  FilterMode,
  PendingUploadImage,
  PetResolvedSpritesheet,
  PetWindowStatePayload,
  ThreadDetailView,
  TooltipPayload,
} from "../shared/types";
import {
  importCustomSpritesheetFile,
  resolveDemoAssetPath,
  resolveModelOverlayUrl,
  resolveSpritesheet,
} from "./config";

const EMPTY_BADGE_SIZE = 56;
const PET_W = 96;
// Leave headroom above the 88px pet layout for hover scaling and attention hops.
const PET_H = 104;
const PET_GAP_Y = 4;
const PET_GAP_X = 6;
const POPOVER_W = 408;
const POPOVER_H = 528;
const TOOLTIP_W = 264;
const TOOLTIP_H = 74;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function createTrayIcon(): Electron.NativeImage {
  // 16x16 RGBA matte graphite disc with crisp ring and signal dot
  const size = 16;
  const buf = Buffer.alloc(size * size * 4);
  const cx = 7.5;
  const cy = 7.5;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const idx = (y * size + x) * 4;
      const dist = Math.hypot(x - cx, y - cy);
      if (dist <= 6.8) {
        const isRing = dist >= 5.2;
        const r = isRing ? 228 : 28;
        const g = isRing ? 228 : 28;
        const b = isRing ? 231 : 32;
        const edgeAlpha = dist > 6.0 ? Math.max(0, 1 - (dist - 6.0)) : 1;
        buf[idx] = b;
        buf[idx + 1] = g;
        buf[idx + 2] = r;
        buf[idx + 3] = Math.round(edgeAlpha * 255);
      } else {
        buf[idx + 3] = 0;
      }
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

export class WindowManager {
  dockWin: BrowserWindow | null = null;
  petWindows = new Map<string, BrowserWindow>();
  popoverWin: BrowserWindow | null = null;
  tooltipWin: BrowserWindow | null = null;
  settingsWin: BrowserWindow | null = null;
  tray: Tray | null = null;

  private pendingPetPayloads = new Map<string, PetWindowStatePayload>();
  private loadingPetIds = new Set<string>();
  private hoppingThreadIds = new Set<string>();
  private hopTimers = new Map<string, NodeJS.Timeout>();
  private lastDockState: DockStatePayload | null = null;
  private openThreadId: string | null = null;
  private hoveredThreadId: string | null = null;

  private pinnedOpen = false;
  private suppressBlur = false;
  private blurTimer: NodeJS.Timeout | null = null;
  private dockVisible = true;
  private config: AppConfig;
  private activeDrag:
    | {
        mode: "dock";
        startCursor: { x: number; y: number };
        startHub: { x: number; y: number };
      }
    | {
        mode: "pet";
        threadId: string;
        startCursor: { x: number; y: number };
        startPet: { x: number; y: number };
      }
    | null = null;

  private onConfigChange: (next: AppConfig) => void;
  private onFilterChange: (mode: FilterMode) => void;
  private getDismissedThreads: () => BubbleThread[];
  private onRestoreThread: (threadId: string) => void;
  private onRestoreDismissed: () => void;
  private onPopoverClosed: () => void;
  private onClickPet: (threadId: string) => void;
  private onDismissPet: (threadId: string) => void;
  private onSetThreadKept: (threadId: string, kept: boolean) => void;
  private onOpenThreadInT3: (threadId: string) => void;
  private onSpritesheetChanged?: () => void;
  private onQuit: () => void;

  constructor(options: {
    config: AppConfig;
    onConfigChange: (next: AppConfig) => void;
    onFilterChange: (mode: FilterMode) => void;
    getDismissedThreads: () => BubbleThread[];
    onRestoreThread: (threadId: string) => void;
    onRestoreDismissed: () => void;
    onPopoverClosed: () => void;
    onClickPet: (threadId: string) => void;
    onDismissPet: (threadId: string) => void;
    onSetThreadKept: (threadId: string, kept: boolean) => void;
    onOpenThreadInT3: (threadId: string) => void;
    onSpritesheetChanged?: () => void;
    onQuit: () => void;
  }) {
    this.config = options.config;
    this.onConfigChange = options.onConfigChange;
    this.onFilterChange = options.onFilterChange;
    this.getDismissedThreads = options.getDismissedThreads;
    this.onRestoreThread = options.onRestoreThread;
    this.onRestoreDismissed = options.onRestoreDismissed;
    this.onPopoverClosed = options.onPopoverClosed;
    this.onClickPet = options.onClickPet;
    this.onDismissPet = options.onDismissPet;
    this.onSetThreadKept = options.onSetThreadKept;
    this.onOpenThreadInT3 = options.onOpenThreadInT3;
    this.onSpritesheetChanged = options.onSpritesheetChanged;
    this.onQuit = options.onQuit;
  }

  updateConfig(config: AppConfig): void {
    this.config = config;
    this.rebuildTrayMenu();
  }

  isPinnedOpen(): boolean {
    return this.pinnedOpen;
  }

  togglePinPopover(): boolean {
    this.pinnedOpen = !this.pinnedOpen;
    this.sendPopoverMeta();
    return this.pinnedOpen;
  }

  createAll(): void {
    const preloadPath = join(__dirname, "preload.js");
    const rendererDir = join(__dirname, "..", "renderer");

    const initialHubPos = this.computeInitialHubPosition();

    this.dockWin = new BrowserWindow({
      x: initialHubPos.x,
      y: initialHubPos.y,
      width: EMPTY_BADGE_SIZE,
      height: EMPTY_BADGE_SIZE,
      transparent: true,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      closable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      hasShadow: false,
      show: false,
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    this.dockWin.setAlwaysOnTop(true, "pop-up-menu");
    this.dockWin.setMinimumSize(EMPTY_BADGE_SIZE, EMPTY_BADGE_SIZE);
    this.dockWin.setMaximumSize(EMPTY_BADGE_SIZE, EMPTY_BADGE_SIZE);
    this.setWindowBounds(this.dockWin, initialHubPos.x, initialHubPos.y, EMPTY_BADGE_SIZE, EMPTY_BADGE_SIZE);
    this.dockWin.webContents.once("did-finish-load", () => {
      if (this.dockWin && !this.dockWin.isDestroyed()) {
        const b = this.dockWin.getBounds();
        this.setWindowBounds(this.dockWin, b.x, b.y, EMPTY_BADGE_SIZE, EMPTY_BADGE_SIZE);
      }
    });
    void this.dockWin.loadFile(join(rendererDir, "dock.html"));

    this.tooltipWin = new BrowserWindow({
      width: TOOLTIP_W,
      height: TOOLTIP_H,
      transparent: true,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false,
      resizable: false,
      hasShadow: false,
      show: false,
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    this.tooltipWin.setIgnoreMouseEvents(true);
    this.tooltipWin.setAlwaysOnTop(true, "pop-up-menu");
    void this.tooltipWin.loadFile(join(rendererDir, "tooltip.html"));

    this.popoverWin = new BrowserWindow({
      width: POPOVER_W,
      height: POPOVER_H,
      transparent: true,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      hasShadow: false,
      show: false,
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    this.popoverWin.setAlwaysOnTop(true, "pop-up-menu");
    void this.popoverWin.loadFile(join(rendererDir, "popover.html"));

    this.popoverWin.on("blur", () => {
      if (this.pinnedOpen || this.suppressBlur) return;
      if (this.blurTimer) clearTimeout(this.blurTimer);
      this.blurTimer = setTimeout(() => {
        this.blurTimer = null;
        if (this.pinnedOpen || this.suppressBlur) return;
        const dockFocused = this.dockWin?.isFocused() ?? false;
        const popFocused = this.popoverWin?.isFocused() ?? false;
        const anyPetFocused = Array.from(this.petWindows.values()).some(
          (win) => !win.isDestroyed() && win.isFocused(),
        );
        if (!dockFocused && !popFocused && !anyPetFocused) {
          this.hidePopover();
        }
      }, 140);
    });

    this.createTray();
  }

  private createTray(): void {
    this.tray = new Tray(createTrayIcon());
    this.tray.setToolTip("T3Pets — Animated Desktop Pets");
    this.tray.on("click", () => {
      this.toggleDockVisibility();
    });
    this.rebuildTrayMenu();
  }

  private buildRestoreMenuItem(): Electron.MenuItemConstructorOptions {
    const dismissed = this.getDismissedThreads();
    if (dismissed.length === 0) {
      return {
        label: "Restore Closed Pet",
        enabled: false,
      };
    }

    const formatLabel = (t: BubbleThread) => {
      const full = `${t.projectTitle} — ${t.title}`;
      return full.length > 46 ? `${full.slice(0, 43)}…` : full;
    };

    return {
      label: `Restore Closed Pet (${dismissed.length})`,
      submenu: [
        ...dismissed.map((t) => ({
          label: formatLabel(t),
          click: () => this.onRestoreThread(t.id),
        })),
        { type: "separator" as const },
        {
          label: `Restore All (${dismissed.length})`,
          click: () => this.onRestoreDismissed(),
        },
      ],
    };
  }

  private rebuildTrayMenu(): void {
    if (!this.tray) return;
    const menu = Menu.buildFromTemplate([
      {
        label: this.dockVisible ? "Hide Pets" : "Show Pets",
        click: () => this.toggleDockVisibility(),
      },
      {
        label: "Gather All Pets Together",
        click: () => this.gatherAllPets(),
      },
      {
        label: "Reset Pet Positions",
        click: () => this.resetDockPosition(),
      },
      this.buildRestoreMenuItem(),
      { type: "separator" },
      {
        label: "Show Only What Needs Me",
        type: "radio",
        checked: this.config.filterMode === "active",
        click: () => this.onFilterChange("active"),
      },
      {
        label: "Show All Unsettled",
        type: "radio",
        checked: this.config.filterMode === "unsettled",
        click: () => this.onFilterChange("unsettled"),
      },
      {
        label: "Show All Recent Threads",
        type: "radio",
        checked: this.config.filterMode === "all",
        click: () => this.onFilterChange("all"),
      },
      { type: "separator" },
      {
        label: "Auto-Collapse After Send",
        type: "checkbox",
        checked: this.config.autoCollapseOnSend,
        click: (item) => {
          const next = { ...this.config, autoCollapseOnSend: item.checked };
          this.updateConfig(next);
          this.onConfigChange(next);
          this.sendPopoverMeta();
        },
      },
      {
        label: "Settings & Pet Spritesheets…",
        click: () => this.openSettings(),
      },
      { type: "separator" },
      {
        label: "Quit T3Pets",
        click: () => this.onQuit(),
      },
    ]);
    this.tray.setContextMenu(menu);
  }

  private toggleDockVisibility(): void {
    if (!this.dockWin) return;
    if (this.dockVisible) {
      this.dockVisible = false;
      this.hidePopover();
      this.hideTooltip();
      this.dockWin.hide();
      for (const win of this.petWindows.values()) {
        if (!win.isDestroyed()) win.hide();
      }
    } else {
      this.dockVisible = true;
      const hasPets = (this.lastDockState?.threads.length ?? 0) > 0;
      if (!hasPets) {
        this.dockWin.showInactive();
      }
      for (const win of this.petWindows.values()) {
        if (!win.isDestroyed()) win.showInactive();
      }
    }
    this.rebuildTrayMenu();
  }

  private getDisplayWorkAreas(): DisplayRect[] {
    return screen.getAllDisplays().map((d) => d.workArea);
  }

  private setWindowBounds(
    win: BrowserWindow,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void {
    win.setBounds({
      x: Math.round(x),
      y: Math.round(y),
      width,
      height,
    });
  }

  private computeInitialHubPosition(): { x: number; y: number } {
    const primary = screen.getPrimaryDisplay().workArea;
    if (this.config.dockPosition) {
      const display = screen.getDisplayNearestPoint(this.config.dockPosition);
      const wa = display.workArea;
      return {
        x: clamp(this.config.dockPosition.x, wa.x + 4, wa.x + wa.width - EMPTY_BADGE_SIZE - 4),
        y: clamp(this.config.dockPosition.y, wa.y + 4, wa.y + wa.height - EMPTY_BADGE_SIZE - 4),
      };
    }
    return {
      x: primary.x + primary.width - EMPTY_BADGE_SIZE - 14,
      y: primary.y + 42,
    };
  }

  resetDockPosition(): void {
    const wa = screen.getPrimaryDisplay().workArea;
    const nextX = wa.x + wa.width - EMPTY_BADGE_SIZE - 14;
    const nextY = wa.y + 42;
    if (this.dockWin && !this.dockWin.isDestroyed()) {
      this.setWindowBounds(this.dockWin, nextX, nextY, EMPTY_BADGE_SIZE, EMPTY_BADGE_SIZE);
    }
    const next: AppConfig = {
      ...this.config,
      dockPosition: { x: nextX, y: nextY },
      petPositions: {},
    };
    this.updateConfig(next);
    this.onConfigChange(next);
    this.layoutAllPetsDefault();
    if (!this.dockVisible) {
      this.dockVisible = true;
      for (const win of this.petWindows.values()) {
        if (!win.isDestroyed()) win.showInactive();
      }
    }
    if (this.popoverWin?.isVisible() && this.openThreadId) {
      this.repositionPopoverForThread(this.openThreadId);
    }
    if (this.lastDockState) {
      this.syncDockState(this.lastDockState);
    }
  }

  gatherAllPets(): void {
    const next: AppConfig = {
      ...this.config,
      petPositions: {},
    };
    this.updateConfig(next);
    this.onConfigChange(next);
    this.layoutAllPetsDefault();
    if (this.popoverWin?.isVisible() && this.openThreadId) {
      this.repositionPopoverForThread(this.openThreadId);
    }
    if (this.lastDockState) {
      this.syncDockState(this.lastDockState);
    }
  }

  resetPetPosition(threadId: string): void {
    const nextPositions = { ...this.config.petPositions };
    delete nextPositions[threadId];
    const next: AppConfig = { ...this.config, petPositions: nextPositions };
    this.updateConfig(next);
    this.onConfigChange(next);

    const petWin = this.petWindows.get(threadId);
    if (petWin && !petWin.isDestroyed()) {
      const occupied: DisplayRect[] = [];
      for (const [id, win] of this.petWindows.entries()) {
        if (id !== threadId && !win.isDestroyed()) {
          const b = win.getBounds();
          occupied.push({ x: b.x, y: b.y, width: PET_W, height: PET_H });
        }
      }
      const pos = this.findFreeSlotNearAnchor(occupied);
      this.setWindowBounds(petWin, pos.x, pos.y, PET_W, PET_H);
      if (this.popoverWin?.isVisible() && this.openThreadId === threadId) {
        this.repositionPopoverForThread(threadId);
      }
    }
    if (this.lastDockState) {
      this.syncDockState(this.lastDockState);
    }
  }

  private layoutAllPetsDefault(): void {
    if (!this.lastDockState) return;
    const occupied: DisplayRect[] = [];
    for (const thread of this.lastDockState.threads) {
      const win = this.petWindows.get(thread.id);
      if (!win || win.isDestroyed()) continue;
      const pos = this.findFreeSlotNearAnchor(occupied);
      this.setWindowBounds(win, pos.x, pos.y, PET_W, PET_H);
      occupied.push({ x: pos.x, y: pos.y, width: PET_W, height: PET_H });
    }
  }

  private findFreeSlotNearAnchor(occupied: DisplayRect[]): { x: number; y: number } {
    const primary = screen.getPrimaryDisplay().workArea;
    const anchorPoint = this.config.dockPosition ?? {
      x: primary.x + primary.width - PET_W - 10,
      y: primary.y + 42,
    };
    const wa = findNearestDisplay(anchorPoint, this.getDisplayWorkAreas());
    const expandLeft = anchorPoint.x > wa.x + wa.width / 2;

    const baseX = clamp(
      expandLeft ? wa.x + wa.width - PET_W - 10 : wa.x + 10,
      wa.x + 4,
      wa.x + wa.width - PET_W - 4,
    );
    const baseY = clamp(anchorPoint.y, wa.y + 8, wa.y + wa.height - PET_H - 8);

    for (let col = 0; col < 6; col += 1) {
      const xOffset = col * (PET_W + PET_GAP_X) * (expandLeft ? -1 : 1);
      const x = clamp(baseX + xOffset, wa.x + 4, wa.x + wa.width - PET_W - 4);
      const startY = col === 0 ? baseY : wa.y + 12;
      const maxRows = Math.max(
        1,
        Math.floor((wa.y + wa.height - startY - 4) / (PET_H + PET_GAP_Y)),
      );
      for (let row = 0; row < maxRows; row += 1) {
        const y = clamp(
          startY + row * (PET_H + PET_GAP_Y),
          wa.y + 4,
          wa.y + wa.height - PET_H - 4,
        );
        const candidate = { x, y, width: PET_W, height: PET_H };
        if (!occupied.some((rect) => rectsOverlap(candidate, rect))) {
          return { x, y };
        }
      }
    }

    return {
      x: clamp(baseX, wa.x + 4, wa.x + wa.width - PET_W - 4),
      y: clamp(baseY, wa.y + 4, wa.y + wa.height - PET_H - 4),
    };
  }

  startDockDrag(): void {
    if (!this.dockWin) return;
    const startCursor = screen.getCursorScreenPoint();
    const hb = this.dockWin.getBounds();
    this.activeDrag = {
      mode: "dock",
      startCursor,
      startHub: { x: hb.x, y: hb.y },
    };
  }

  moveDockDrag(): void {
    if (!this.dockWin) return;
    if (!this.activeDrag || this.activeDrag.mode !== "dock") {
      this.startDockDrag();
    }
    if (!this.activeDrag || this.activeDrag.mode !== "dock") return;

    const cursor = screen.getCursorScreenPoint();
    const dx = cursor.x - this.activeDrag.startCursor.x;
    const dy = cursor.y - this.activeDrag.startCursor.y;
    const target = clampRectToDisplays(
      {
        x: this.activeDrag.startHub.x + dx,
        y: this.activeDrag.startHub.y + dy,
        width: EMPTY_BADGE_SIZE,
        height: EMPTY_BADGE_SIZE,
      },
      this.getDisplayWorkAreas(),
      2,
    );
    this.setWindowBounds(this.dockWin, target.x, target.y, EMPTY_BADGE_SIZE, EMPTY_BADGE_SIZE);
  }

  moveDockBy(dx: number, dy: number): void {
    if (!this.dockWin) return;
    const bounds = this.dockWin.getBounds();
    const target = clampRectToDisplays(
      {
        x: bounds.x + Math.round(dx),
        y: bounds.y + Math.round(dy),
        width: EMPTY_BADGE_SIZE,
        height: EMPTY_BADGE_SIZE,
      },
      this.getDisplayWorkAreas(),
      2,
    );
    this.setWindowBounds(this.dockWin, target.x, target.y, EMPTY_BADGE_SIZE, EMPTY_BADGE_SIZE);
  }

  commitDockPosition(): void {
    this.activeDrag = null;
    if (!this.dockWin) return;
    const bounds = this.dockWin.getBounds();
    const displays = this.getDisplayWorkAreas();
    const targetDisplay = findNearestDisplay(
      { x: bounds.x + EMPTY_BADGE_SIZE / 2, y: bounds.y + EMPTY_BADGE_SIZE / 2 },
      displays,
    );
    const snapped = snapRectToDisplay(
      { x: bounds.x, y: bounds.y, width: EMPTY_BADGE_SIZE, height: EMPTY_BADGE_SIZE },
      targetDisplay,
      { snapMargin: 28, edgeInset: 8, snapY: true },
    );
    this.setWindowBounds(this.dockWin, snapped.x, snapped.y, EMPTY_BADGE_SIZE, EMPTY_BADGE_SIZE);

    const next: AppConfig = {
      ...this.config,
      dockPosition: { x: snapped.x, y: snapped.y },
    };
    this.updateConfig(next);
    this.onConfigChange(next);
  }

  startPetDrag(threadId: string): void {
    const win = this.petWindows.get(threadId);
    if (!win || win.isDestroyed()) return;
    const pb = win.getBounds();
    this.activeDrag = {
      mode: "pet",
      threadId,
      startCursor: screen.getCursorScreenPoint(),
      startPet: { x: pb.x, y: pb.y },
    };
    this.hideTooltip();
  }

  movePetDrag(threadId: string): void {
    const win = this.petWindows.get(threadId);
    if (!win || win.isDestroyed()) return;
    if (!this.activeDrag || this.activeDrag.mode !== "pet" || this.activeDrag.threadId !== threadId) {
      this.startPetDrag(threadId);
    }
    if (!this.activeDrag || this.activeDrag.mode !== "pet") return;

    const cursor = screen.getCursorScreenPoint();
    const dx = cursor.x - this.activeDrag.startCursor.x;
    const dy = cursor.y - this.activeDrag.startCursor.y;
    const target = clampRectToDisplays(
      {
        x: this.activeDrag.startPet.x + dx,
        y: this.activeDrag.startPet.y + dy,
        width: PET_W,
        height: PET_H,
      },
      this.getDisplayWorkAreas(),
      2,
    );
    this.setWindowBounds(win, target.x, target.y, PET_W, PET_H);
    this.hideTooltip();
    if (this.popoverWin?.isVisible() && this.openThreadId === threadId) {
      this.repositionPopoverForThread(threadId);
    }
  }

  /**
   * Moves ONLY an individual pet window independently of the group.
   */
  movePetBy(threadId: string, dx: number, dy: number): void {
    const win = this.petWindows.get(threadId);
    if (!win || win.isDestroyed()) return;
    const bounds = win.getBounds();
    const target = clampRectToDisplays(
      {
        x: bounds.x + Math.round(dx),
        y: bounds.y + Math.round(dy),
        width: PET_W,
        height: PET_H,
      },
      this.getDisplayWorkAreas(),
      2,
    );
    this.setWindowBounds(win, target.x, target.y, PET_W, PET_H);
    this.hideTooltip();
    if (this.popoverWin?.isVisible() && this.openThreadId === threadId) {
      this.repositionPopoverForThread(threadId);
    }
  }

  commitPetMove(threadId: string): void {
    this.activeDrag = null;
    const win = this.petWindows.get(threadId);
    if (!win || win.isDestroyed()) return;
    const bounds = win.getBounds();
    const targetDisplay = findNearestDisplay(
      { x: bounds.x + PET_W / 2, y: bounds.y + PET_H / 2 },
      this.getDisplayWorkAreas(),
    );
    const snapped = snapRectToDisplay(
      { x: bounds.x, y: bounds.y, width: PET_W, height: PET_H },
      targetDisplay,
      { snapMargin: 28, edgeInset: 8, snapY: true },
    );
    this.setWindowBounds(win, snapped.x, snapped.y, PET_W, PET_H);

    const next: AppConfig = {
      ...this.config,
      petPositions: {
        ...this.config.petPositions,
        [threadId]: { x: snapped.x, y: snapped.y },
      },
    };
    this.updateConfig(next);
    this.onConfigChange(next);
    if (this.popoverWin?.isVisible() && this.openThreadId === threadId) {
      this.repositionPopoverForThread(threadId);
    }
    if (this.lastDockState) {
      this.syncDockState(this.lastDockState);
    }
  }

  private createPetWindow(threadId: string, pos: { x: number; y: number }): BrowserWindow {
    const preloadPath = join(__dirname, "preload.js");
    const rendererDir = join(__dirname, "..", "renderer");

    const win = new BrowserWindow({
      x: pos.x,
      y: pos.y,
      width: PET_W,
      height: PET_H,
      transparent: true,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      closable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      hasShadow: false,
      show: false,
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    win.setAlwaysOnTop(true, "pop-up-menu");
    win.setMinimumSize(PET_W, PET_H);
    win.setMaximumSize(PET_W, PET_H);
    this.setWindowBounds(win, pos.x, pos.y, PET_W, PET_H);
    this.loadingPetIds.add(threadId);
    win.webContents.once("did-finish-load", () => {
      this.loadingPetIds.delete(threadId);
      if (!win.isDestroyed()) {
        const b = win.getBounds();
        this.setWindowBounds(win, b.x, b.y, PET_W, PET_H);
      }
      const pending = this.pendingPetPayloads.get(threadId);
      if (pending && !win.isDestroyed()) {
        win.webContents.send("pet:state", pending);
      }
      if (this.dockVisible && !win.isDestroyed()) {
        win.showInactive();
      }
    });
    void win.loadFile(join(rendererDir, "pet.html"), {
      query: { threadId },
    });
    return win;
  }

  private resolveSpritesheetForThread(threadId: string): PetResolvedSpritesheet {
    const overrideId = this.config.petSpritesheetByThread?.[threadId];
    return resolveSpritesheet(this.config, overrideId || this.config.activeSpritesheetId);
  }

  syncDockState(state: DockStatePayload): void {
    this.lastDockState = state;
    this.openThreadId = state.openThreadId;
    if (!this.dockWin) return;

    if (state.threads.length === 0) {
      if (this.dockVisible && !this.dockWin.isVisible()) {
        this.dockWin.showInactive();
      }
    } else if (this.dockWin.isVisible()) {
      this.dockWin.hide();
    }
    this.dockWin.webContents.send("dock:state", state);

    const visibleIds = new Set(state.threads.map((t) => t.id));
    for (const [tid, win] of Array.from(this.petWindows.entries())) {
      if (!visibleIds.has(tid)) {
        if (!win.isDestroyed()) win.destroy();
        this.petWindows.delete(tid);
        this.pendingPetPayloads.delete(tid);
        this.loadingPetIds.delete(tid);
        if (this.hoveredThreadId === tid) {
          this.hideTooltip();
        }
      }
    }

    const occupied: Array<{ x: number; y: number; width: number; height: number }> = [];
    for (const thread of state.threads) {
      const existing = this.petWindows.get(thread.id);
      if (existing && !existing.isDestroyed()) {
        const eb = existing.getBounds();
        occupied.push({ x: eb.x, y: eb.y, width: PET_W, height: PET_H });
      } else if (this.config.petPositions[thread.id]) {
        const saved = this.config.petPositions[thread.id];
        const wa = findNearestDisplay(saved, this.getDisplayWorkAreas());
        occupied.push({
          x: clamp(saved.x, wa.x + 4, wa.x + wa.width - PET_W - 4),
          y: clamp(saved.y, wa.y + 4, wa.y + wa.height - PET_H - 4),
          width: PET_W,
          height: PET_H,
        });
      }
    }

    for (const thread of state.threads) {
      let win = this.petWindows.get(thread.id);
      if (!win || win.isDestroyed()) {
        let pos: { x: number; y: number };
        const saved = this.config.petPositions[thread.id];
        if (saved) {
          const wa = findNearestDisplay(saved, this.getDisplayWorkAreas());
          pos = {
            x: clamp(saved.x, wa.x + 4, wa.x + wa.width - PET_W - 4),
            y: clamp(saved.y, wa.y + 4, wa.y + wa.height - PET_H - 4),
          };
        } else {
          // Map insertion order tracks creation order; read live bounds so dragging
          // the last pet also moves the starting point for the next one.
          const previousPet = Array.from(this.petWindows.values())
            .reverse().find((pet) => !pet.isDestroyed());
          pos = (previousPet && findNearbyPetPosition(
            previousPet.getBounds(), occupied, this.getDisplayWorkAreas(),
            { x: PET_GAP_X, y: PET_GAP_Y },
          )) || this.findFreeSlotNearAnchor(occupied);
          occupied.push({ x: pos.x, y: pos.y, width: PET_W, height: PET_H });
        }
        win = this.createPetWindow(thread.id, pos);
        this.petWindows.set(thread.id, win);
      }

      const payload: PetWindowStatePayload = {
        thread,
        spritesheet: this.resolveSpritesheetForThread(thread.id),
        modelOverlayUrl: resolveModelOverlayUrl(),
        isOpen: state.openThreadId === thread.id,
        popoverSide: this.getPopoverSideForThread(thread.id),
        isHopping: this.hoppingThreadIds.has(thread.id),
      };
      this.pendingPetPayloads.set(thread.id, payload);
      if (!this.loadingPetIds.has(thread.id) && !win.isDestroyed()) {
        win.webContents.send("pet:state", payload);
      }
    }

    if (this.popoverWin?.isVisible() && state.openThreadId) {
      this.repositionPopoverForThread(state.openThreadId);
    }
    this.rebuildTrayMenu();
  }

  notifyAttention(payload: { threadId: string; kind: string }): void {
    this.hoppingThreadIds.add(payload.threadId);
    const prevTimer = this.hopTimers.get(payload.threadId);
    if (prevTimer) clearTimeout(prevTimer);
    this.hopTimers.set(
      payload.threadId,
      setTimeout(() => {
        this.hoppingThreadIds.delete(payload.threadId);
        this.hopTimers.delete(payload.threadId);
        if (this.lastDockState) {
          this.syncDockState(this.lastDockState);
        }
      }, 650),
    );

    const win = this.petWindows.get(payload.threadId);
    if (win && !win.isDestroyed() && !this.loadingPetIds.has(payload.threadId)) {
      win.webContents.send("pet:attention", payload);
    }
    this.dockWin?.webContents.send("dock:attention", payload);
  }

  showTooltip(payload: TooltipPayload | null, threadId?: string): void {
    if (!this.tooltipWin) return;
    if (!payload || !threadId || this.popoverWin?.isVisible()) {
      this.hideTooltip();
      return;
    }
    const petWin = this.petWindows.get(threadId);
    if (!petWin || petWin.isDestroyed()) {
      this.hideTooltip();
      return;
    }

    this.hoveredThreadId = threadId;
    const petBounds = petWin.getBounds();
    const wa = screen.getDisplayMatching(petBounds).workArea;
    const petCenterX = petBounds.x + petBounds.width / 2;
    const placeLeft = petCenterX > wa.x + wa.width / 2;

    const x = clamp(
      placeLeft ? petBounds.x - TOOLTIP_W - 6 : petBounds.x + petBounds.width + 6,
      wa.x + 6,
      wa.x + wa.width - TOOLTIP_W - 6,
    );
    const anchorY = petBounds.y + Math.round(petBounds.height / 2);
    const y = clamp(
      Math.round(anchorY - TOOLTIP_H / 2),
      wa.y + 6,
      wa.y + wa.height - TOOLTIP_H - 6,
    );

    this.tooltipWin.setBounds({ x, y, width: TOOLTIP_W, height: TOOLTIP_H });
    this.tooltipWin.webContents.send("tooltip:update", payload);
    if (!this.tooltipWin.isVisible()) {
      this.tooltipWin.showInactive();
    }
  }

  hideTooltip(): void {
    this.hoveredThreadId = null;
    if (this.tooltipWin?.isVisible()) {
      this.tooltipWin.hide();
    }
  }

  showPopover(threadId: string, detail: ThreadDetailView | null): void {
    if (!this.popoverWin) return;
    if (this.blurTimer) {
      clearTimeout(this.blurTimer);
      this.blurTimer = null;
    }
    this.hideTooltip();
    this.openThreadId = threadId;
    this.repositionPopoverForThread(threadId);
    this.popoverWin.webContents.send("popover:detail", detail);
    this.sendPopoverMeta();
    this.popoverWin.show();
    this.popoverWin.focus();
  }

  private repositionPopoverForThread(threadId: string): void {
    if (!this.popoverWin) return;
    const anchorWin = this.petWindows.get(threadId) ?? this.dockWin;
    if (!anchorWin || anchorWin.isDestroyed()) return;
    const anchorBounds = anchorWin.getBounds();
    const wa = screen.getDisplayMatching(anchorBounds).workArea;
    const centerX = anchorBounds.x + anchorBounds.width / 2;
    const placeLeft = centerX > wa.x + wa.width / 2;

    const x = clamp(
      placeLeft ? anchorBounds.x - POPOVER_W - 10 : anchorBounds.x + anchorBounds.width + 10,
      wa.x + 8,
      wa.x + wa.width - POPOVER_W - 8,
    );
    const anchorY = anchorBounds.y + Math.round(anchorBounds.height / 2);
    const y = clamp(
      Math.round(anchorY - 96),
      wa.y + 8,
      wa.y + wa.height - POPOVER_H - 8,
    );

    this.popoverWin.setBounds({ x, y, width: POPOVER_W, height: POPOVER_H });
  }

  updatePopoverDetail(detail: ThreadDetailView | null): void {
    this.popoverWin?.webContents.send("popover:detail", detail);
  }

  sendPopoverMeta(): void {
    this.popoverWin?.webContents.send("popover:meta", {
      pinnedOpen: this.pinnedOpen,
      autoCollapseOnSend: this.config.autoCollapseOnSend,
    });
  }

  hidePopover(): void {
    if (this.blurTimer) {
      clearTimeout(this.blurTimer);
      this.blurTimer = null;
    }
    if (this.popoverWin?.isVisible()) {
      this.popoverWin.hide();
    }
    this.pinnedOpen = false;
    this.openThreadId = null;
    this.onPopoverClosed();
  }

  isPopoverVisible(): boolean {
    return this.popoverWin?.isVisible() ?? false;
  }

  getPopoverSideForThread(threadId: string): "left" | "right" {
    const win = this.petWindows.get(threadId) ?? this.dockWin;
    if (!win || win.isDestroyed()) return "left";
    const bounds = win.getBounds();
    const wa = screen.getDisplayMatching(bounds).workArea;
    return bounds.x + bounds.width / 2 > wa.x + wa.width / 2 ? "left" : "right";
  }

  getPopoverSide(): "left" | "right" {
    if (this.openThreadId) {
      return this.getPopoverSideForThread(this.openThreadId);
    }
    if (!this.dockWin) return "left";
    const dockBounds = this.dockWin.getBounds();
    const wa = screen.getDisplayMatching(dockBounds).workArea;
    return dockBounds.x + dockBounds.width / 2 > wa.x + wa.width / 2 ? "left" : "right";
  }

  showDockContextMenu(): void {
    if (!this.dockWin) return;
    const menu = Menu.buildFromTemplate([
      {
        label: "Gather All Pets Together",
        click: () => this.gatherAllPets(),
      },
      {
        label: "Reset Pet Positions",
        click: () => this.resetDockPosition(),
      },
      this.buildRestoreMenuItem(),
      { type: "separator" },
      {
        label: "Settings & Pet Spritesheets…",
        click: () => this.openSettings(),
      },
      {
        label: "Hide Pets",
        click: () => this.toggleDockVisibility(),
      },
      { type: "separator" },
      {
        label: "Quit T3Pets",
        click: () => this.onQuit(),
      },
    ]);
    menu.popup({ window: this.dockWin });
  }

  showPetContextMenu(threadId: string): void {
    const petWin = this.petWindows.get(threadId);
    if (!petWin || petWin.isDestroyed()) return;
    const currentOverride = this.config.petSpritesheetByThread?.[threadId];

    const setThreadSheet = (sheetId: string | null) => {
      const nextMap = { ...this.config.petSpritesheetByThread };
      if (!sheetId) {
        delete nextMap[threadId];
      } else {
        nextMap[threadId] = sheetId;
      }
      const next: AppConfig = { ...this.config, petSpritesheetByThread: nextMap };
      this.updateConfig(next);
      this.onConfigChange(next);
      this.onSpritesheetChanged?.();
    };

    const spritesheetItems: Electron.MenuItemConstructorOptions[] = [
      {
        label: "Use Global Default",
        type: "radio",
        checked: !currentOverride,
        click: () => setThreadSheet(null),
      },
      { type: "separator" },
      {
        label: "Demo Cyber-Cat",
        type: "radio",
        checked: currentOverride === DEMO_SPRITESHEET_ID,
        click: () => setThreadSheet(DEMO_SPRITESHEET_ID),
      },
      ...(this.config.customSpritesheets ?? []).map((sheet) => ({
        label: sheet.name,
        type: "radio" as const,
        checked: currentOverride === sheet.id,
        click: () => setThreadSheet(sheet.id),
      })),
      { type: "separator" },
      {
        label: "Upload Custom Spritesheet…",
        click: async () => {
          const uploaded = await this.pickAndImportSpritesheet(petWin, false);
          if (uploaded) {
            const next: AppConfig = {
              ...this.config,
              petSpritesheetByThread: {
                ...this.config.petSpritesheetByThread,
                [threadId]: uploaded.id,
              },
            };
            this.updateConfig(next);
            this.onConfigChange(next);
            this.onSpritesheetChanged?.();
          }
        },
      },
    ];

    const menu = Menu.buildFromTemplate([
      {
        label: "Open Mini-Chat",
        click: () => this.onClickPet(threadId),
      },
      {
        label: "Open in T3 Code",
        click: () => this.onOpenThreadInT3(threadId),
      },
      {
        label: "Keep This Pet",
        type: "checkbox",
        checked: this.config.keptThreadIds.includes(threadId),
        click: (item) => this.onSetThreadKept(threadId, item.checked),
      },
      { type: "separator" },
      {
        label: "Pet Spritesheet",
        submenu: spritesheetItems,
      },
      {
        label: "Settings & Pet Spritesheets…",
        click: () => this.openSettings(),
      },
      { type: "separator" },
      {
        label: "Gather All Pets Together",
        click: () => this.gatherAllPets(),
      },
      this.buildRestoreMenuItem(),
      { type: "separator" },
      {
        label: "Dismiss Pet",
        click: () => this.onDismissPet(threadId),
      },
    ]);

    menu.popup({ window: petWin });
  }

  async pickAndImportSpritesheet(
    parentWin?: BrowserWindow | null,
    setAsGlobalDefault = true,
  ): Promise<PetResolvedSpritesheet | null> {
    const owner = parentWin ?? this.settingsWin ?? this.dockWin;
    if (!owner) return null;
    this.suppressBlur = true;
    try {
      const result = await dialog.showOpenDialog(owner, {
        title: "Choose Pet Spritesheet(s)",
        properties: ["openFile", "multiSelections"],
        filters: [
          { name: "Spritesheet Images", extensions: ["png", "webp", "gif", "jpg", "jpeg"] },
        ],
      });
      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }
      const importedList = result.filePaths.map((p) => importCustomSpritesheetFile(p));
      const lastImported = importedList[importedList.length - 1];
      const next: AppConfig = {
        ...this.config,
        customSpritesheets: [...this.config.customSpritesheets, ...importedList],
        activeSpritesheetId: setAsGlobalDefault
          ? lastImported.id
          : this.config.activeSpritesheetId,
      };
      this.updateConfig(next);
      this.onConfigChange(next);
      this.onSpritesheetChanged?.();
      return resolveSpritesheet(next, lastImported.id);
    } finally {
      this.suppressBlur = false;
    }
  }

  async saveSampleSpritesheet(): Promise<string | null> {
    const owner = this.settingsWin ?? this.dockWin;
    if (!owner) return null;
    const result = await dialog.showSaveDialog(owner, {
      title: "Save Sample Pet Spritesheet",
      defaultPath: "t3pets-sample-spritesheet.png",
      filters: [{ name: "PNG Image", extensions: ["png"] }],
    });
    if (result.canceled || !result.filePath) {
      return null;
    }
    const samplePath = resolveDemoAssetPath(DEFAULT_DEMO_SPRITESHEET.fileName);
    copyFileSync(samplePath, result.filePath);
    return result.filePath;
  }

  async pickImages(): Promise<PendingUploadImage[]> {
    if (!this.popoverWin) return [];
    this.suppressBlur = true;
    if (this.blurTimer) {
      clearTimeout(this.blurTimer);
      this.blurTimer = null;
    }
    try {
      const result = await dialog.showOpenDialog(this.popoverWin, {
        title: "Attach Images",
        properties: ["openFile", "multiSelections"],
        filters: [
          { name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp"] },
        ],
      });
      if (result.canceled || result.filePaths.length === 0) {
        return [];
      }
      const mimeByExt: Record<string, string> = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".gif": "image/gif",
        ".webp": "image/webp",
      };
      const picked: PendingUploadImage[] = [];
      for (const filePath of result.filePaths) {
        const ext = extname(filePath).toLowerCase();
        const mimeType = mimeByExt[ext];
        if (!mimeType) continue;
        const info = statSync(filePath);
        if (!info.isFile() || info.size <= 0 || info.size > 10 * 1024 * 1024) {
          continue;
        }
        const buf = readFileSync(filePath);
        picked.push({
          name: basename(filePath),
          mimeType,
          sizeBytes: info.size,
          dataUrl: `data:${mimeType};base64,${buf.toString("base64")}`,
        });
      }
      return picked;
    } finally {
      this.suppressBlur = false;
      if (this.popoverWin && !this.popoverWin.isDestroyed() && this.popoverWin.isVisible()) {
        this.popoverWin.focus();
      }
    }
  }

  openSettings(): void {
    if (this.settingsWin && !this.settingsWin.isDestroyed()) {
      this.settingsWin.show();
      this.settingsWin.focus();
      return;
    }
    const preloadPath = join(__dirname, "preload.js");
    const rendererDir = join(__dirname, "..", "renderer");
    this.settingsWin = new BrowserWindow({
      width: 540,
      height: 760,
      resizable: true,
      minWidth: 460,
      minHeight: 540,
      minimizable: false,
      maximizable: false,
      title: "T3Pets Settings",
      autoHideMenuBar: true,
      backgroundColor: "#141416",
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    void this.settingsWin.loadFile(join(rendererDir, "settings.html"));
    this.settingsWin.on("closed", () => {
      this.settingsWin = null;
    });
  }

  closeSettings(): void {
    if (this.settingsWin && !this.settingsWin.isDestroyed()) {
      this.settingsWin.close();
    }
  }

  openThreadInT3Code(environmentId: string | null, threadId: string, origin: string): void {
    if (environmentId) {
      const uri = `t3code://threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
      void shell.openExternal(uri).catch(() => {
        void shell.openExternal(origin);
      });
      return;
    }
    void shell.openExternal(origin);
  }

  destroyAll(): void {
    if (this.blurTimer) clearTimeout(this.blurTimer);
    for (const timer of this.hopTimers.values()) {
      clearTimeout(timer);
    }
    this.hopTimers.clear();
    this.tray?.destroy();
    this.tray = null;
    this.tooltipWin?.destroy();
    this.popoverWin?.destroy();
    this.settingsWin?.destroy();
    for (const win of this.petWindows.values()) {
      if (!win.isDestroyed()) win.destroy();
    }
    this.petWindows.clear();
    this.dockWin?.destroy();
  }
}
