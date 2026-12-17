import { app, ipcMain, shell } from "electron";
import type { PixelizerOptions } from "../shared/pixelizer";
import type { CreatePetRequest, PetCreationProgress } from "../shared/petGeneration";
import { validateCreatePetRequest } from "./t3PetGenerator";
import {
  DEFAULT_DEMO_SPRITESHEET,
  DEMO_SPRITESHEET_ID,
  PET_MAKER_PROMPT,
  normalizeSpritesheetConfig,
} from "../shared/petSprites";
import type {
  ApprovalOption,
  DockStatePayload,
  FilterMode,
  PendingUploadImage,
  PetSpritesheetConfig,
  ThreadDetailView,
} from "../shared/types";
import {
  listResolvedSpritesheets,
  pixelizePetSkin,
  importGeneratedPetImage,
  loadConfig,
  readStoredToken,
  removeCustomSpritesheet,
  saveConfig,
  writeStoredToken,
} from "./config";
import { T3Store } from "./t3Store";
import { WindowManager } from "./windows";

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let appConfig = loadConfig();
let store: T3Store;
let windows: WindowManager;
let currentDetail: ThreadDetailView | null = null;
let petCreation: { controller: AbortController; senderId: number } | null = null;

function buildDockPayload(): DockStatePayload {
  return {
    connection: store.getConnection(),
    threads: store.getBubbleThreads(),
    openThreadId: store.getOpenThreadId(),
    popoverSide: windows.getPopoverSide(),
    pinnedOpen: windows.isPinnedOpen(),
    filterMode: appConfig.filterMode,
    autoCollapseOnSend: appConfig.autoCollapseOnSend,
  };
}

function handleClickPet(threadId: string): void {
  if (windows.isPopoverVisible() && store.getOpenThreadId() === threadId) {
    windows.hidePopover();
    return;
  }
  store.openThread(threadId);
  windows.showPopover(threadId, currentDetail);
}

function handleDismissPet(threadId: string): void {
  if (windows.isPopoverVisible() && store.getOpenThreadId() === threadId) {
    windows.hidePopover();
  }
  windows.hideTooltip();
  store.dismissThread(threadId);
}

app.whenReady().then(() => {
  store = new T3Store({
    getToken: () => readStoredToken(appConfig),
    saveToken: (token) => {
      appConfig = writeStoredToken(appConfig, token);
      saveConfig(appConfig);
    },
    getOriginOverride: () => appConfig.serverOrigin,
    filterMode: appConfig.filterMode,
    maxBubbles: appConfig.maxBubbles,
    dismissedThreadIds: appConfig.dismissedThreadIds,
    onDismissedChange: (ids) => {
      appConfig = { ...appConfig, dismissedThreadIds: ids };
      saveConfig(appConfig);
      windows.updateConfig(appConfig);
    },
    keptThreadIds: appConfig.keptThreadIds,
    onKeptChange: (ids) => {
      appConfig = { ...appConfig, keptThreadIds: ids };
      saveConfig(appConfig);
      windows.updateConfig(appConfig);
    },
    readMarkers: appConfig.readMarkers,
    onReadMarkersChange: (readMarkers) => {
      appConfig = { ...appConfig, readMarkers };
      saveConfig(appConfig);
      windows.updateConfig(appConfig);
    },
  });

  windows = new WindowManager({
    config: appConfig,
    onConfigChange: (next) => {
      appConfig = next;
      saveConfig(appConfig);
    },
    onFilterChange: (mode: FilterMode) => {
      appConfig = { ...appConfig, filterMode: mode };
      saveConfig(appConfig);
      windows.updateConfig(appConfig);
      store.setFilterMode(mode);
    },
    getDismissedThreads: () => store.getDismissedThreads(),
    onRestoreThread: (threadId: string) => {
      store.restoreThread(threadId);
    },
    onRestoreDismissed: () => {
      store.restoreDismissedThreads();
    },
    onPopoverClosed: () => {
      currentDetail = null;
      store.closeThread();
    },
    onClickPet: (threadId) => handleClickPet(threadId),
    onDismissPet: (threadId) => handleDismissPet(threadId),
    onSetThreadKept: (threadId, kept) => store.setThreadKept(threadId, kept),
    onOpenThreadInT3: (threadId) => {
      const conn = store.getConnection();
      windows.openThreadInT3Code(conn.environmentId, threadId, conn.origin);
    },
    onSpritesheetChanged: () => {
      windows.syncDockState(buildDockPayload());
    },
    onQuit: () => {
      store.stop();
      windows.destroyAll();
      app.quit();
    },
  });

  windows.createAll();

  store.on("state", () => {
    windows.syncDockState(buildDockPayload());
  });

  store.on("attention", (payload: { threadId: string; kind: string }) => {
    windows.notifyAttention(payload);
  });

  store.on("threadDetail", (detail: ThreadDetailView | null) => {
    currentDetail = detail;
    if (windows.isPopoverVisible()) {
      windows.updatePopoverDetail(detail);
    }
  });

  // Dock / Hub IPC Handlers
  ipcMain.handle("dock:getState", () => buildDockPayload());

  ipcMain.on("dock:startDrag", () => {
    windows.startDockDrag();
  });

  ipcMain.on("dock:moveDrag", () => {
    windows.moveDockDrag();
  });

  ipcMain.on("dock:moveBy", (_e, { dx, dy }: { dx: number; dy: number }) => {
    windows.moveDockBy(dx, dy);
  });

  ipcMain.on("dock:commitMove", () => {
    windows.commitDockPosition();
  });

  ipcMain.on("dock:contextMenu", () => {
    windows.showDockContextMenu();
  });

  ipcMain.on("dock:gatherPets", () => {
    windows.gatherAllPets();
  });

  // Individual Pet IPC Handlers
  ipcMain.on("pet:startDrag", (_e, { threadId }: { threadId: string }) => {
    windows.startPetDrag(threadId);
  });

  ipcMain.on("pet:moveDrag", (_e, { threadId }: { threadId: string }) => {
    windows.movePetDrag(threadId);
  });

  ipcMain.on("pet:moveBy", (_e, { threadId, dx, dy }: { threadId: string; dx: number; dy: number }) => {
    windows.movePetBy(threadId, dx, dy);
  });

  ipcMain.on("pet:commitMove", (_e, { threadId }: { threadId: string }) => {
    windows.commitPetMove(threadId);
  });

  ipcMain.on("pet:hover", (_e, { threadId }: { threadId: string | null }) => {
    if (!threadId) {
      windows.hideTooltip();
      return;
    }
    const thread = store.getBubbleThreads().find((t) => t.id === threadId);
    if (!thread) {
      windows.hideTooltip();
      return;
    }
    windows.showTooltip({ thread }, threadId);
  });

  ipcMain.on("pet:click", (_e, { threadId }: { threadId: string }) => {
    handleClickPet(threadId);
  });

  ipcMain.on("pet:dismiss", (_e, { threadId }: { threadId: string }) => {
    handleDismissPet(threadId);
  });

  ipcMain.on("pet:contextMenu", (_e, { threadId }: { threadId: string }) => {
    windows.showPetContextMenu(threadId);
  });

  // Legacy aliases kept for compatibility
  ipcMain.on(
    "dock:hoverBubble",
    (_e, { threadId }: { threadId: string | null; bubbleCenterY?: number }) => {
      if (!threadId) {
        windows.hideTooltip();
        return;
      }
      const thread = store.getBubbleThreads().find((t) => t.id === threadId);
      if (!thread) {
        windows.hideTooltip();
        return;
      }
      windows.showTooltip({ thread }, threadId);
    },
  );

  ipcMain.on(
    "dock:clickBubble",
    (_e, { threadId }: { threadId: string; bubbleCenterY?: number }) => {
      handleClickPet(threadId);
    },
  );

  ipcMain.on("dock:dismissBubble", (_e, { threadId }: { threadId: string }) => {
    handleDismissPet(threadId);
  });

  ipcMain.on("dock:setFilterMode", (_e, mode: FilterMode) => {
    appConfig = { ...appConfig, filterMode: mode };
    saveConfig(appConfig);
    windows.updateConfig(appConfig);
    store.setFilterMode(mode);
  });

  ipcMain.on("app:openSettings", () => {
    windows.openSettings();
  });

  ipcMain.on("app:openExternal", (_e, rawUrl: string) => {
    try {
      const parsed = new URL(rawUrl);
      if (
        parsed.protocol === "http:" ||
        parsed.protocol === "https:" ||
        parsed.protocol === "file:" ||
        parsed.protocol === "t3code:"
      ) {
        void shell.openExternal(parsed.toString());
      }
    } catch {
      // ignore invalid URLs
    }
  });

  ipcMain.on("app:reconnect", () => {
    void store.start();
  });

  ipcMain.handle("popover:getDetail", () => currentDetail ?? null);

  ipcMain.handle(
    "popover:sendMessage",
    async (
      _e,
      {
        threadId,
        text,
        images,
      }: { threadId: string; text: string; images?: PendingUploadImage[] },
    ) => {
      await store.sendMessage(threadId, text, images);
      if (appConfig.autoCollapseOnSend && !windows.isPinnedOpen()) {
        windows.hidePopover();
      }
    },
  );

  ipcMain.handle(
    "popover:respondApproval",
    async (
      _e,
      {
        threadId,
        requestId,
        decision,
        feedback,
      }: {
        threadId: string;
        requestId: string;
        decision: ApprovalOption["decision"];
        feedback?: string;
      },
    ) => {
      await store.respondToApproval(threadId, requestId, decision, feedback);
      if (appConfig.autoCollapseOnSend && !windows.isPinnedOpen()) {
        windows.hidePopover();
      }
    },
  );

  ipcMain.handle(
    "popover:respondUserInput",
    async (
      _e,
      {
        threadId,
        requestId,
        answers,
      }: {
        threadId: string;
        requestId: string;
        answers: Record<string, unknown>;
      },
    ) => {
      await store.respondToUserInput(threadId, requestId, answers);
      if (appConfig.autoCollapseOnSend && !windows.isPinnedOpen()) {
        windows.hidePopover();
      }
    },
  );

  ipcMain.handle("popover:openInT3Code", (_e, { threadId }: { threadId: string }) => {
    const conn = store.getConnection();
    windows.openThreadInT3Code(conn.environmentId, threadId, conn.origin);
  });

  ipcMain.handle(
    "popover:resolveMediaUrl",
    (_e, { threadId, rawPath }: { threadId: string; rawPath: string }) =>
      store.resolveMediaUrl(threadId, rawPath),
  );

  ipcMain.handle("popover:pickImages", () => windows.pickImages());

  ipcMain.handle("popover:togglePin", () => windows.togglePinPopover());

  ipcMain.on("popover:close", () => {
    windows.hidePopover();
  });

  // Settings & Spritesheets IPC
  ipcMain.handle("settings:get", async () => {
    const conn = store.getConnection();
    const spritesheets = listResolvedSpritesheets(appConfig);
    const demoSheet = spritesheets.find((s) => s.id === DEMO_SPRITESHEET_ID);
    return {
      origin: appConfig.serverOrigin ?? conn.origin,
      hasToken: Boolean(readStoredToken(appConfig)),
      filterMode: appConfig.filterMode,
      autoCollapseOnSend: appConfig.autoCollapseOnSend,
      connectionStatus: conn.status,
      errorMessage: conn.errorMessage,
      activeSpritesheetId: appConfig.activeSpritesheetId,
      spritesheets,
      petMakerPrompt: PET_MAKER_PROMPT,
      sampleSpritesheetUrl: demoSheet?.imageUrl ?? "",
      petGenerationModels: await store.getPetGenerationModels().catch(() => []),
    };
  });

  ipcMain.handle("settings:saveSampleSpritesheet", () => windows.saveSampleSpritesheet());

  ipcMain.handle("settings:createPet", async (event, payload: CreatePetRequest) => {
    if (petCreation) throw new Error("A pet is already being created. Wait for it or cancel first.");
    const request = validateCreatePetRequest(payload);
    const controller = new AbortController();
    petCreation = { controller, senderId: event.sender.id };
    const onClosed = () => controller.abort();
    event.sender.once("destroyed", onClosed);
    const progress = (eventProgress: PetCreationProgress) => {
      if (!event.sender.isDestroyed()) event.sender.send("settings:petCreationProgress", eventProgress);
    };
    try {
      progress({ message: "Sending your pet idea to T3 Code…" });
      const bytes = await store.createPetImage(request, controller.signal, progress);
      if (controller.signal.aborted) throw new Error("Pet creation cancelled.");
      progress({ message: "Cleaning the background and pixelizing the animation…" });
      const sheet = importGeneratedPetImage(bytes, request.name);
      appConfig = { ...appConfig, customSpritesheets: [...appConfig.customSpritesheets, sheet], activeSpritesheetId: sheet.id };
      saveConfig(appConfig);
      windows.updateConfig(appConfig);
      windows.syncDockState(buildDockPayload());
      return { activeSpritesheetId: sheet.id, spritesheets: listResolvedSpritesheets(appConfig) };
    } finally {
      if (!event.sender.isDestroyed()) event.sender.removeListener("destroyed", onClosed);
      petCreation = null;
    }
  });
  ipcMain.on("settings:cancelCreatePet", event => {
    if (petCreation?.senderId === event.sender.id) petCreation.controller.abort();
  });

  ipcMain.handle("settings:pixelizeSpritesheet", (_e, payload: {
    id: string; options: PixelizerOptions; saveCopy?: boolean;
  }) => {
    const sheet = pixelizePetSkin(appConfig, payload.id, payload.options, payload.saveCopy === true);
    if (payload.saveCopy === true) {
      const { imageUrl, imageWidth, imageHeight, ...savedSheet } = sheet;
      appConfig = { ...appConfig, customSpritesheets: [...appConfig.customSpritesheets, savedSheet] };
      saveConfig(appConfig);
      windows.updateConfig(appConfig);
    }
    return { sheet, spritesheets: listResolvedSpritesheets(appConfig) };
  });

  ipcMain.handle("settings:uploadSpritesheet", async () => {
    const uploaded = await windows.pickAndImportSpritesheet(windows.settingsWin);
    if (!uploaded) return null;
    appConfig = loadConfig();
    return {
      uploaded,
      activeSpritesheetId: appConfig.activeSpritesheetId,
      spritesheets: listResolvedSpritesheets(appConfig),
    };
  });

  ipcMain.handle(
    "settings:updateSpritesheet",
    (
      _e,
      payload: {
        sheet: PetSpritesheetConfig;
        setActive?: boolean;
      },
    ) => {
      const incoming = payload.sheet;
      if (!incoming || incoming.id === DEMO_SPRITESHEET_ID) {
        if (payload.setActive) {
          appConfig = { ...appConfig, activeSpritesheetId: DEMO_SPRITESHEET_ID };
          saveConfig(appConfig);
          windows.updateConfig(appConfig);
          windows.syncDockState(buildDockPayload());
        }
        return {
          activeSpritesheetId: appConfig.activeSpritesheetId,
          spritesheets: listResolvedSpritesheets(appConfig),
        };
      }

      const existing =
        appConfig.customSpritesheets.find((s) => s.id === incoming.id) ?? DEFAULT_DEMO_SPRITESHEET;
      const normalized = normalizeSpritesheetConfig(
        {
          ...incoming,
          id: existing.id,
          source: "custom",
          fileName: existing.fileName,
        },
        existing,
      );
      const customSpritesheets = appConfig.customSpritesheets.map((s) =>
        s.id === normalized.id ? normalized : s,
      );
      appConfig = {
        ...appConfig,
        customSpritesheets,
        activeSpritesheetId: payload.setActive ? normalized.id : appConfig.activeSpritesheetId,
      };
      saveConfig(appConfig);
      windows.updateConfig(appConfig);
      windows.syncDockState(buildDockPayload());
      return {
        activeSpritesheetId: appConfig.activeSpritesheetId,
        spritesheets: listResolvedSpritesheets(appConfig),
      };
    },
  );

  ipcMain.handle("settings:deleteSpritesheet", (_e, { id }: { id: string }) => {
    if (!id || id === DEMO_SPRITESHEET_ID) {
      return {
        activeSpritesheetId: appConfig.activeSpritesheetId,
        spritesheets: listResolvedSpritesheets(appConfig),
      };
    }
    appConfig = removeCustomSpritesheet(appConfig, id);
    saveConfig(appConfig);
    windows.updateConfig(appConfig);
    windows.syncDockState(buildDockPayload());
    return {
      activeSpritesheetId: appConfig.activeSpritesheetId,
      spritesheets: listResolvedSpritesheets(appConfig),
    };
  });

  ipcMain.handle(
    "settings:save",
    async (
      _e,
      payload: {
        serverOrigin: string | null;
        token?: string;
        filterMode: FilterMode;
        autoCollapseOnSend: boolean;
        activeSpritesheetId?: string;
        editedSpritesheet?: PetSpritesheetConfig | null;
      },
    ) => {
      let next = {
        ...appConfig,
        serverOrigin: payload.serverOrigin?.trim() || null,
        filterMode: payload.filterMode,
        autoCollapseOnSend: payload.autoCollapseOnSend,
        ...(payload.activeSpritesheetId
          ? { activeSpritesheetId: payload.activeSpritesheetId }
          : {}),
      };

      if (payload.editedSpritesheet && payload.editedSpritesheet.id !== DEMO_SPRITESHEET_ID) {
        const existing = next.customSpritesheets.find(
          (s) => s.id === payload.editedSpritesheet?.id,
        );
        if (existing) {
          const normalized = normalizeSpritesheetConfig(
            {
              ...payload.editedSpritesheet,
              id: existing.id,
              source: "custom",
              fileName: existing.fileName,
            },
            existing,
          );
          next = {
            ...next,
            customSpritesheets: next.customSpritesheets.map((s) =>
              s.id === normalized.id ? normalized : s,
            ),
          };
        }
      }

      if (payload.token !== undefined && payload.token.trim().length > 0) {
        next = writeStoredToken(next, payload.token.trim());
      }
      appConfig = next;
      saveConfig(appConfig);
      windows.updateConfig(appConfig);
      windows.sendPopoverMeta();
      store.setFilterMode(payload.filterMode);
      windows.syncDockState(buildDockPayload());

      if (payload.token?.trim()) {
        await store.connectWithToken(payload.token.trim(), next.serverOrigin);
      } else {
        await store.start();
      }
    },
  );

  ipcMain.on("settings:close", () => {
    windows.closeSettings();
  });

  void store.start();
});

app.on("window-all-closed", () => {
  // Keep running in tray / floating dock unless explicitly quit
});
