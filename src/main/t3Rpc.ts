import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface EnvironmentInfo {
  origin: string;
  environmentId: string | null;
  label: string | null;
  serverVersion: string | null;
  orchestrationProtocolVersion: number;
}

export interface RpcSubscription {
  unsubscribe(): void;
}

interface PendingUnary {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface ActiveStream {
  onChunk: (values: unknown[]) => void;
  onError: (error: Error) => void;
  onClose: () => void;
}

function describeEffectCause(cause: unknown): string {
  const parts: string[] = [];
  const entries = Array.isArray(cause) ? cause : [cause];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const { error, defect } = entry as { error?: unknown; defect?: unknown };
    const detail = error ?? defect;
    if (detail && typeof detail === "object") {
      const { message, _tag } = detail as { message?: string; _tag?: string };
      parts.push(message ?? _tag ?? JSON.stringify(detail));
    } else if (detail !== undefined) {
      parts.push(String(detail));
    }
  }
  return parts.join("; ") || "T3 Code rejected the request.";
}

export function resolveLocalOrigin(overrideOrigin?: string | null): string {
  if (overrideOrigin && overrideOrigin.trim()) {
    return overrideOrigin.trim().replace(/\/$/, "");
  }
  try {
    const runtimePath = join(homedir(), ".t3", "userdata", "server-runtime.json");
    const raw = readFileSync(runtimePath, "utf8");
    const parsed = JSON.parse(raw) as { origin?: string; host?: string; port?: number };
    if (parsed.origin) return parsed.origin.replace(/\/$/, "");
    if (parsed.host && parsed.port) return `http://${parsed.host}:${parsed.port}`;
  } catch {
    // fallback to default local port
  }
  return "http://127.0.0.1:3773";
}

export async function fetchEnvironmentInfo(origin: string): Promise<EnvironmentInfo> {
  const res = await fetch(`${origin}/.well-known/t3/environment`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) {
    throw new Error(`T3 server returned HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    environmentId?: string;
    label?: string;
    serverVersion?: string;
    orchestrationProtocolVersion?: number;
  };
  return {
    origin,
    environmentId: data.environmentId ?? null,
    label: data.label ?? null,
    serverVersion: data.serverVersion ?? null,
    orchestrationProtocolVersion: data.orchestrationProtocolVersion ?? 2,
  };
}

export async function issueLocalBearerToken(): Promise<string> {
  const t3Cmd = join(homedir(), ".t3", "bin", "t3.cmd");
  const t3Exe = join(homedir(), ".t3", "bin", "t3.exe");
  const args = [
    "auth",
    "session",
    "issue",
    "--scope",
    "orchestration:read",
    "--scope",
    "orchestration:operate",
    "--scope",
    "filesystem:read",
    "--ttl",
    "365d",
    "--label",
    "t3pets",
    "--token-only",
  ];

  let stdout = "";
  if (process.platform !== "win32") {
    const t3Bin = join(homedir(), ".t3", "bin", "t3");
    ({ stdout } = await execFileAsync(existsSync(t3Bin) ? t3Bin : "t3", args, {
      timeout: 10000,
    }));
  } else if (existsSync(t3Exe)) {
    ({ stdout } = await execFileAsync(t3Exe, args, {
      timeout: 10000,
      windowsHide: true,
    }));
  } else if (existsSync(t3Cmd)) {
    ({ stdout } = await execFileAsync("cmd.exe", ["/d", "/s", "/c", t3Cmd, ...args], {
      timeout: 10000,
      windowsHide: true,
    }));
  } else {
    ({ stdout } = await execFileAsync("cmd.exe", ["/d", "/s", "/c", "t3", ...args], {
      timeout: 10000,
      windowsHide: true,
    }));
  }

  const token = stdout.trim().split(/\r?\n/).pop()?.trim() ?? "";
  if (!token) {
    throw new Error("`t3 auth session issue` returned an empty token.");
  }
  return token;
}

export class UnauthorizedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnauthorizedError";
  }
}

export class T3RpcClient {
  private socket: WebSocket | null = null;
  private nextId = 1;
  private unary = new Map<string, PendingUnary>();
  private streams = new Map<string, ActiveStream>();
  private closed = false;
  private onUnexpectedClose?: (reason: string) => void;

  static async connect(
    origin: string,
    token: string,
    protocolVersion: number,
    onUnexpectedClose?: (reason: string) => void,
  ): Promise<T3RpcClient> {
    const ticketRes = await fetch(`${origin}/api/auth/websocket-ticket`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "x-t3-orchestration-protocol": String(protocolVersion),
      },
      signal: AbortSignal.timeout(8000),
    });

    if (ticketRes.status === 401 || ticketRes.status === 403) {
      throw new UnauthorizedError("T3 Code rejected the saved access token.");
    }
    if (!ticketRes.ok) {
      const body = await ticketRes.text().catch(() => "");
      throw new Error(`Failed to get WebSocket ticket (${ticketRes.status}): ${body.slice(0, 150)}`);
    }

    const { ticket } = (await ticketRes.json()) as { ticket: string };
    const wsUrl = new URL(origin);
    wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
    wsUrl.pathname = "/ws";
    wsUrl.search = new URLSearchParams({
      orchestrationProtocol: String(protocolVersion),
      wsTicket: ticket,
    }).toString();

    return new Promise<T3RpcClient>((resolve, reject) => {
      const client = new T3RpcClient(onUnexpectedClose);
      const ws = new WebSocket(wsUrl.toString());
      client.socket = ws;

      let settled = false;
      const openTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            ws.close();
          } catch {
            // ignore
          }
          reject(new Error("Timed out connecting to T3 Code WebSocket."));
        }
      }, 10000);

      ws.onopen = () => {
        if (!settled) {
          settled = true;
          clearTimeout(openTimer);
          resolve(client);
        }
      };

      ws.onmessage = (event) => {
        client.handleRawMessage(String(event.data));
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          clearTimeout(openTimer);
          reject(new Error("Could not connect to T3 Code WebSocket."));
        }
      };

      ws.onclose = () => {
        clearTimeout(openTimer);
        if (!settled) {
          settled = true;
          reject(new Error("T3 Code WebSocket closed before opening."));
          return;
        }
        client.handleSocketClosed();
      };
    });
  }

  private constructor(onUnexpectedClose?: (reason: string) => void) {
    this.onUnexpectedClose = onUnexpectedClose;
  }

  private handleRawMessage(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }

    const frames = Array.isArray(parsed) ? parsed : [parsed];
    for (const frame of frames) {
      if (!frame || typeof frame !== "object") continue;
      const msg = frame as {
        _tag?: string;
        requestId?: string;
        values?: unknown[];
        exit?: { _tag?: string; value?: unknown; cause?: unknown };
      };

      if (msg._tag === "Ping") {
        this.sendFrame({ _tag: "Pong" });
        continue;
      }

      if (msg.requestId === undefined) continue;
      const reqId = String(msg.requestId);

      if (msg._tag === "Chunk") {
        const stream = this.streams.get(reqId);
        if (stream) {
          this.sendFrame({ _tag: "Ack", requestId: reqId });
          if (Array.isArray(msg.values)) {
            stream.onChunk(msg.values);
          }
        }
        continue;
      }

      if (msg._tag === "Exit" && msg.exit) {
        const pending = this.unary.get(reqId);
        if (pending) {
          this.unary.delete(reqId);
          clearTimeout(pending.timer);
          if (msg.exit._tag === "Success") {
            pending.resolve(msg.exit.value);
          } else {
            pending.reject(new Error(describeEffectCause(msg.exit.cause)));
          }
          continue;
        }

        const stream = this.streams.get(reqId);
        if (stream) {
          this.streams.delete(reqId);
          if (msg.exit._tag === "Failure") {
            stream.onError(new Error(describeEffectCause(msg.exit.cause)));
          } else {
            stream.onClose();
          }
        }
      }
    }
  }

  private sendFrame(frame: unknown): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify(frame));
  }

  private handleSocketClosed(): void {
    const wasManual = this.closed;
    this.closed = true;

    for (const pending of this.unary.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Connection to T3 Code closed."));
    }
    this.unary.clear();

    for (const stream of this.streams.values()) {
      stream.onClose();
    }
    this.streams.clear();

    if (!wasManual) {
      this.onUnexpectedClose?.("WebSocket disconnected");
    }
  }

  call<T>(tag: string, payload: unknown, timeoutMs = 30_000): Promise<T> {
    if (this.closed || !this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("Not connected to T3 Code."));
    }
    const id = String(this.nextId++);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.unary.delete(id);
        reject(new Error(`Request ${tag} timed out.`));
      }, timeoutMs);
      this.unary.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
      this.sendFrame({
        _tag: "Request",
        id,
        tag,
        payload,
        headers: [],
      });
    });
  }

  subscribe(
    tag: string,
    payload: unknown,
    handlers: ActiveStream,
  ): RpcSubscription {
    const id = String(this.nextId++);
    this.streams.set(id, handlers);
    this.sendFrame({
      _tag: "Request",
      id,
      tag,
      payload,
      headers: [],
    });

    return {
      unsubscribe: () => {
        if (this.streams.delete(id)) {
          this.sendFrame({
            _tag: "Interrupt",
            requestId: id,
          });
        }
      },
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.socket?.close();
    } catch {
      // ignore
    }
  }
}
