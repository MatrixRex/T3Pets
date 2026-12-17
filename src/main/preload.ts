import { contextBridge, ipcRenderer } from "electron";
import type { PixelizerOptions } from "../shared/pixelizer";
import type { CreatePetRequest, PetCreationProgress, PetGenerationModel } from "../shared/petGeneration";
import type {
  ApprovalOption,
  DockStatePayload,
  FilterMode,
  PendingUploadImage,
  PetResolvedSpritesheet,
  PetSpritesheetConfig,
  PetWindowStatePayload,
  ThreadDetailView,
  TooltipPayload,
} from "../shared/types";

const api = {
  getDockState: (): Promise<DockStatePayload> => ipcRenderer.invoke("dock:getState"),
  onDockState: (cb: (state: DockStatePayload) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: DockStatePayload) => cb(state);
    ipcRenderer.on("dock:state", handler);
    return () => ipcRenderer.removeListener("dock:state", handler);
  },
  onAttention: (cb: (payload: { threadId: string; kind: string }) => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: { threadId: string; kind: string },
    ) => cb(payload);
    ipcRenderer.on("dock:attention", handler);
    return () => ipcRenderer.removeListener("dock:attention", handler);
  },
  startDockDrag: (): void => ipcRenderer.send("dock:startDrag"),
  moveDockDrag: (): void => ipcRenderer.send("dock:moveDrag"),
  moveDockBy: (dx: number, dy: number): void => ipcRenderer.send("dock:moveBy", { dx, dy }),
  commitDockPosition: (): void => ipcRenderer.send("dock:commitMove"),
  openDockContextMenu: (): void => ipcRenderer.send("dock:contextMenu"),
  gatherPets: (): void => ipcRenderer.send("dock:gatherPets"),

  // Individual Pet Window APIs
  onPetState: (cb: (state: PetWindowStatePayload) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: PetWindowStatePayload) =>
      cb(state);
    ipcRenderer.on("pet:state", handler);
    return () => ipcRenderer.removeListener("pet:state", handler);
  },
  onPetAttention: (cb: (payload: { threadId: string; kind: string }) => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: { threadId: string; kind: string },
    ) => cb(payload);
    ipcRenderer.on("pet:attention", handler);
    return () => ipcRenderer.removeListener("pet:attention", handler);
  },
  startPetDrag: (threadId: string): void => ipcRenderer.send("pet:startDrag", { threadId }),
  movePetDrag: (threadId: string): void => ipcRenderer.send("pet:moveDrag", { threadId }),
  movePetBy: (threadId: string, dx: number, dy: number): void =>
    ipcRenderer.send("pet:moveBy", { threadId, dx, dy }),
  commitPetMove: (threadId: string): void => ipcRenderer.send("pet:commitMove", { threadId }),
  hoverPet: (threadId: string | null): void => ipcRenderer.send("pet:hover", { threadId }),
  clickPet: (threadId: string): void => ipcRenderer.send("pet:click", { threadId }),
  dismissPet: (threadId: string): void => ipcRenderer.send("pet:dismiss", { threadId }),
  openPetContextMenu: (threadId: string): void =>
    ipcRenderer.send("pet:contextMenu", { threadId }),

  // Legacy aliases
  clickBubble: (threadId: string, bubbleCenterY?: number): void =>
    ipcRenderer.send("dock:clickBubble", { threadId, bubbleCenterY }),
  dismissBubble: (threadId: string): void =>
    ipcRenderer.send("dock:dismissBubble", { threadId }),
  hoverBubble: (threadId: string | null, bubbleCenterY?: number): void =>
    ipcRenderer.send("dock:hoverBubble", { threadId, bubbleCenterY }),
  setFilterMode: (mode: FilterMode): void => ipcRenderer.send("dock:setFilterMode", mode),
  openSettings: (): void => ipcRenderer.send("app:openSettings"),
  openExternal: (url: string): void => ipcRenderer.send("app:openExternal", url),
  reconnect: (): void => ipcRenderer.send("app:reconnect"),

  onTooltipUpdate: (cb: (payload: TooltipPayload | null) => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: TooltipPayload | null,
    ) => cb(payload);
    ipcRenderer.on("tooltip:update", handler);
    return () => ipcRenderer.removeListener("tooltip:update", handler);
  },

  getThreadDetail: (): Promise<ThreadDetailView | null> =>
    ipcRenderer.invoke("popover:getDetail"),
  onThreadDetail: (cb: (detail: ThreadDetailView | null) => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      detail: ThreadDetailView | null,
    ) => cb(detail);
    ipcRenderer.on("popover:detail", handler);
    return () => ipcRenderer.removeListener("popover:detail", handler);
  },
  onPopoverMeta: (cb: (meta: { pinnedOpen: boolean; autoCollapseOnSend: boolean }) => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      meta: { pinnedOpen: boolean; autoCollapseOnSend: boolean },
    ) => cb(meta);
    ipcRenderer.on("popover:meta", handler);
    return () => ipcRenderer.removeListener("popover:meta", handler);
  },
  sendMessage: (
    threadId: string,
    text: string,
    images?: PendingUploadImage[],
  ): Promise<void> => ipcRenderer.invoke("popover:sendMessage", { threadId, text, images }),
  respondApproval: (
    threadId: string,
    requestId: string,
    decision: ApprovalOption["decision"],
    feedback?: string,
  ): Promise<void> =>
    ipcRenderer.invoke("popover:respondApproval", {
      threadId,
      requestId,
      decision,
      feedback,
    }),
  respondUserInput: (
    threadId: string,
    requestId: string,
    answers: Record<string, unknown>,
  ): Promise<void> =>
    ipcRenderer.invoke("popover:respondUserInput", {
      threadId,
      requestId,
      answers,
    }),
  openInT3Code: (threadId: string): Promise<void> =>
    ipcRenderer.invoke("popover:openInT3Code", { threadId }),
  resolveMediaUrl: (threadId: string, rawPath: string): Promise<string | null> =>
    ipcRenderer.invoke("popover:resolveMediaUrl", { threadId, rawPath }),
  pickImages: (): Promise<PendingUploadImage[]> => ipcRenderer.invoke("popover:pickImages"),
  togglePinPopover: (): Promise<boolean> => ipcRenderer.invoke("popover:togglePin"),
  closePopover: (): void => ipcRenderer.send("popover:close"),

  getSettingsState: (): Promise<{
    origin: string;
    hasToken: boolean;
    filterMode: FilterMode;
    autoCollapseOnSend: boolean;
    connectionStatus: string;
    errorMessage?: string;
    activeSpritesheetId: string;
    spritesheets: PetResolvedSpritesheet[];
    petMakerPrompt: string;
    sampleSpritesheetUrl: string;
    petGenerationModels: PetGenerationModel[];
  }> => ipcRenderer.invoke("settings:get"),
  createPet: (request: CreatePetRequest): Promise<{
    activeSpritesheetId: string; spritesheets: PetResolvedSpritesheet[];
  }> => ipcRenderer.invoke("settings:createPet", request),
  cancelCreatePet: (): void => ipcRenderer.send("settings:cancelCreatePet"),
  onPetCreationProgress: (cb: (progress: PetCreationProgress) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: PetCreationProgress) => cb(progress);
    ipcRenderer.on("settings:petCreationProgress", handler);
    return () => ipcRenderer.removeListener("settings:petCreationProgress", handler);
  },
  saveSampleSpritesheet: (): Promise<string | null> =>
    ipcRenderer.invoke("settings:saveSampleSpritesheet"),
  uploadSpritesheet: (): Promise<{
    uploaded: PetResolvedSpritesheet;
    activeSpritesheetId: string;
    spritesheets: PetResolvedSpritesheet[];
  } | null> => ipcRenderer.invoke("settings:uploadSpritesheet"),
  updateSpritesheet: (payload: {
    sheet: PetSpritesheetConfig;
    setActive?: boolean;
  }): Promise<{
    activeSpritesheetId: string;
    spritesheets: PetResolvedSpritesheet[];
  }> => ipcRenderer.invoke("settings:updateSpritesheet", payload),
  deleteSpritesheet: (id: string): Promise<{
    activeSpritesheetId: string;
    spritesheets: PetResolvedSpritesheet[];
  }> => ipcRenderer.invoke("settings:deleteSpritesheet", { id }),
  pixelizeSpritesheet: (id: string, options: PixelizerOptions, saveCopy = false): Promise<{
    sheet: PetResolvedSpritesheet;
    spritesheets: PetResolvedSpritesheet[];
  }> => ipcRenderer.invoke("settings:pixelizeSpritesheet", { id, options, saveCopy }),
  saveSettings: (payload: {
    serverOrigin: string | null;
    token?: string;
    filterMode: FilterMode;
    autoCollapseOnSend: boolean;
    activeSpritesheetId?: string;
    editedSpritesheet?: PetSpritesheetConfig | null;
  }): Promise<void> => ipcRenderer.invoke("settings:save", payload),
  closeSettings: (): void => ipcRenderer.send("settings:close"),
};

contextBridge.exposeInMainWorld("t3pets", api);
