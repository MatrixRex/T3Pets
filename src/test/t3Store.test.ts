import test from "node:test";
import assert from "node:assert/strict";
import { ATTENTION_LINGER_MS, T3Store } from "../main/t3Store";
import * as t3Rpc from "../main/t3Rpc";

function makeStore() {
  return new T3Store({
    getToken: () => "test-token",
    saveToken: () => {},
    getOriginOverride: () => "http://127.0.0.1:3773",
    filterMode: "active",
    maxBubbles: 8,
  });
}

test("filters subagents, side chats, archived/deleted threads, and sorts attention first", () => {
  const store = makeStore();
  const internal = store as unknown as {
    projects: Map<string, { id: string; title: string }>;
    threads: Map<string, Record<string, unknown>>;
    initialSnapshotLoaded: boolean;
    applyThreadUpdate: (t: Record<string, unknown>) => void;
  };

  internal.projects.set("p1", { id: "p1", title: "T3Pets" });
  internal.initialSnapshotLoaded = true;

  internal.applyThreadUpdate({
    id: "t-idle",
    projectId: "p1",
    title: "Idle Unsettled",
    status: "idle",
    updatedAt: "2026-11-26T10:00:00Z",
    settledAt: null,
  });

  internal.applyThreadUpdate({
    id: "t-running",
    projectId: "p1",
    title: "Running Task",
    status: "running",
    activeRunId: "r1",
    updatedAt: "2026-11-26T10:01:00Z",
    settledAt: null,
  });

  internal.applyThreadUpdate({
    id: "t-approval",
    projectId: "p1",
    title: "Needs Approval",
    status: "waiting",
    pendingRuntimeRequest: { id: "req1", kind: "command" },
    updatedAt: "2026-11-26T09:59:00Z",
    settledAt: null,
  });

  internal.applyThreadUpdate({
    id: "t-subagent",
    projectId: "p1",
    title: "Hidden Subagent",
    status: "running",
    lineage: { relationshipToParent: "subagent" },
    updatedAt: "2026-11-26T10:05:00Z",
  });

  internal.applyThreadUpdate({
    id: "t-sidechat",
    projectId: "p1",
    title: "Hidden Side Chat",
    status: "idle",
    lineage: { sideChat: true },
    updatedAt: "2026-11-26T10:05:00Z",
  });

  internal.applyThreadUpdate({
    id: "t-settled",
    projectId: "p1",
    title: "Old Settled",
    status: "idle",
    settledAt: "2026-11-26T08:00:00Z",
    updatedAt: "2026-11-26T08:00:00Z",
  });

  const bubbles = store.getBubbleThreads();
  assert.deepEqual(
    bubbles.map((b) => b.id),
    ["t-approval", "t-running"],
  );
  assert.equal(bubbles[0].attentionKind, "approval");
  assert.equal(bubbles[1].isLive, true);
});

test("marks new assistant replies unread and clears on openThread", () => {
  const store = makeStore();
  const events: Array<{ threadId: string; kind: string }> = [];
  store.on("attention", (ev) => events.push(ev));

  const internal = store as unknown as {
    projects: Map<string, { id: string; title: string }>;
    threads: Map<string, Record<string, unknown>>;
    initialSnapshotLoaded: boolean;
    applyThreadUpdate: (t: Record<string, unknown>) => void;
  };

  internal.projects.set("p1", { id: "p1", title: "Demo" });
  internal.initialSnapshotLoaded = true;

  internal.applyThreadUpdate({
    id: "t1",
    projectId: "p1",
    title: "Feature Chat",
    status: "running",
    latestVisibleMessage: { id: "m1", role: "user", text: "Do it" },
    updatedAt: "2026-11-26T10:00:00Z",
    settledAt: null,
  });

  internal.applyThreadUpdate({
    id: "t1",
    projectId: "p1",
    title: "Feature Chat",
    status: "idle",
    latestVisibleMessage: { id: "m2", role: "assistant", text: "Done!" },
    updatedAt: "2026-11-26T10:01:00Z",
    settledAt: null,
  });

  assert.equal(events.length, 1);
  assert.deepEqual(events[0], { threadId: "t1", kind: "reply" });
  assert.equal(store.getBubbleThreads()[0].hasUnread, true);

  store.openThread("t1");
  assert.equal(store.getBubbleThreads()[0].hasUnread, false);
});

test("omits command and file tool calls from mini-chat detail entries", () => {
  const store = makeStore();
  const internal = store as unknown as {
    projects: Map<string, { id: string; title: string }>;
    initialSnapshotLoaded: boolean;
    applyThreadUpdate: (t: Record<string, unknown>) => void;
    openThreadId: string | null;
    openProjection: Record<string, unknown> | null;
    buildDetailView: (threadId: string) => {
      entries: Array<{ kind: string; text: string }>;
      pendingApproval: { requestId: string } | null;
    } | null;
  };

  internal.projects.set("p1", { id: "p1", title: "Demo" });
  internal.initialSnapshotLoaded = true;
  internal.applyThreadUpdate({
    id: "t1",
    projectId: "p1",
    title: "Clean Chat",
    status: "waiting",
    updatedAt: "2026-11-26T10:00:00Z",
    settledAt: null,
  });

  internal.openThreadId = "t1";
  internal.openProjection = {
    runtimeRequests: [{ id: "req-1", kind: "command", status: "pending" }],
    turnItems: [
      { id: "i1", type: "user_message", text: "Fix bug" },
      { id: "i2", type: "command_execution", input: "npm test" },
      { id: "i3", type: "file_change", fileName: "src/app.ts" },
      { id: "i4", type: "assistant_message", text: "Fixed it!", streaming: false },
      { id: "i5", type: "approval_request", requestId: "req-1", requestKind: "command", prompt: "Run tests?" },
    ],
  };

  const detail = internal.buildDetailView("t1");
  assert.ok(detail);
  assert.deepEqual(
    detail.entries.map((e) => ({ kind: e.kind, text: e.text })),
    [
      { kind: "user", text: "Fix bug" },
      { kind: "assistant", text: "Fixed it!" },
    ],
  );
  assert.equal(detail.pendingApproval?.requestId, "req-1");
});

test("preserves existing bubbles when project enrichment snapshot arrives with newer sequence", () => {
  const store = makeStore();
  store.handleShellChunk([
    {
      kind: "snapshot",
      snapshot: {
        snapshotSequence: 100,
        projects: [{ id: "p1", title: "T3Pets" }],
        threads: [
          {
            id: "t1",
            projectId: "p1",
            title: "Active Thread",
            status: "running",
            updatedAt: "2026-11-26T10:00:00Z",
            settledAt: null,
          },
        ],
      },
    },
  ]);

  assert.equal(store.getBubbleThreads().length, 1);

  // T3 Code emits enrichment snapshots with resolvedRepositoryIdentityRoots,
  // empty threads[], and a newer snapshotSequence whenever git/PR state refreshes.
  store.handleShellChunk([
    {
      kind: "snapshot",
      resolvedRepositoryIdentityRoots: ["E:\\Nazmul\\00 Web\\17-T3Pets"],
      snapshot: {
        snapshotSequence: 142,
        projects: [{ id: "p1", title: "T3Pets" }],
        threads: [],
      },
    },
  ]);

  assert.equal(store.getBubbleThreads().length, 1);
  assert.equal(store.getBubbleThreads()[0].id, "t1");
});

test("dismissThread hides bubble and auto-restores when a new assistant reply arrives", () => {
  const store = makeStore();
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
            title: "Thread One",
            status: "idle",
            latestVisibleMessage: { id: "m1", role: "user", text: "hi" },
            latestRunCompletedAt: "2026-11-26T09:59:00Z",
            updatedAt: "2026-11-26T10:00:00Z",
            settledAt: null,
          },
        ],
      },
    },
  ]);

  assert.equal(store.getBubbleThreads().length, 1);
  store.dismissThread("t1");
  assert.equal(store.getBubbleThreads().length, 0);

  // New assistant reply should bring the bubble back automatically
  store.handleShellChunk([
    {
      kind: "thread.updated",
      thread: {
        id: "t1",
        projectId: "p1",
        title: "Thread One",
        status: "idle",
        latestVisibleMessage: { id: "m2", role: "assistant", text: "ready!" },
        updatedAt: "2026-11-26T10:01:00Z",
        settledAt: null,
      },
    },
  ]);

  assert.equal(store.getBubbleThreads().length, 1);
  assert.equal(store.getBubbleThreads()[0].hasUnread, true);

  store.dismissThread("t1");
  assert.equal(store.getBubbleThreads().length, 0);
  store.restoreDismissedThreads();
  assert.equal(store.getBubbleThreads().length, 1);
});

test("getDismissedThreads and restoreThread allow restoring a single closed pet", () => {
  const store = makeStore();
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
            title: "First Thread",
            status: "idle",
            updatedAt: "2026-11-26T10:00:00Z",
            settledAt: null,
          },
          {
            id: "t2",
            projectId: "p1",
            title: "Second Thread",
            status: "idle",
            updatedAt: "2026-11-26T10:02:00Z",
            settledAt: null,
          },
        ],
      },
    },
  ]);

  store.dismissThread("t1");
  store.dismissThread("t2");
  assert.equal(store.getBubbleThreads().length, 0);

  const dismissed = store.getDismissedThreads();
  assert.deepEqual(
    dismissed.map((d) => d.id),
    ["t2", "t1"],
  );

  store.restoreThread("t1");
  assert.deepEqual(
    store.getBubbleThreads().map((b) => b.id),
    ["t1"],
  );
  assert.deepEqual(
    store.getDismissedThreads().map((d) => d.id),
    ["t2"],
  );
});

test("extracts image attachments on user and assistant messages and uses cached URLs", () => {
  const store = makeStore();
  const internal = store as unknown as {
    projects: Map<string, { id: string; title: string }>;
    initialSnapshotLoaded: boolean;
    assetUrlCache: Map<string, string>;
    openThreadId: string | null;
    openProjection: Record<string, unknown> | null;
    applyThreadUpdate: (t: Record<string, unknown>) => void;
    buildDetailView: (threadId: string) => {
      entries: Array<{
        kind: string;
        text: string;
        images?: Array<{ id: string; name: string; url: string | null }>;
      }>;
    } | null;
  };

  internal.projects.set("p1", { id: "p1", title: "Demo" });
  internal.initialSnapshotLoaded = true;
  internal.applyThreadUpdate({
    id: "t1",
    projectId: "p1",
    title: "Image Chat",
    status: "idle",
    updatedAt: "2026-11-26T10:00:00Z",
    settledAt: null,
  });

  internal.assetUrlCache.set(
    "att:img-1",
    "http://127.0.0.1:3773/api/assets/abc/screenshot.png",
  );
  internal.openThreadId = "t1";
  internal.openProjection = {
    turnItems: [
      {
        id: "u1",
        type: "user_message",
        text: "",
        attachments: [
          {
            id: "img-1",
            type: "image",
            name: "screenshot.png",
            mimeType: "image/png",
            sizeBytes: 1200,
          },
        ],
      },
    ],
  };

  const detail = internal.buildDetailView("t1");
  assert.ok(detail);
  assert.equal(detail.entries.length, 1);
  assert.equal(detail.entries[0].kind, "user");
  assert.equal(detail.entries[0].images?.[0].url, "http://127.0.0.1:3773/api/assets/abc/screenshot.png");
});

test("marks thread unread when a running chat finishes even when latestVisibleMessage is null", () => {
  const store = makeStore();
  const events: Array<{ threadId: string; kind: string }> = [];
  store.on("attention", (ev) => events.push(ev));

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
            title: "Running Chat",
            status: "running",
            activeRunId: "run-1",
            latestVisibleMessage: null,
            latestRunCompletedAt: null,
            updatedAt: "2026-11-26T10:00:00Z",
            settledAt: null,
          },
        ],
      },
    },
  ]);

  assert.equal(store.getBubbleThreads()[0].isLive, true);
  assert.equal(store.getBubbleThreads()[0].hasUnread, false);

  store.handleShellChunk([
    {
      kind: "thread.updated",
      thread: {
        id: "t1",
        projectId: "p1",
        title: "Running Chat",
        status: "completed",
        activeRunId: null,
        latestVisibleMessage: null,
        latestRunCompletedAt: "2026-11-26T10:01:00Z",
        updatedAt: "2026-11-26T10:01:00Z",
        settledAt: null,
      },
    },
  ]);

  assert.equal(events.length, 1);
  assert.deepEqual(events[0], { threadId: "t1", kind: "reply" });
  const b = store.getBubbleThreads()[0];
  assert.equal(b.hasUnread, true);
  assert.equal(b.attentionKind, "reply");

  store.openThread("t1");
  assert.equal(store.getBubbleThreads()[0].hasUnread, false);
});

test("sendMessage persists image attachments before dispatching message", async () => {
  const store = makeStore();
  const calls: Array<{ tag: string; payload: Record<string, unknown> }> = [];
  (store as unknown as { client: { call: (tag: string, payload: Record<string, unknown>) => Promise<unknown> } }).client = {
    async call(tag, payload) {
      calls.push({ tag, payload });
      if (tag === "assets.persistChatAttachments") {
        return {
          attachments: [
            {
              id: "att-1",
              type: "image",
              name: "shot.png",
              mimeType: "image/png",
              sizeBytes: 12,
            },
          ],
        };
      }
      return { sequence: 1 };
    },
  };

  await store.sendMessage("t1", "", [
    {
      name: "shot.png",
      mimeType: "image/png",
      sizeBytes: 12,
      dataUrl: "data:image/png;base64,AAAA",
    },
  ]);

  assert.equal(calls.length, 2);
  assert.equal(calls[0].tag, "assets.persistChatAttachments");
  assert.equal(calls[1].tag, "orchestration.dispatchCommand");
  assert.equal((calls[1].payload.attachments as Array<{ id: string }>)[0].id, "att-1");
});

test("an old local session upgrades file-read access and retries only the finished image", async () => {
  const store = makeStore();
  const internal = store as any;
  const calls: Array<{ tag: string; fresh: boolean }> = [];
  let issued = 0;
  const image = Buffer.from("saved-pet-png");
  const makeClient = (fresh: boolean) => ({
    async call(tag: string) {
      calls.push({ tag, fresh });
      if (tag === "server.getConfig") return { providers: [{ instanceId: "codex", status: "ready", models: [{ slug: "image-model" }] }] };
      if (tag === "projects.ensureScratch") return { projectId: "scratch" };
      if (tag === "orchestration.getThreadProjection") return { thread: { projectId: "scratch" }, runs: [{ ordinal: 1, status: "completed" }] };
      if (tag === "assets.createUrl") {
        if (!fresh) throw new Error("The authenticated token is missing required scope: filesystem:read.");
        return { relativeUrl: "/api/assets/generated.png" };
      }
      return {};
    },
    subscribe() { return { unsubscribe() {} }; },
  });
  internal.client = makeClient(false);
  internal.connection = { ...store.getConnection(), origin: "http://127.0.0.1:3773", status: "connected" };
  internal.connectWithToken = async (token: string) => {
    assert.equal(token, "new-file-read-session");
    internal.client = makeClient(true);
  };
  const mutableRpc = t3Rpc as { issueLocalBearerToken: typeof t3Rpc.issueLocalBearerToken; resolveLocalOrigin: typeof t3Rpc.resolveLocalOrigin };
  const previousIssue = mutableRpc.issueLocalBearerToken;
  const previousOrigin = mutableRpc.resolveLocalOrigin;
  const previousFetch = globalThis.fetch;
  mutableRpc.issueLocalBearerToken = async () => { issued++; return "new-file-read-session"; };
  mutableRpc.resolveLocalOrigin = () => "http://127.0.0.1:3773";
  globalThis.fetch = async () => new Response(image);
  try {
    const result = await store.createPetImage({ instanceId: "codex", model: "image-model", name: "Mech", description: "a cute mech" }, new AbortController().signal, () => {});
    assert.deepEqual(result, image);
    assert.equal(issued, 1);
    assert.equal(calls.filter(call => call.tag === "orchestration.launchThread").length, 1);
    assert.deepEqual(calls.filter(call => call.tag === "assets.createUrl").map(call => call.fresh), [false, true]);
    assert.ok(calls.filter(call => call.fresh).every(call => call.tag === "assets.createUrl"));
  } finally {
    mutableRpc.issueLocalBearerToken = previousIssue;
    mutableRpc.resolveLocalOrigin = previousOrigin;
    globalThis.fetch = previousFetch;
  }
});

function makeClockStore(options: Partial<ConstructorParameters<typeof T3Store>[0]> = {}) {
  const clock = { now: 1_000_000 };
  const store = new T3Store({
    getToken: () => "test-token",
    saveToken: () => {},
    getOriginOverride: () => "http://127.0.0.1:3773",
    filterMode: "active",
    maxBubbles: 8,
    now: () => clock.now,
    ...options,
  });
  return { store, clock };
}

function shellThread(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    projectId: "p1",
    title: id,
    status: "idle",
    updatedAt: "2026-11-26T10:00:00Z",
    settledAt: null,
    ...extra,
  };
}

function snapshot(...threads: Array<Record<string, unknown>>) {
  return [{ kind: "snapshot", snapshot: { snapshotSequence: 1, projects: [], threads } }];
}

function updated(thread: Record<string, unknown>) {
  return { kind: "thread.updated", thread };
}

const ids = (store: T3Store) => store.getBubbleThreads().map((b) => b.id);
const completed = "2026-11-26T10:00:00Z";

test("active mode shows only what needs the user; other modes keep idle threads", () => {
  const { store } = makeClockStore();
  store.handleShellChunk(
    snapshot(
      shellThread("read", { latestRunCompletedAt: completed, lastVisitedAt: "2026-11-26T10:05:00Z" }),
      shellThread("idle"),
      shellThread("unread", { latestRunCompletedAt: completed }),
      shellThread("live", { status: "running" }),
      shellThread("pending", { pendingRuntimeRequest: { id: "q", kind: "user_input" } }),
      shellThread("settled", { settledAt: completed }),
    ),
  );
  assert.deepEqual(ids(store), ["pending", "unread", "live"]);
  store.setFilterMode("unsettled");
  assert.deepEqual(ids(store).sort(), ["idle", "live", "pending", "read", "unread"]);
  store.setFilterMode("all");
  assert.equal(ids(store).length, 6);
});

test("linger is recorded without reads and expiry emits state", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { store, clock } = makeClockStore();
  let states = 0;
  store.on("state", () => states++);
  const advance = (ms: number) => {
    clock.now += ms;
    t.mock.timers.tick(ms);
  };

  store.handleShellChunk(snapshot(shellThread("t1")));
  store.handleShellChunk([
    updated(shellThread("t1", { pendingRuntimeRequest: { id: "q", kind: "command" } })),
    updated(shellThread("t1")),
  ]);
  advance(ATTENTION_LINGER_MS - 1);
  assert.deepEqual(ids(store), ["t1"]);
  const before = states;
  advance(1);
  assert.equal(states, before + 1);
  assert.deepEqual(ids(store), []);
});

test("linger starts when the mini-chat closes or the open thread switches; stop clears the timer", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { store, clock } = makeClockStore();
  let states = 0;
  store.on("state", () => states++);
  store.handleShellChunk(
    snapshot(
      shellThread("a", { latestRunCompletedAt: completed }),
      shellThread("b", { latestRunCompletedAt: completed }),
    ),
  );
  store.openThread("a");
  clock.now += ATTENTION_LINGER_MS * 2;
  store.openThread("b");
  assert.deepEqual(ids(store).sort(), ["a", "b"]);
  store.closeThread();
  store.stop();
  const before = states;
  clock.now += ATTENTION_LINGER_MS;
  t.mock.timers.tick(ATTENTION_LINGER_MS);
  assert.equal(states, before);
  assert.deepEqual(ids(store), []);
});

test("dismissing hides immediately with no linger", () => {
  const { store } = makeClockStore();
  store.handleShellChunk(snapshot(shellThread("t1", { status: "running" })));
  store.dismissThread("t1");
  assert.deepEqual(ids(store), []);
  store.handleShellChunk([updated(shellThread("t1", { status: "running" }))]);
  assert.deepEqual(ids(store), []);
});

test("kept pets show in every mode, beyond maxBubbles, until dismissed", () => {
  const changes: string[][] = [];
  const { store } = makeClockStore({
    maxBubbles: 1,
    keptThreadIds: ["kept"],
    onKeptChange: (next) => changes.push(next),
  });
  store.handleShellChunk(
    snapshot(
      shellThread("kept", { settledAt: completed }),
      shellThread("live", { status: "running" }),
      shellThread("live2", { status: "running", updatedAt: "2026-11-26T09:00:00Z" }),
    ),
  );
  for (const mode of ["active", "unsettled"] as const) {
    store.setFilterMode(mode);
    assert.deepEqual(ids(store), ["live", "kept"]);
  }

  store.dismissThread("kept");
  assert.deepEqual(ids(store), ["live"]);
  assert.deepEqual(changes, [[]]);
  store.restoreThread("kept");
  store.setThreadKept("kept", true);
  assert.deepEqual(changes, [[], ["kept"]]);
});

test("subscribes to the full shell while a pet is kept so settled ones are not omitted", () => {
  const payloadFor = (keptThreadIds: string[]) => {
    const { store } = makeClockStore({ keptThreadIds });
    let payload: unknown;
    const internal = store as unknown as { client: unknown; subscribeShell: () => void };
    internal.client = {
      subscribe: (_tag: string, next: unknown) => {
        payload = next;
        return { unsubscribe() {} };
      },
    };
    internal.subscribeShell();
    return payload;
  };
  assert.deepEqual(payloadFor([]), { omitOlderSettled: true });
  assert.deepEqual(payloadFor(["t1"]), {});
});

test("replies read in the mini-chat stay read after a restart", () => {
  let markers: Record<string, string> = {};
  const first = makeClockStore({ onReadMarkersChange: (next) => (markers = next) });
  first.store.handleShellChunk(
    snapshot(shellThread("a", { latestRunCompletedAt: completed }), shellThread("b", { status: "running" })),
  );
  first.store.openThread("a");
  first.store.openThread("b");
  const later = "2026-11-26T10:30:00Z";
  first.store.handleShellChunk([updated(shellThread("b", { latestRunCompletedAt: later }))]);
  assert.deepEqual(markers, { a: completed, b: later });

  const restart = makeClockStore({ readMarkers: markers });
  restart.store.handleShellChunk(
    snapshot(
      shellThread("a", { latestRunCompletedAt: completed }),
      shellThread("b", { latestRunCompletedAt: later }),
    ),
  );
  assert.deepEqual(ids(restart.store), []);

  restart.store.handleShellChunk(snapshot(shellThread("a", { latestRunCompletedAt: later })));
  assert.equal(restart.store.getBubbleThreads()[0].hasUnread, true);
});
