export type FilterMode = "active" | "unsettled" | "all";

export type AttentionKind = "approval" | "question" | "reply" | null;

export type PetAnimationState = "working" | "idle" | "completed";

export type ModelBrand = "claude" | "codex" | "antigravity" | null;

export interface PetStateAnimConfig {
  row: number;
  frames: number;
  fps: number;
}

export interface PetSpritesheetConfig {
  id: string;
  name: string;
  source: "demo" | "custom";
  fileName: string;
  cols: number;
  rows: number;
  pixelArt: boolean;
  states: Record<PetAnimationState, PetStateAnimConfig>;
}

export interface PetResolvedSpritesheet extends PetSpritesheetConfig {
  imageUrl: string;
  imageWidth?: number;
  imageHeight?: number;
}

export interface BubbleThread {
  id: string;
  projectId: string;
  projectTitle: string;
  title: string;
  initials: string;
  hue: number;
  status: string;
  isLive: boolean;
  hasUnread: boolean;
  attentionKind: AttentionKind;
  petState: PetAnimationState;
  pendingRequestId: string | null;
  pendingRequestKind: string | null;
  latestMessageRole: "user" | "assistant" | null;
  latestMessagePreview: string;
  modelLabel: string;
  modelBrand: ModelBrand;
  branch: string | null;
  updatedAt: string;
  lastError: string | null;
}

export interface PendingUploadImage {
  name: string;
  mimeType: string;
  sizeBytes: number;
  dataUrl: string;
}

export interface TimelineImage {
  id: string;
  name: string;
  url: string | null;
  mimeType?: string;
}

export interface TimelineEntry {
  id: string;
  kind: "user" | "assistant" | "activity" | "error" | "notice";
  text: string;
  images?: TimelineImage[];
  streaming?: boolean;
  meta?: string;
  createdAt?: string;
}

export interface ApprovalOption {
  decision: "accept" | "acceptForSession" | "acceptAlways" | "decline" | "cancel";
  label: string;
  warning?: string;
}

export interface PendingApproval {
  requestId: string;
  requestKind: string;
  prompt: string;
  reason?: string;
  appName?: string;
  options: ApprovalOption[];
}

export interface UserInputOption {
  label: string;
  description: string;
  value?: string;
}

export interface UserInputQuestion {
  id: string;
  header: string;
  question: string;
  options: UserInputOption[];
  multiSelect?: boolean;
  allowCustomAnswer?: boolean;
  initialAnswer?: string;
  required?: boolean;
}

export interface PendingUserInput {
  requestId: string;
  questions: UserInputQuestion[];
}

export interface ThreadDetailView {
  thread: BubbleThread;
  environmentId: string | null;
  entries: TimelineEntry[];
  pendingApproval: PendingApproval | null;
  pendingUserInput: PendingUserInput | null;
}

export interface ConnectionState {
  status: "connecting" | "connected" | "auth_needed" | "offline" | "error";
  origin: string;
  environmentId: string | null;
  label: string | null;
  errorMessage?: string;
}

export interface DockStatePayload {
  connection: ConnectionState;
  threads: BubbleThread[];
  openThreadId: string | null;
  popoverSide: "left" | "right";
  pinnedOpen: boolean;
  filterMode: FilterMode;
  autoCollapseOnSend: boolean;
}

export interface TooltipPayload {
  thread: BubbleThread;
}

export interface PetWindowStatePayload {
  thread: BubbleThread;
  spritesheet: PetResolvedSpritesheet;
  modelOverlayUrl?: string;
  isOpen: boolean;
  popoverSide: "left" | "right";
  isHopping: boolean;
}

export interface AppConfig {
  serverOrigin: string | null;
  encryptedToken: string | null;
  plainToken: string | null;
  dockPosition: { x: number; y: number } | null;
  petPositions: Record<string, { x: number; y: number }>;
  activeSpritesheetId: string;
  customSpritesheets: PetSpritesheetConfig[];
  petSpritesheetByThread: Record<string, string>;
  filterMode: FilterMode;
  maxBubbles: number;
  autoCollapseOnSend: boolean;
  dismissedThreadIds: string[];
  keptThreadIds: string[];
  readMarkers: Record<string, string>;
}
