import { randomUUID } from "node:crypto";
import { buildPetImagePrompt, type CreatePetRequest, type PetCreationProgress, type PetGenerationModel } from "../shared/petGeneration";
import type { T3RpcClient } from "./t3Rpc";

type PetClient = Pick<T3RpcClient, "call" | "subscribe">;
export interface T3PetModelConfig {
  providers?: Array<{
    instanceId: string; displayName?: string; enabled?: boolean; installed?: boolean; status?: string;
    supportedRuntimeModes?: string[];
    models?: Array<{ slug: string; name?: string }>;
  }>;
  settings?: {
    defaultRuntimeMode?: string;
    defaultModelSelection?: { instanceId?: string; model?: string; options?: unknown } | null;
  };
}

export function listPetGenerationModels(config: T3PetModelConfig): PetGenerationModel[] {
  const preferred = config.settings?.defaultModelSelection;
  return (config.providers ?? [])
    .filter(provider => provider.enabled !== false && provider.installed !== false && provider.status === "ready")
    .flatMap(provider => (provider.models ?? []).map(model => ({
      instanceId: provider.instanceId, model: model.slug,
      label: `${provider.displayName || provider.instanceId} · ${model.name || model.slug}`,
      preferred: preferred?.instanceId === provider.instanceId && preferred?.model === model.slug,
    })));
}
interface GenerationProjection {
  thread?: {
    projectId: string;
    status?: string;
    activeRunId?: string | null;
    latestRunCompletedAt?: string | null;
    lastError?: string | null;
    modelSelection?: { instanceId?: string; provider?: string; model?: string; options?: unknown };
    runtimeMode?: string;
    interactionMode?: string;
  };
  messages?: Array<{ role: string; text?: string }>;
  turnItems?: Array<{ type?: string; text?: string; streaming?: boolean }>;
  runtimeRequests?: Array<{ status: string }>;
  runs?: Array<{ ordinal: number; status: string }>;
}

export function validateCreatePetRequest(request: CreatePetRequest): CreatePetRequest {
  if (!request || typeof request.instanceId !== "string" || !request.instanceId.trim() ||
      typeof request.model !== "string" || !request.model.trim() || request.instanceId.length > 200 || request.model.length > 512) {
    throw new Error("Choose a connected T3 model to create your pet.");
  }
  const description = typeof request.description === "string" ? request.description.trim() : "";
  if (!description || description.length > 2000) throw new Error("Describe your pet in 1 to 2,000 characters.");
  const name = typeof request.name === "string" ? request.name.trim().slice(0, 80) : "";
  return { instanceId: request.instanceId.trim(), model: request.model.trim(), description, name: name || description.slice(0, 48) };
}

function waitForGeneration(
  client: PetClient, threadId: string, signal: AbortSignal,
  progress: (event: PetCreationProgress) => void, dispatch: () => Promise<unknown>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let dispatched = false;
    let refreshing = false;
    let refreshAgain = false;
    let refreshTimer: NodeJS.Timeout | undefined;
    let sub: ReturnType<PetClient["subscribe"]> | undefined;
    const cleanup = () => { sub?.unsubscribe(); clearTimeout(refreshTimer); signal.removeEventListener("abort", onAbort); };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true; cleanup(); error ? reject(error) : resolve();
    };
    const onAbort = () => finish(new Error("Pet creation cancelled."));
    const inspect = (projection: GenerationProjection) => {
      if (settled || !dispatched) return;
      const thread = projection.thread;
      if (!thread) return;
      if (projection.runtimeRequests?.some(request => request.status === "pending")) {
        progress({ threadId, message: "T3 needs your approval or an answer. Open the generation thread in T3 to continue." });
        return;
      }
      // Full thread projections carry run state in runs[], while shell summaries
      // carry it on thread. Do not mistake an interim assistant message for completion.
      if (projection.runs) {
        const latestRun = projection.runs.reduce<{ ordinal: number; status: string } | undefined>(
          (latest, run) => !latest || run.ordinal > latest.ordinal ? run : latest, undefined,
        );
        if (!latestRun) return;
        if (latestRun.status === "completed") { finish(); return; }
        if (["failed", "interrupted", "cancelled", "rolled_back"].includes(latestRun.status)) {
          finish(new Error("T3 image generation stopped before completing. Open the generation thread for details."));
          return;
        }
        progress({ threadId, message: "T3 is generating your pet with its connected image tools…" });
        return;
      }
      if (thread.status === "error") { finish(new Error("T3 could not finish image generation. Open the generation thread for details.")); return; }
      if (thread.activeRunId || ["preparing", "queued", "starting", "running", "waiting"].includes(thread.status ?? "")) {
        progress({ threadId, message: "T3 is generating your pet with its connected image tools…" });
        return;
      }
      const hasAssistantReply = projection.messages?.some(message => message.role === "assistant" && message.text?.trim()) ||
        projection.turnItems?.some(item => item.type === "assistant_message" && !item.streaming && item.text?.trim());
      if (thread.latestRunCompletedAt || hasAssistantReply) finish();
    };
    const refresh = async () => {
      if (settled) return;
      if (refreshing) { refreshAgain = true; return; }
      refreshing = true;
      try { inspect(await client.call<GenerationProjection>("orchestration.getThreadProjection", { threadId })); }
      catch { finish(new Error("Lost the T3 connection. Open the generation thread to check its result.")); }
      finally {
        refreshing = false;
        if (refreshAgain && !settled) { refreshAgain = false; scheduleRefresh(); }
      }
    };
    const scheduleRefresh = () => {
      if (settled || refreshTimer) return;
      refreshTimer = setTimeout(() => { refreshTimer = undefined; void refresh(); }, 100);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) { onAbort(); return; }
    try {
      sub = client.subscribe("orchestration.subscribeThread", { threadId }, {
        onChunk: values => {
          for (const value of values) {
            const item = value as { kind?: string; projection?: GenerationProjection };
            if (item?.kind === "snapshot" && item.projection) inspect(item.projection);
            else if (item?.kind === "event") scheduleRefresh();
          }
        },
        onError: () => finish(new Error("T3 stopped sending generation updates. Open the thread to check its result.")),
        onClose: () => finish(new Error("The T3 connection closed during pet creation.")),
      });
      if (settled) { sub.unsubscribe(); return; }
      void dispatch().then(() => { if (!settled) { dispatched = true; void refresh(); } }, error => finish(error));
    } catch (error) { finish(error as Error); }
  });
}

export class PetImageReadPermissionError extends Error {
  constructor(readonly threadId: string, readonly imagePath: string) {
    super("T3 generated the PNG, but this T3Pets session needs filesystem:read permission to import it. Update the T3 connection's access and retry importing the image.");
    this.name = "PetImageReadPermissionError";
  }
}

export async function readGeneratedPetImage(client: PetClient, threadId: string, path: string, origin: string, signal: AbortSignal, fetchImage: typeof fetch = fetch) {
  let resource: { relativeUrl?: string };
  try { resource = await client.call("assets.createUrl", { resource: { _tag: "media-file", threadId, path } }); }
  catch (error) {
    if (error instanceof Error && /missing required scope:\s*filesystem:read/i.test(error.message)) {
      throw new PetImageReadPermissionError(threadId, path);
    }
    throw new Error("Could not retrieve the generated PNG from T3. Open the generation thread to check its saved path and file access.");
  }
  if (!resource.relativeUrl) throw new Error("T3 returned no generated PNG. Open the generation thread for details.");
  const url = new URL(resource.relativeUrl, origin);
  if (url.origin !== new URL(origin).origin || !["http:", "https:"].includes(url.protocol)) throw new Error("T3 returned an unexpected image URL.");
  const response = await fetchImage(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]), redirect: "error" });
  if (!response.ok || !response.body) throw new Error("Could not download the generated PNG from T3. Open the generation thread to check its result.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > 24 * 1024 * 1024) { await reader.cancel(); throw new Error("The generated PNG is too large to import."); }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export async function generatePetViaT3(
  client: PetClient, input: CreatePetRequest, origin: string, signal: AbortSignal,
  progress: (event: PetCreationProgress) => void, fetchImage: typeof fetch = fetch,
): Promise<Buffer> {
  const request = validateCreatePetRequest(input);
  if (signal.aborted) throw new Error("Pet creation cancelled.");
  const config = await client.call<T3PetModelConfig>("server.getConfig", {});
  if (!listPetGenerationModels(config).some(model => model.instanceId === request.instanceId && model.model === request.model)) {
    throw new Error("This T3 model is no longer connected. Refresh the model list and choose another model.");
  }
  const provider = config.providers!.find(provider => provider.instanceId === request.instanceId)!;
  const permissionModes = ["approval-required", "auto-accept-edits", "auto", "full-access"];
  const defaultMode = config.settings?.defaultRuntimeMode ?? "approval-required";
  const ceiling = permissionModes.indexOf(defaultMode);
  const runtimeMode = permissionModes.slice(0, ceiling + 1).reverse()
    .find(mode => !provider.supportedRuntimeModes || provider.supportedRuntimeModes.includes(mode));
  if (!runtimeMode) throw new Error("This T3 model does not support your default permission mode. Check T3 settings.");
  const preferred = config.settings?.defaultModelSelection;
  const model = { instanceId: request.instanceId, model: request.model,
    ...(preferred?.instanceId === request.instanceId && preferred.model === request.model && preferred.options ? { options: preferred.options } : {}) };
  const threadId = randomUUID();
  const outputPath = `.t3pets/generated/${threadId}.png`;
  const timeout = AbortSignal.timeout(12 * 60_000);
  const combined = AbortSignal.any([signal, timeout]);
  let created = false;
  try {
    if (combined.aborted) throw new Error("Pet creation cancelled.");
    const scratch = await client.call<{ projectId: string }>("projects.ensureScratch", {});
    if (!scratch?.projectId) throw new Error("T3 could not prepare a No project chat. Check its Scratch settings.");
    if (combined.aborted) throw new Error("Pet creation cancelled.");
    // The launch service provisions a separate Scratch folder for a No project
    // chat. A raw thread.create would bypass that per-chat folder provisioning.
    await client.call("orchestration.launchThread", {
      commandId: randomUUID(), creationSource: "web",
      threadId, projectId: scratch.projectId, title: `Create Pet: ${request.name}`,
      modelSelection: model, runtimeMode, interactionMode: "default", workspaceStrategy: { type: "root" },
    });
    created = true;
    progress({ threadId, message: "Created a No project chat in T3 for your pet…" });
    if (combined.aborted) throw new Error("Pet creation cancelled.");
    await waitForGeneration(client, threadId, combined, progress, () => client.call("orchestration.dispatchCommand", {
      type: "message.dispatch", commandId: randomUUID(), createdBy: "user", creationSource: "web",
      threadId, messageId: randomUUID(), attachments: [],
      text: `${buildPetImagePrompt(request.description)}\n\nUse the image-generation tool already available in this T3 Code session (ChatGPT Images or Gemini, as supported by this setup). Use the existing T3 login and tools. Do not request API keys, make direct image-provider API calls, install image tools, or draw a substitute in SVG, Python, or code. If no image-generation tool is available, explain that and stop.\nThis is a No project chat with its own Scratch folder. Save the finished PNG at ${outputPath}, relative to this chat's Scratch working directory. Create its parent folder if needed. If the image tool saves elsewhere, copy its final PNG to this exact path. Keep all output inside this chat's Scratch folder. Do not use or modify an existing project. Do not start other agents. Your final reply must give the saved PNG path. T3Pets will clean, pixelize, import, and apply the image automatically.`,
      dispatchMode: { type: "start_immediately" }, deliveryIntent: "auto",
    }));
    progress({ threadId, message: "Importing the PNG generated by T3…" });
    return await readGeneratedPetImage(client, threadId, outputPath, origin, combined, fetchImage);
  } catch (error) {
    if (combined.aborted && created) {
      await client.call("orchestration.dispatchCommand", { type: "thread.stop", commandId: randomUUID(), threadId, reason: "Pet creation cancelled" }, 8000).catch(() => {});
    }
    if (signal.aborted) throw new Error("Pet creation cancelled.");
    if (timeout.aborted) throw new Error("T3 pet creation timed out. Open the generation thread to check its result.");
    throw error;
  }
}
