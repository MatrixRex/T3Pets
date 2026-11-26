import test from "node:test";
import assert from "node:assert/strict";
import { T3Store } from "../main/t3Store";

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
    ["t-approval", "t-running", "t-idle"],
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
