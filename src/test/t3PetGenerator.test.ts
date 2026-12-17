import test from "node:test";
import assert from "node:assert/strict";
import { generatePetViaT3, listPetGenerationModels, PetImageReadPermissionError, readGeneratedPetImage, validateCreatePetRequest } from "../main/t3PetGenerator";
import type { T3RpcClient } from "../main/t3Rpc";
import type { PetCreationProgress } from "../shared/petGeneration";

const request = { instanceId: "codex-account", model: "configured-model", description: "a wizard fox", name: "Wizard Fox" };
function fakeT3(options: { unsupportedPermissions?: boolean; missingModel?: boolean; missingImage?: boolean; externalImage?: boolean; waiting?: boolean; running?: boolean; scratchUnavailable?: boolean } = {}) {
  const calls: Array<{ tag: string; payload: any }> = [];
  let handlers: any;
  let unsubscribed = false;
  let completed = !options.waiting && !options.running;
  const image = Buffer.from("generated PNG bytes");
  const client = {
    async call(tag: string, payload: any) {
      calls.push({ tag, payload });
      if (tag === "server.getConfig") return {
        providers: [{ instanceId: "codex-account", displayName: "Codex", enabled: true, installed: true, status: "ready",
          supportedRuntimeModes: options.unsupportedPermissions ? ["full-access"] : ["approval-required", "auto-accept-edits"],
          models: options.missingModel ? [] : [{ slug: "configured-model", name: "Configured Model" }] }],
        settings: { defaultRuntimeMode: "auto-accept-edits", defaultModelSelection: {
          instanceId: "codex-account", model: "configured-model", options: { effort: "medium" },
        } },
      };
      if (tag === "projects.ensureScratch") return options.scratchUnavailable ? {} : { projectId: "no-project-scratch" };
      if (tag === "orchestration.getThreadProjection") {
        return completed ? { thread: { projectId: "project-1" }, runs: [{ ordinal: 1, status: "completed" }],
          messages: [{ role: "assistant", text: "Saved PNG." }] } : {
          thread: { projectId: "project-1" }, runs: [{ ordinal: 1, status: options.waiting ? "waiting" : "running" }],
          runtimeRequests: options.waiting ? [{ status: "pending" }] : [],
          messages: [{ role: "assistant", text: "I am starting image generation." }],
        };
      }
      if (tag === "assets.createUrl") {
        if (options.missingImage) throw new Error("file not found");
        return { relativeUrl: options.externalImage ? "https://unrelated.example/image.png" : "/api/assets/generated.png?signature=test" };
      }
      return {};
    },
    subscribe(_tag: string, _payload: unknown, cb: any) { handlers = cb; return { unsubscribe() { unsubscribed = true; } }; },
  } as unknown as T3RpcClient;
  const fetchImage = (async (url: URL) => {
    assert.equal(url.origin, "http://localhost:3773");
    return new Response(image);
  }) as typeof fetch;
  return { client, calls, fetchImage, image, get unsubscribed() { return unsubscribed; },
    complete() { completed = true; handlers.onChunk([{ kind: "event" }]); } };
}

test("launches a No project chat directly from the provider catalog with no existing chat", async () => {
  const t3 = fakeT3();
  const progress: PetCreationProgress[] = [];
  const result = await generatePetViaT3(t3.client, request, "http://localhost:3773", new AbortController().signal, p => progress.push(p), t3.fetchImage);
  assert.deepEqual(result, t3.image);
  const created = t3.calls.find(c => c.tag === "orchestration.launchThread")!.payload;
  assert.ok(created.threadId);
  assert.equal(created.projectId, "no-project-scratch");
  assert.deepEqual(created.workspaceStrategy, { type: "root" });
  assert.ok(!("worktreePath" in created));
  assert.ok(!t3.calls.some(c => c.payload.type === "thread.create"));
  assert.ok(t3.calls.some(c => c.tag === "projects.ensureScratch"));
  assert.equal(created.runtimeMode, "auto-accept-edits");
  assert.deepEqual(created.modelSelection, { instanceId: "codex-account", model: "configured-model", options: { effort: "medium" } });
  const dispatched = t3.calls.find(c => c.payload.type === "message.dispatch")!.payload;
  assert.equal(dispatched.threadId, created.threadId);
  assert.match(dispatched.text, /image-generation tool already available/);
  assert.match(dispatched.text, /Do not request API keys/);
  assert.match(dispatched.text, /a wizard fox/);
  assert.match(dispatched.text, /this chat's Scratch working directory/);
  assert.match(dispatched.text, /Do not use or modify an existing project/);
  assert.ok(t3.calls.filter(c => c.tag === "orchestration.getThreadProjection").every(c => c.payload.threadId === created.threadId));
  const asset = t3.calls.find(c => c.tag === "assets.createUrl")!.payload.resource;
  assert.equal(asset.threadId, created.threadId);
  assert.equal(asset.path, `.t3pets/generated/${created.threadId}.png`);
  assert.ok(progress.some(p => p.threadId === created.threadId));
  assert.ok(t3.unsubscribed);
});

test("approval pauses generation and thread events resume it without a polling loop", async () => {
  const t3 = fakeT3({ waiting: true });
  let prompted = false;
  const result = await generatePetViaT3(t3.client, request, "http://localhost:3773", new AbortController().signal, p => {
    if (p.message.includes("approval") && !prompted) { prompted = true; setTimeout(() => t3.complete(), 5); }
  }, t3.fetchImage);
  assert.deepEqual(result, t3.image);
  assert.ok(prompted);
  assert.equal(t3.calls.filter(c => c.tag === "orchestration.getThreadProjection").length, 2);
});

test("cancellation stops only the new pet thread and unsubscribes", async () => {
  const t3 = fakeT3({ waiting: true });
  const controller = new AbortController();
  await assert.rejects(generatePetViaT3(t3.client, request, "http://localhost:3773", controller.signal, p => {
    if (p.message.includes("approval")) controller.abort();
  }, t3.fetchImage), /cancelled/);
  const created = t3.calls.find(c => c.tag === "orchestration.launchThread")!.payload;
  const stopped = t3.calls.filter(c => c.payload.type === "thread.stop");
  assert.equal(stopped.length, 1);
  assert.equal(stopped[0].payload.threadId, created.threadId);
  assert.ok(t3.unsubscribed);
});

test("interim assistant messages do not finish a run that is still generating", async () => {
  const t3 = fakeT3({ running: true });
  let completed = false;
  let scheduled = false;
  await generatePetViaT3(t3.client, request, "http://localhost:3773", new AbortController().signal, progress => {
    if (progress.message.includes("is generating") && !scheduled) {
      scheduled = true;
      setTimeout(() => { completed = true; t3.complete(); }, 5);
    }
  }, t3.fetchImage);
  assert.ok(completed);
  assert.ok(t3.unsubscribed);
});

test("unavailable models and incompatible permissions fail before creating a thread", async () => {
  for (const options of [{ unsupportedPermissions: true }, { missingModel: true }]) {
    const t3 = fakeT3(options);
    await assert.rejects(generatePetViaT3(t3.client, request, "http://localhost:3773", new AbortController().signal, () => {}, t3.fetchImage), /mode|model/i);
    assert.ok(!t3.calls.some(c => c.tag === "orchestration.launchThread"));
  }
});

test("missing generated output gives a useful error without importing an unrelated image", async () => {
  const t3 = fakeT3({ missingImage: true });
  await assert.rejects(generatePetViaT3(t3.client, request, "http://localhost:3773", new AbortController().signal, () => {}, t3.fetchImage), /saved path and file access/);
  const external = fakeT3({ externalImage: true });
  await assert.rejects(generatePetViaT3(external.client, request, "http://localhost:3773", new AbortController().signal, () => {}, external.fetchImage), /unexpected image URL/);
});

test("invalid or cancelled requests dispatch no work", async () => {
  assert.throws(() => validateCreatePetRequest({ ...request, instanceId: "" }), /Choose a connected/);
  assert.throws(() => validateCreatePetRequest({ ...request, description: " " }), /Describe your pet/);
  const t3 = fakeT3();
  const controller = new AbortController(); controller.abort();
  await assert.rejects(generatePetViaT3(t3.client, request, "http://localhost:3773", controller.signal, () => {}, t3.fetchImage), /cancelled/);
  assert.equal(t3.calls.length, 0);
});

test("an unavailable Scratch setup never falls back to an existing project", async () => {
  const t3 = fakeT3({ scratchUnavailable: true });
  await assert.rejects(generatePetViaT3(t3.client, request, "http://localhost:3773", new AbortController().signal, () => {}, t3.fetchImage), /No project chat/);
  assert.ok(!t3.calls.some(call => call.tag === "orchestration.launchThread" || call.payload.type === "message.dispatch"));
});

test("model choices come from ready providers and use model labels without chat titles", () => {
  const models = listPetGenerationModels({ providers: [
    { instanceId: "codex", displayName: "Codex", enabled: true, status: "ready", models: [{ slug: "gpt-model", name: "GPT Model" }] },
    { instanceId: "disabled", enabled: false, status: "ready", models: [{ slug: "hidden" }] },
    { instanceId: "offline", status: "error", models: [{ slug: "hidden" }] },
  ], settings: { defaultModelSelection: { instanceId: "codex", model: "gpt-model" } } });
  assert.deepEqual(models, [{ instanceId: "codex", model: "gpt-model", label: "Codex · GPT Model", preferred: true }]);
});

test("file-read scope errors preserve the finished image identity for retrieval without regenerating", async () => {
  const calls: string[] = [];
  const client = { async call(tag: string) {
    calls.push(tag);
    throw new Error("The authenticated token is missing required scope: filesystem:read.");
  } } as unknown as T3RpcClient;
  await assert.rejects(readGeneratedPetImage(client, "finished-thread", ".t3pets/generated/finished-thread.png", "http://localhost:3773", new AbortController().signal), error => {
    assert.ok(error instanceof PetImageReadPermissionError);
    assert.equal(error.threadId, "finished-thread");
    assert.equal(error.imagePath, ".t3pets/generated/finished-thread.png");
    assert.match(error.message, /filesystem:read/);
    return true;
  });
  assert.deepEqual(calls, ["assets.createUrl"]);
});
