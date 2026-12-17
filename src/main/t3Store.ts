import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import type {
  ApprovalOption,
  AttentionKind,
  BubbleThread,
  ConnectionState,
  FilterMode,
  PendingApproval,
  PendingUploadImage,
  PendingUserInput,
  ThreadDetailView,
  TimelineEntry,
  TimelineImage,
  UserInputQuestion,
} from "../shared/types";
import { deriveModelBrand, derivePetState } from "../shared/petSprites";
import type { CreatePetRequest, PetCreationProgress, PetGenerationModel } from "../shared/petGeneration";
import { generatePetViaT3, listPetGenerationModels, PetImageReadPermissionError, readGeneratedPetImage, type T3PetModelConfig } from "./t3PetGenerator";
import {
  fetchEnvironmentInfo,
  issueLocalBearerToken,
  resolveLocalOrigin,
  type RpcSubscription,
  T3RpcClient,
  UnauthorizedError,
} from "./t3Rpc";

interface RawProjectShell {
  id: string;
  title?: string;
  workspaceRoot?: string;
  deletedAt?: string | null;
}

interface RawThreadShell {
  id: string;
  projectId: string;
  title?: string;
  status?: string;
  activeRunId?: string | null;
  latestRunCompletedAt?: string | null;
  lastError?: string | null;
  branch?: string | null;
  modelSelection?: {
    provider?: string;
    instanceId?: string;
    model?: string;
  } | null;
  lineage?: {
    parentThreadId?: string | null;
    relationshipToParent?: string | null;
    sideChat?: boolean;
    workflowStep?: boolean;
  } | null;
  pendingRuntimeRequest?: {
    id: string;
    kind: string;
    createdAt?: string;
    blocking?: boolean;
  } | null;
  latestVisibleMessage?: {
    id: string;
    role: "user" | "assistant";
    text?: string;
    updatedAt?: string;
  } | null;
  updatedAt?: string;
  lastVisitedAt?: string | null;
  archivedAt?: string | null;
  settledAt?: string | null;
  deletedAt?: string | null;
}

interface RawThreadProjection {
  thread?: RawThreadShell;
  messages?: Array<{
    id: string;
    role: "user" | "assistant" | "system";
    text?: string;
    createdAt?: string;
    updatedAt?: string;
  }>;
  turnItems?: Array<Record<string, unknown>>;
  visibleTurnItems?: Array<{
    item?: Record<string, unknown>;
  }>;
  runtimeRequests?: Array<{
    id: string;
    kind: string;
    status: string;
  }>;
}

const LIVE_STATUSES = new Set(["preparing", "queued", "starting", "running", "waiting"]);
export const ATTENTION_LINGER_MS = 10 * 60 * 1000;

function hashHue(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  const paletteHues = [195, 222, 265, 320, 15, 38, 152, 175];
  return paletteHues[hash % paletteHues.length];
}

function makeInitials(title: string, projectTitle: string): string {
  const source = (title || projectTitle || "T3").trim();
  const words = source.split(/[\s/_-]+/).filter(Boolean);
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }
  return source.slice(0, 2).toUpperCase() || "T3";
}

function cleanSnippet(text: string | undefined, fallback: string): string {
  if (!text) return fallback;
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return fallback;
  return normalized.length > 90 ? `${normalized.slice(0, 87)}…` : normalized;
}

function isBubbleEligibleLineage(thread: RawThreadShell): boolean {
  if (thread.deletedAt) return false;
  if (thread.archivedAt) return false;
  const lineage = thread.lineage;
  if (!lineage) return true;
  if (lineage.relationshipToParent === "subagent") return false;
  if (lineage.sideChat === true) return false;
  if (lineage.workflowStep === true) return false;
  return true;
}

export class T3Store extends EventEmitter {
  private client: T3RpcClient | null = null;
  private shellSub: RpcSubscription | null = null;
  private activeThreadSub: RpcSubscription | null = null;
  private refreshThreadTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempt = 0;
  private destroyed = false;

  private projects = new Map<string, RawProjectShell>();
  private threads = new Map<string, RawThreadShell>();
  private unreadThreads = new Set<string>();
  private dismissedThreadIds = new Set<string>();
  private keptThreadIds = new Set<string>();
  private readMarkers = new Map<string, string>();
  private attentionThreadIds = new Set<string>();
  private lingerUntil = new Map<string, number>();
  private lingerTimer: NodeJS.Timeout | null = null;
  private seenMessageIds = new Map<string, string>();
  private assetUrlCache = new Map<string, string>();
  private pendingAssetResolutions = new Set<string>();
  private initialSnapshotLoaded = false;

  private openThreadId: string | null = null;
  private openProjection: RawThreadProjection | null = null;
  private filterMode: FilterMode = "active";
  private maxBubbles = 8;

  private connection: ConnectionState = {
    status: "connecting",
    origin: "http://127.0.0.1:3773",
    environmentId: null,
    label: null,
  };

  private getToken: () => string | null;
  private saveToken: (token: string | null) => void;
  private getOriginOverride: () => string | null;
  private onDismissedChange?: (ids: string[]) => void;
  private onKeptChange?: (ids: string[]) => void;
  private onReadMarkersChange?: (markers: Record<string, string>) => void;
  private now: () => number;

  constructor(options: {
    getToken: () => string | null;
    saveToken: (token: string | null) => void;
    getOriginOverride: () => string | null;
    filterMode: FilterMode;
    maxBubbles: number;
    dismissedThreadIds?: string[];
    onDismissedChange?: (ids: string[]) => void;
    keptThreadIds?: string[];
    onKeptChange?: (ids: string[]) => void;
    readMarkers?: Record<string, string>;
    onReadMarkersChange?: (markers: Record<string, string>) => void;
    now?: () => number;
  }) {
    super();
    this.getToken = options.getToken;
    this.saveToken = options.saveToken;
    this.getOriginOverride = options.getOriginOverride;
    this.filterMode = options.filterMode;
    this.maxBubbles = options.maxBubbles;
    this.dismissedThreadIds = new Set(options.dismissedThreadIds ?? []);
    this.onDismissedChange = options.onDismissedChange;
    this.keptThreadIds = new Set(options.keptThreadIds ?? []);
    this.onKeptChange = options.onKeptChange;
    this.readMarkers = new Map(Object.entries(options.readMarkers ?? {}));
    this.onReadMarkersChange = options.onReadMarkersChange;
    this.now = options.now ?? Date.now;
  }

  setThreadKept(threadId: string, kept: boolean): void {
    if (this.keptThreadIds.has(threadId) === kept) return;
    if (kept) {
      this.keptThreadIds.add(threadId);
      if (this.dismissedThreadIds.delete(threadId)) {
        this.onDismissedChange?.(Array.from(this.dismissedThreadIds));
      }
    } else {
      this.keptThreadIds.delete(threadId);
    }
    this.onKeptChange?.(Array.from(this.keptThreadIds));
    this.emitState();
  }

  dismissThread(threadId: string): void {
    if (this.keptThreadIds.delete(threadId)) {
      this.onKeptChange?.(Array.from(this.keptThreadIds));
    }
    if (this.dismissedThreadIds.has(threadId)) return;
    this.dismissedThreadIds.add(threadId);
    this.unreadThreads.delete(threadId);
    this.attentionThreadIds.delete(threadId);
    this.lingerUntil.delete(threadId);
    this.onDismissedChange?.(Array.from(this.dismissedThreadIds));
    if (this.openThreadId === threadId) {
      this.closeThread();
      return;
    }
    this.emitState();
  }

  restoreThread(threadId: string): void {
    if (!this.dismissedThreadIds.delete(threadId)) return;
    this.lingerUntil.set(threadId, this.now() + ATTENTION_LINGER_MS);
    this.onDismissedChange?.(Array.from(this.dismissedThreadIds));
    this.emitState();
  }

  restoreDismissedThreads(): void {
    if (this.dismissedThreadIds.size === 0) return;
    for (const threadId of this.dismissedThreadIds) {
      this.lingerUntil.set(threadId, this.now() + ATTENTION_LINGER_MS);
    }
    this.dismissedThreadIds.clear();
    this.onDismissedChange?.([]);
    this.emitState();
  }

  getDismissedThreads(): BubbleThread[] {
    const items: BubbleThread[] = [];
    for (const threadId of this.dismissedThreadIds) {
      const raw = this.threads.get(threadId);
      if (raw) {
        items.push(this.toBubbleThread(raw));
      }
    }
    items.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    return items;
  }

  setFilterMode(mode: FilterMode): void {
    const prev = this.filterMode;
    this.filterMode = mode;
    if ((prev === "all") !== (mode === "all") && this.client) {
      this.subscribeShell();
    }
    this.emitState();
  }

  getConnection(): ConnectionState {
    return this.connection;
  }

  async getPetGenerationModels(): Promise<PetGenerationModel[]> {
    if (!this.client || this.connection.status !== "connected") return [];
    return listPetGenerationModels(await this.client.call<T3PetModelConfig>("server.getConfig", {}));
  }

  async createPetImage(request: CreatePetRequest, signal: AbortSignal, progress: (event: PetCreationProgress) => void): Promise<Buffer> {
    if (!this.client || this.connection.status !== "connected") throw new Error("Connect T3Pets to T3 Code before creating a pet.");
    try {
      return await generatePetViaT3(this.client, request, this.connection.origin, signal, progress);
    } catch (error) {
      if (!(error instanceof PetImageReadPermissionError) || signal.aborted) throw error;
      // Upgrade an older locally issued session once. A linked/remote host must
      // grant its own access; never substitute a token from this machine.
      const origin = new URL(this.connection.origin);
      const localOrigin = new URL(resolveLocalOrigin());
      if (!["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname) || origin.origin !== localOrigin.origin) throw error;
      progress({ threadId: error.threadId, message: "Updating the local T3 session to read your generated PNG…" });
      const token = await issueLocalBearerToken();
      if (signal.aborted) throw new Error("Pet creation cancelled.");
      await this.connectWithToken(token, origin.origin);
      if (!this.client || this.connection.status !== "connected") throw error;
      if (signal.aborted) throw new Error("Pet creation cancelled.");
      // Retry only retrieval. The generation thread and its image already exist.
      return readGeneratedPetImage(this.client, error.threadId, error.imagePath, origin.origin, signal);
    }
  }

  getOpenThreadId(): string | null {
    return this.openThreadId;
  }

  async start(): Promise<void> {
    this.destroyed = false;
    await this.connectNow();
  }

  stop(): void {
    this.destroyed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.refreshThreadTimer) clearTimeout(this.refreshThreadTimer);
    this.clearLingerTimer();
    this.activeThreadSub?.unsubscribe();
    this.shellSub?.unsubscribe();
    this.client?.close();
    this.client = null;
  }

  async connectWithToken(manualToken: string, customOrigin?: string | null): Promise<void> {
    this.saveToken(manualToken.trim() || null);
    this.reconnectAttempt = 0;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.clearLingerTimer();
    this.shellSub?.unsubscribe();
    this.activeThreadSub?.unsubscribe();
    this.client?.close();
    this.client = null;
    if (customOrigin !== undefined) {
      this.connection = {
        ...this.connection,
        origin: resolveLocalOrigin(customOrigin),
      };
    }
    await this.connectNow();
  }

  private async connectNow(): Promise<void> {
    if (this.destroyed) return;
    const origin = resolveLocalOrigin(this.getOriginOverride());
    this.connection = {
      status: "connecting",
      origin,
      environmentId: this.connection.environmentId,
      label: this.connection.label,
    };
    this.emit("state");

    try {
      const env = await fetchEnvironmentInfo(origin);
      let token = this.getToken();
      if (!token) {
        try {
          token = await issueLocalBearerToken();
          this.saveToken(token);
        } catch (err) {
          this.connection = {
            status: "auth_needed",
            origin,
            environmentId: env.environmentId,
            label: env.label,
            errorMessage:
              err instanceof Error
                ? err.message
                : "Could not issue a local T3 Code session token.",
          };
          this.emit("state");
          return;
        }
      }

      let client: T3RpcClient;
      try {
        client = await T3RpcClient.connect(
          origin,
          token,
          env.orchestrationProtocolVersion,
          () => this.handleDisconnect(),
        );
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          // Saved token may have expired or been revoked; try auto-reissuing once.
          try {
            const freshToken = await issueLocalBearerToken();
            this.saveToken(freshToken);
            client = await T3RpcClient.connect(
              origin,
              freshToken,
              env.orchestrationProtocolVersion,
              () => this.handleDisconnect(),
            );
          } catch (retryErr) {
            this.saveToken(null);
            this.connection = {
              status: "auth_needed",
              origin,
              environmentId: env.environmentId,
              label: env.label,
              errorMessage:
                retryErr instanceof Error
                  ? retryErr.message
                  : "Token rejected by T3 Code.",
            };
            this.emit("state");
            return;
          }
        } else {
          throw err;
        }
      }

      this.client = client;
      this.reconnectAttempt = 0;
      this.connection = {
        status: "connected",
        origin,
        environmentId: env.environmentId,
        label: env.label,
      };
      this.subscribeShell();
      if (this.openThreadId) {
        this.subscribeActiveThread(this.openThreadId);
      }
      this.emit("state");
    } catch (err) {
      this.connection = {
        status: "offline",
        origin,
        environmentId: this.connection.environmentId,
        label: this.connection.label,
        errorMessage:
          err instanceof Error ? err.message : "T3 Code server is not reachable.",
      };
      this.emit("state");
      this.scheduleReconnect();
    }
  }

  private handleDisconnect(): void {
    if (this.destroyed) return;
    this.shellSub = null;
    this.activeThreadSub = null;
    this.client = null;
    this.assetUrlCache.clear();
    this.pendingAssetResolutions.clear();
    this.clearLingerTimer();
    this.connection = {
      ...this.connection,
      status: "offline",
      errorMessage: "Disconnected from T3 Code. Reconnecting…",
    };
    this.emit("state");
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.destroyed || this.reconnectTimer) return;
    const delayMs = Math.min(15_000, 1500 * Math.pow(1.5, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectNow();
    }, delayMs);
  }

  private subscribeShell(): void {
    if (!this.client) return;
    this.shellSub?.unsubscribe();
    this.initialSnapshotLoaded = false;

    const payload =
      this.filterMode === "all" || this.keptThreadIds.size > 0 ? {} : { omitOlderSettled: true };
    this.shellSub = this.client.subscribe(
      "orchestration.subscribeShell",
      payload,
      {
        onChunk: (values) => {
          this.handleShellChunk(values);
        },
        onError: () => {
          this.handleDisconnect();
        },
        onClose: () => {
          if (this.client) {
            this.handleDisconnect();
          }
        },
      },
    );
  }

  handleShellChunk(values: unknown[]): void {
    let changed = false;
    for (const rawItem of values) {
      if (!rawItem || typeof rawItem !== "object") continue;
      const item = rawItem as {
        kind?: string;
        snapshot?: {
          snapshotSequence?: number;
          projects?: RawProjectShell[];
          threads?: RawThreadShell[];
        };
        resolvedRepositoryIdentityRoots?: string[];
        project?: RawProjectShell;
        projectId?: string;
        thread?: RawThreadShell;
        threadId?: string;
      };

      if (item.kind === "snapshot" && item.snapshot) {
        const isAuthoritative = item.resolvedRepositoryIdentityRoots === undefined;

        if (isAuthoritative) {
          this.projects.clear();
          for (const p of item.snapshot.projects ?? []) {
            if (!p.deletedAt) this.projects.set(p.id, p);
          }
          this.threads.clear();
          for (const t of item.snapshot.threads ?? []) {
            if (isBubbleEligibleLineage(t)) {
              this.threads.set(t.id, t);
              if (t.latestVisibleMessage?.id) {
                this.seenMessageIds.set(t.id, t.latestVisibleMessage.id);
              }
              if (this.openThreadId === t.id) {
                this.markRead(t);
              } else if (
                !t.settledAt &&
                t.latestRunCompletedAt &&
                (!t.lastVisitedAt ||
                  Date.parse(t.latestRunCompletedAt) > Date.parse(t.lastVisitedAt)) &&
                !this.isMarkedRead(t)
              ) {
                this.unreadThreads.add(t.id);
              }
            }
          }
          this.initialSnapshotLoaded = true;
          changed = true;
        } else if (item.snapshot.projects?.length) {
          for (const p of item.snapshot.projects) {
            if (p.deletedAt) {
              this.projects.delete(p.id);
            } else {
              this.projects.set(p.id, p);
            }
          }
          changed = true;
        }
      } else if (item.kind === "project.updated" && item.project) {
        if (item.project.deletedAt) {
          this.projects.delete(item.project.id);
        } else {
          this.projects.set(item.project.id, item.project);
        }
        changed = true;
      } else if (item.kind === "project.removed" && item.projectId) {
        this.projects.delete(item.projectId);
        changed = true;
      } else if (item.kind === "thread.updated" && item.thread) {
        this.applyThreadUpdate(item.thread);
        changed = true;
      } else if (item.kind === "thread.removed" && item.threadId) {
        this.threads.delete(item.threadId);
        this.unreadThreads.delete(item.threadId);
        this.attentionThreadIds.delete(item.threadId);
        this.lingerUntil.delete(item.threadId);
        if (this.openThreadId === item.threadId) {
          this.closeThread();
        }
        changed = true;
      }
    }
    if (changed) {
      this.emitState();
    }
  }

  private applyThreadUpdate(thread: RawThreadShell): void {
    if (!isBubbleEligibleLineage(thread)) {
      this.threads.delete(thread.id);
      this.unreadThreads.delete(thread.id);
      this.attentionThreadIds.delete(thread.id);
      this.lingerUntil.delete(thread.id);
      return;
    }

    const previous = this.threads.get(thread.id);
    this.threads.set(thread.id, thread);

    const latestMsg = thread.latestVisibleMessage;
    const prevMsgId = this.seenMessageIds.get(thread.id);
    const isNewAssistantMessage =
      this.initialSnapshotLoaded &&
      latestMsg &&
      latestMsg.role === "assistant" &&
      latestMsg.id !== prevMsgId;

    const wasLive = previous
      ? LIVE_STATUSES.has(previous.status ?? "") || Boolean(previous.activeRunId)
      : false;
    const isNowLive =
      LIVE_STATUSES.has(thread.status ?? "") || Boolean(thread.activeRunId);
    const completedAtChanged = Boolean(
      thread.latestRunCompletedAt &&
        thread.latestRunCompletedAt !== previous?.latestRunCompletedAt,
    );
    const finishedRun =
      this.initialSnapshotLoaded &&
      ((wasLive && !isNowLive) || completedAtChanged);

    if (latestMsg?.id) {
      this.seenMessageIds.set(thread.id, latestMsg.id);
    }

    if ((isNewAssistantMessage || finishedRun) && this.openThreadId !== thread.id) {
      if (this.dismissedThreadIds.delete(thread.id)) {
        this.onDismissedChange?.(Array.from(this.dismissedThreadIds));
      }
      this.unreadThreads.add(thread.id);
      this.emit("attention", { threadId: thread.id, kind: "reply" });
    } else if (
      previous &&
      thread.lastVisitedAt &&
      thread.lastVisitedAt !== previous.lastVisitedAt &&
      (!thread.latestRunCompletedAt ||
        Date.parse(thread.lastVisitedAt) > Date.parse(thread.latestRunCompletedAt))
    ) {
      this.unreadThreads.delete(thread.id);
    }

    if (
      thread.pendingRuntimeRequest &&
      previous?.pendingRuntimeRequest?.id !== thread.pendingRuntimeRequest.id &&
      this.openThreadId !== thread.id
    ) {
      if (this.dismissedThreadIds.delete(thread.id)) {
        this.onDismissedChange?.(Array.from(this.dismissedThreadIds));
      }
      const kind =
        thread.pendingRuntimeRequest.kind === "user_input" ? "question" : "approval";
      this.emit("attention", { threadId: thread.id, kind });
    }

    if (this.openThreadId === thread.id) {
      this.markRead(thread);
      this.scheduleThreadProjectionRefresh(thread.id);
    }
    this.trackAttention(thread.id);
  }

  private isMarkedRead(thread: RawThreadShell): boolean {
    const marker = this.readMarkers.get(thread.id);
    return Boolean(
      marker &&
        thread.latestRunCompletedAt &&
        Date.parse(thread.latestRunCompletedAt) <= Date.parse(marker),
    );
  }

  private markRead(thread: RawThreadShell | undefined): void {
    if (!thread?.latestRunCompletedAt || this.isMarkedRead(thread)) return;
    this.readMarkers.set(thread.id, thread.latestRunCompletedAt);
    this.onReadMarkersChange?.(Object.fromEntries(this.readMarkers));
  }

  private needsAttention(thread: RawThreadShell): boolean {
    return (
      LIVE_STATUSES.has(thread.status ?? "") ||
      Boolean(thread.activeRunId) ||
      Boolean(thread.pendingRuntimeRequest) ||
      this.unreadThreads.has(thread.id) ||
      this.openThreadId === thread.id
    );
  }

  private trackAttention(threadId: string): void {
    const thread = this.threads.get(threadId);
    const visible = thread && !this.dismissedThreadIds.has(threadId);
    if (visible && this.needsAttention(thread)) {
      this.attentionThreadIds.add(threadId);
      this.lingerUntil.delete(threadId);
    } else if (this.attentionThreadIds.delete(threadId) && visible) {
      this.lingerUntil.set(threadId, this.now() + ATTENTION_LINGER_MS);
      this.scheduleLingerExpiry();
    }
  }

  private emitState(): void {
    for (const threadId of this.threads.keys()) {
      this.trackAttention(threadId);
    }
    this.scheduleLingerExpiry();
    this.emit("state");
  }

  private clearLingerTimer(): void {
    if (this.lingerTimer) clearTimeout(this.lingerTimer);
    this.lingerTimer = null;
  }

  private scheduleLingerExpiry(): void {
    this.clearLingerTimer();
    if (this.destroyed) return;
    const now = this.now();
    let next = Infinity;
    for (const [threadId, until] of this.lingerUntil) {
      if (until <= now) {
        this.lingerUntil.delete(threadId);
      } else {
        next = Math.min(next, until);
      }
    }
    if (next === Infinity) return;
    this.lingerTimer = setTimeout(() => {
      this.lingerTimer = null;
      this.emitState();
    }, next - now);
    this.lingerTimer.unref?.();
  }

  private toBubbleThread(thread: RawThreadShell): BubbleThread {
    const project = this.projects.get(thread.projectId);
    const projectTitle = project?.title?.trim() || "Scratch";
    const status = thread.status ?? "idle";
    const isLive = LIVE_STATUSES.has(status) || Boolean(thread.activeRunId);
    const pendingReq = thread.pendingRuntimeRequest ?? null;
    const hasUnread = this.unreadThreads.has(thread.id);

    let attentionKind: AttentionKind = null;
    if (pendingReq) {
      attentionKind = pendingReq.kind === "user_input" ? "question" : "approval";
    } else if (hasUnread) {
      attentionKind = "reply";
    }

    const latestMsg = thread.latestVisibleMessage;
    const fallbackPreview = isLive
      ? "Working…"
      : pendingReq
        ? pendingReq.kind === "user_input"
          ? "Waiting for your answer…"
          : "Waiting for approval…"
        : hasUnread
          ? "Finished — click to read"
          : status === "error" || status === "failed"
            ? thread.lastError || "Run failed"
            : status === "interrupted"
              ? "Stopped"
              : status === "completed" || thread.latestRunCompletedAt
                ? "Finished — click to open"
                : "Ready";

    return {
      id: thread.id,
      projectId: thread.projectId,
      projectTitle,
      title: thread.title?.trim() || "Untitled thread",
      initials: makeInitials(thread.title ?? "", projectTitle),
      hue: hashHue(thread.projectId || thread.id),
      status,
      isLive,
      hasUnread,
      attentionKind,
      petState: derivePetState({
        isLive,
        hasUnread,
        attentionKind,
        pendingRequestId: pendingReq?.id ?? null,
      }),
      pendingRequestId: pendingReq?.id ?? null,
      pendingRequestKind: pendingReq?.kind ?? null,
      latestMessageRole: latestMsg?.role ?? null,
      latestMessagePreview: cleanSnippet(latestMsg?.text, fallbackPreview),
      modelLabel: thread.modelSelection?.model ?? "",
      modelBrand: deriveModelBrand(thread.modelSelection),
      branch: thread.branch ?? null,
      updatedAt: thread.updatedAt ?? new Date(0).toISOString(),
      lastError: thread.lastError ?? null,
    };
  }

  getBubbleThreads(): BubbleThread[] {
    const all = Array.from(this.threads.values());
    const filtered = all.filter((thread) => {
      if (this.dismissedThreadIds.has(thread.id)) return false;
      if (this.keptThreadIds.has(thread.id)) return true;
      const isLive = LIVE_STATUSES.has(thread.status ?? "") || Boolean(thread.activeRunId);
      const hasPending = thread.pendingRuntimeRequest !== null && thread.pendingRuntimeRequest !== undefined;
      const isUnread = this.unreadThreads.has(thread.id);
      const isOpen = this.openThreadId === thread.id;

      if (this.filterMode === "all") return true;
      if (this.filterMode === "unsettled") {
        return !thread.settledAt || isLive || hasPending || isUnread || isOpen;
      }
      // "active" mode: only what needs the user, plus a short linger afterwards
      return this.needsAttention(thread) || (this.lingerUntil.get(thread.id) ?? 0) > this.now();
    });

    const bubbles = filtered.map((t) => this.toBubbleThread(t));
    bubbles.sort((a, b) => {
      const score = (item: BubbleThread) => {
        if (item.attentionKind === "approval" || item.attentionKind === "question") return 4;
        if (item.hasUnread) return 3;
        if (item.isLive) return 2;
        if (item.id === this.openThreadId) return 1;
        return 0;
      };
      const diff = score(b) - score(a);
      if (diff !== 0) return diff;
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    });

    return bubbles.filter((b, index) => index < this.maxBubbles || this.keptThreadIds.has(b.id));
  }

  openThread(threadId: string): void {
    this.unreadThreads.delete(threadId);
    this.markRead(this.threads.get(threadId));
    if (this.openThreadId === threadId) {
      this.emitState();
      return;
    }
    this.openThreadId = threadId;
    this.openProjection = null;
    this.emitState();
    this.emit("threadDetail", this.buildDetailView(threadId));
    this.subscribeActiveThread(threadId);
  }

  closeThread(): void {
    if (this.openThreadId === null) return;
    this.openThreadId = null;
    this.openProjection = null;
    this.activeThreadSub?.unsubscribe();
    this.activeThreadSub = null;
    if (this.refreshThreadTimer) {
      clearTimeout(this.refreshThreadTimer);
      this.refreshThreadTimer = null;
    }
    this.emitState();
  }

  private subscribeActiveThread(threadId: string): void {
    if (!this.client) return;
    this.activeThreadSub?.unsubscribe();
    this.activeThreadSub = this.client.subscribe(
      "orchestration.subscribeThread",
      { threadId },
      {
        onChunk: (values) => {
          for (const rawItem of values) {
            if (!rawItem || typeof rawItem !== "object") continue;
            const item = rawItem as {
              kind?: string;
              projection?: RawThreadProjection;
            };
            if (item.kind === "snapshot" && item.projection) {
              if (this.openThreadId === threadId) {
                this.openProjection = item.projection;
                this.emit("threadDetail", this.buildDetailView(threadId));
              }
            } else if (item.kind === "event") {
              if (this.openThreadId === threadId) {
                this.scheduleThreadProjectionRefresh(threadId);
              }
            }
          }
        },
        onError: () => {
          // shell stream handles connection recovery
        },
        onClose: () => {
          // ignore if closed cleanly
        },
      },
    );
  }

  private scheduleThreadProjectionRefresh(threadId: string): void {
    if (this.refreshThreadTimer || !this.client) return;
    this.refreshThreadTimer = setTimeout(async () => {
      this.refreshThreadTimer = null;
      if (!this.client || this.openThreadId !== threadId) return;
      try {
        const projection = await this.client.call<RawThreadProjection>(
          "orchestration.getThreadProjection",
          { threadId },
          10_000,
        );
        if (this.openThreadId === threadId && projection) {
          this.openProjection = projection;
          this.emit("threadDetail", this.buildDetailView(threadId));
        }
      } catch {
        // ignore transient refresh failure
      }
    }, 140);
  }

  private buildDetailView(threadId: string): ThreadDetailView | null {
    const shell = this.threads.get(threadId);
    if (!shell) return null;
    const bubbleThread = this.toBubbleThread(shell);
    const projection = this.openProjection;

    const entries: TimelineEntry[] = [];
    let pendingApproval: PendingApproval | null = null;
    let pendingUserInput: PendingUserInput | null = null;

    if (projection) {
      const pendingRequestIds = new Set(
        (projection.runtimeRequests ?? [])
          .filter((r) => r.status === "pending")
          .map((r) => r.id),
      );

      const rawItems: Array<Record<string, unknown>> =
        projection.turnItems && projection.turnItems.length > 0
          ? projection.turnItems
          : (projection.visibleTurnItems ?? [])
              .map((v) => v.item)
              .filter((v): v is Record<string, unknown> => Boolean(v));

      const unresolvedAttachments: Array<{ id: string; name?: string; mimeType?: string }> = [];
      const extractImages = (rawAttachments: unknown): TimelineImage[] => {
        if (!Array.isArray(rawAttachments)) return [];
        const imgs: TimelineImage[] = [];
        for (const raw of rawAttachments) {
          if (!raw || typeof raw !== "object") continue;
          const att = raw as { id?: string; type?: string; name?: string; mimeType?: string };
          const isImage =
            att.type === "image" ||
            (typeof att.mimeType === "string" && att.mimeType.toLowerCase().startsWith("image/"));
          if (!isImage || !att.id) continue;
          const cacheKey = `att:${att.id}`;
          const cachedUrl = this.assetUrlCache.get(cacheKey) ?? null;
          if (!cachedUrl) {
            unresolvedAttachments.push({
              id: att.id,
              name: att.name,
              mimeType: att.mimeType,
            });
          }
          imgs.push({
            id: att.id,
            name: att.name ?? "image",
            mimeType: att.mimeType,
            url: cachedUrl,
          });
        }
        return imgs;
      };

      for (const item of rawItems) {
        const type = String(item.type ?? "");
        const id = String(item.id ?? randomUUID());

        if (type === "user_message") {
          const text = String(item.text ?? "").trim();
          const images = extractImages(item.attachments);
          if (text || images.length > 0) {
            entries.push({
              id,
              kind: "user",
              text,
              ...(images.length > 0 ? { images } : {}),
            });
          }
        } else if (type === "assistant_message") {
          const text = String(item.text ?? "");
          const images = extractImages(item.attachments);
          if (text || images.length > 0 || item.streaming) {
            entries.push({
              id,
              kind: "assistant",
              text: text || (images.length > 0 ? "" : "…"),
              ...(images.length > 0 ? { images } : {}),
              streaming: Boolean(item.streaming),
            });
          }
        } else if (type === "error") {
          const failure = item.failure as { message?: string } | undefined;
          entries.push({
            id,
            kind: "error",
            text: failure?.message ?? "Agent error",
          });
        } else if (type === "system_notice") {
          entries.push({
            id,
            kind: "notice",
            text: String(item.message ?? ""),
          });
        } else if (type === "approval_request") {
          const reqId = String(item.requestId ?? "");
          if (reqId && pendingRequestIds.has(reqId)) {
            const rawOpts = Array.isArray(item.options) ? item.options : [];
            const options: ApprovalOption[] =
              rawOpts.length > 0
                ? (rawOpts as ApprovalOption[])
                : [
                    { decision: "accept", label: "Approve" },
                    { decision: "acceptForSession", label: "Approve for session" },
                    { decision: "decline", label: "Decline" },
                  ];
            pendingApproval = {
              requestId: reqId,
              requestKind: String(item.requestKind ?? "permission"),
              prompt: String(item.prompt ?? "Approval requested"),
              reason: typeof item.reason === "string" ? item.reason : undefined,
              appName: typeof item.appName === "string" ? item.appName : undefined,
              options,
            };
          }
        } else if (type === "user_input_request") {
          const reqId = String(item.requestId ?? "");
          if (reqId && pendingRequestIds.has(reqId)) {
            pendingUserInput = {
              requestId: reqId,
              questions: Array.isArray(item.questions)
                ? (item.questions as UserInputQuestion[])
                : [],
            };
          }
        }
      }

      // Fallback if turnItems were empty but projection.messages has entries
      if (entries.length === 0 && projection.messages?.length) {
        for (const msg of projection.messages) {
          if (msg.role === "user" || msg.role === "assistant") {
            entries.push({
              id: msg.id,
              kind: msg.role,
              text: msg.text ?? "",
            });
          }
        }
      }

      if (unresolvedAttachments.length > 0) {
        void this.resolveAttachmentUrls(threadId, unresolvedAttachments);
      }
    }

    // Keep the mini-chat nimble: latest 24 timeline items
    const trimmedEntries = entries.slice(-24);

    return {
      thread: bubbleThread,
      environmentId: this.connection.environmentId,
      entries: trimmedEntries,
      pendingApproval,
      pendingUserInput,
    };
  }

  private async resolveAttachmentUrls(
    threadId: string,
    attachments: Array<{ id: string; name?: string; mimeType?: string }>,
  ): Promise<void> {
    if (!this.client) return;
    let resolvedAny = false;
    for (const att of attachments) {
      const cacheKey = `att:${att.id}`;
      if (this.assetUrlCache.has(cacheKey) || this.pendingAssetResolutions.has(cacheKey)) {
        continue;
      }
      this.pendingAssetResolutions.add(cacheKey);
      try {
        const res = await this.client.call<{ relativeUrl?: string }>(
          "assets.createUrl",
          {
            resource: {
              _tag: "attachment",
              attachmentId: att.id,
              ...(att.name ? { fileName: att.name } : {}),
              ...(att.mimeType ? { mimeType: att.mimeType } : {}),
              disposition: "inline",
            },
          },
          8000,
        );
        if (res?.relativeUrl) {
          const fullUrl = new URL(res.relativeUrl, this.connection.origin).toString();
          this.assetUrlCache.set(cacheKey, fullUrl);
          resolvedAny = true;
        }
      } catch {
        // ignore transient asset URL resolution failure
      } finally {
        this.pendingAssetResolutions.delete(cacheKey);
      }
    }
    if (resolvedAny && this.openThreadId === threadId) {
      this.emit("threadDetail", this.buildDetailView(threadId));
    }
  }

  async resolveMediaUrl(threadId: string, rawPath: string): Promise<string | null> {
    const trimmed = rawPath.trim();
    if (!trimmed) return null;
    if (/^(https?:|data:image\/|file:)/i.test(trimmed)) {
      return trimmed;
    }
    if (trimmed.startsWith("/api/assets/")) {
      try {
        return new URL(trimmed, this.connection.origin).toString();
      } catch {
        return null;
      }
    }

    const cacheKey = `media:${threadId}:${trimmed}`;
    const cached = this.assetUrlCache.get(cacheKey);
    if (cached) return cached;

    if (this.client) {
      try {
        const res = await this.client.call<{ relativeUrl?: string }>(
          "assets.createUrl",
          {
            resource: {
              _tag: "media-file",
              threadId,
              path: trimmed,
            },
          },
          8000,
        );
        if (res?.relativeUrl) {
          const fullUrl = new URL(res.relativeUrl, this.connection.origin).toString();
          this.assetUrlCache.set(cacheKey, fullUrl);
          return fullUrl;
        }
      } catch {
        // fall back to checking local path on Windows
      }
    }

    if (existsSync(trimmed)) {
      const fileUrl = pathToFileURL(trimmed).toString();
      this.assetUrlCache.set(cacheKey, fileUrl);
      return fileUrl;
    }
    return null;
  }

  async sendMessage(
    threadId: string,
    text: string,
    images?: PendingUploadImage[],
  ): Promise<void> {
    if (!this.client) throw new Error("Not connected to T3 Code.");
    const trimmed = text.trim();
    const validImages = (images ?? []).filter((img) => img.dataUrl && img.sizeBytes > 0);
    if (!trimmed && validImages.length === 0) return;

    const commandId = randomUUID();
    const messageId = randomUUID();
    let attachments: unknown[] = [];

    if (validImages.length > 0) {
      const persisted = await this.client.call<{ attachments: unknown[] }>(
        "assets.persistChatAttachments",
        {
          threadId,
          messageId,
          attachments: validImages.map((img) => ({
            type: "image",
            name: img.name,
            mimeType: img.mimeType,
            sizeBytes: img.sizeBytes,
            dataUrl: img.dataUrl,
          })),
        },
        30_000,
      );
      attachments = persisted?.attachments ?? [];
    }

    await this.client.call("orchestration.dispatchCommand", {
      type: "message.dispatch",
      commandId,
      createdBy: "user",
      creationSource: "web",
      threadId,
      messageId,
      text: trimmed,
      attachments,
      dispatchMode: { type: "start_immediately" },
      deliveryIntent: "auto",
    });
  }

  async respondToApproval(
    threadId: string,
    requestId: string,
    decision: ApprovalOption["decision"],
    feedback?: string,
  ): Promise<void> {
    if (!this.client) throw new Error("Not connected to T3 Code.");
    await this.client.call("orchestration.dispatchCommand", {
      type: "runtime-request.respond",
      commandId: randomUUID(),
      threadId,
      requestId,
      decision,
      ...(feedback?.trim() ? { feedback: feedback.trim() } : {}),
    });
  }

  async respondToUserInput(
    threadId: string,
    requestId: string,
    answers: Record<string, unknown>,
  ): Promise<void> {
    if (!this.client) throw new Error("Not connected to T3 Code.");
    await this.client.call("orchestration.dispatchCommand", {
      type: "runtime-request.respond",
      commandId: randomUUID(),
      threadId,
      requestId,
      answers,
    });
  }
}
