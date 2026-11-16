// Flux RPC de l'interface T3 Code, protocole orchestration 2 (vérifié dans les contrats amont).
// Le jeton de lecture, valable dix minutes, reste en mémoire. Aucun plugin n'est installé côté T3 Code.
import WebSocket from "ws";
import { z } from "zod";
import { T, TextError, type Context } from "@floppy/core";
import { identifier, nativeCommand } from "./client.ts";

export const PushThread = z.object({
  id: identifier, projectId: identifier, title: z.string().max(10000), status: z.string().max(80),
  latestRunId: identifier.nullable(), providerInstanceId: identifier,
  createdAt: z.string().refine(s => Number.isFinite(Date.parse(s))), updatedAt: z.string().refine(s => Number.isFinite(Date.parse(s))),
  activityRunStatus: z.string().nullable().optional(),
  pendingRuntimeRequest: z.object({ blocking: z.boolean().optional() }).nullable(),
});
export type PushThread = z.infer<typeof PushThread>;
export function socketUrl(address: string): string {
  let url: URL;
  try { url = new URL(address); } catch { throw new TextError(T("Adresse T3 Code invalide.", "Invalid T3 Code address.")); }
  if (!["http:", "https:"].includes(url.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new TextError(T("Le flux T3 Code utilise l'adresse locale du serveur, sans chemin ni identifiants.", "The T3 Code stream uses the local server address, without a path or credentials."));
  }
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/ws"; url.searchParams.set("orchestrationProtocol", "2");
  return url.toString();
}
/** Un instantané initialise seulement le curseur : les anciennes fins ne sont pas des notifications. */
export function pushDecoder(onThread: (thread: PushThread) => void, onReset: () => void) {
  let sequence = -1;
  return (value: unknown) => {
    const event = z.object({ kind: z.string(), sequence: z.number().int().nonnegative().optional() }).passthrough().parse(value);
    if (event.kind === "snapshot") {
      const snapshot = z.object({ snapshotSequence: z.number().int().nonnegative() }).parse(event.snapshot);
      sequence = snapshot.snapshotSequence; onReset(); return;
    }
    if (event.kind === "synchronized") return;
    if (event.kind === "snapshot-required") throw new Error("t3.push.resync");
    if (sequence < 0 || event.sequence === undefined) throw new Error("t3.push.protocol");
    if (event.sequence <= sequence) return;
    sequence = event.sequence;
    if (event.kind === "thread.updated" && event.location === "active") onThread(PushThread.parse(event.thread));
    else if (["thread.removed", "project.removed", "project.updated"].includes(event.kind) || event.location === "archive") onReset();
  };
}
export interface SocketLike {
  readyState: number;
  on(name: string, fn: (...args: any[]) => void): unknown;
  send(data: string): void;
  terminate(): void;
}
export function startPush(ctx: Context, cfg: { command: string; baseDir: string; serverUrl: string }, deps: {
  thread(value: PushThread): void; reset(): void; status(live: boolean): void;
  socket?: (url: string, token: string) => SocketLike;
  now?: () => number;
}) {
  const url = socketUrl(cfg.serverUrl);
  const now = deps.now ?? Date.now;
  const open = deps.socket ?? ((address, token) => new WebSocket(address, { headers: { Authorization: `Bearer ${token}` }, handshakeTimeout: 10000, maxPayload: 8 * 1024 * 1024 }));
  let socket: SocketLike | undefined, connecting = false, stopped = false, nextAttempt = 0, receivedAt = 0, openedAt = 0;
  let live = false;
  const status = (value: boolean) => { if (value !== live) { live = value; deps.status(value); } };
  const close = () => { const old = socket; socket = undefined; old?.terminate(); status(false); };
  const failed = () => { close(); nextAttempt = now() + 30000; };
  const stop = new AbortController();
  ctx.effect(() => { stopped = true; stop.abort(); close(); });
  async function connect() {
    if (stopped || connecting || socket || now() < nextAttempt) return;
    connecting = true;
    try {
      const result = await ctx.exec(nativeCommand(cfg.command), ["auth", "session", "issue", "--scope", "orchestration:read", "--ttl", "10m", "--label", "Floppy notifications", "--json", ...(cfg.baseDir ? ["--base-dir", cfg.baseDir] : [])],
        { timeoutMs: 20000, maxBuffer: 16384, allowFailure: true, signal: stop.signal });
      if (stopped) return;
      if (result.code !== 0) throw new Error("t3.push.auth");
      const session = z.object({ token: z.string().min(1).max(12000).regex(/^[^\r\n]+$/), scopes: z.array(z.literal("orchestration:read")).length(1) }).parse(JSON.parse(result.stdout));
      const current = open(url, session.token); socket = current; receivedAt = openedAt = now();
      const decode = pushDecoder(deps.thread, () => { status(true); deps.reset(); });
      current.on("open", () => { if (socket === current && !stopped) current.send(JSON.stringify({ _tag: "Request", id: "1", tag: "orchestration.subscribeShell", payload: {}, headers: [] })); });
      current.on("message", (raw: Buffer | string) => {
        if (socket !== current || stopped) return;
        try {
          const text = raw.toString(); if (text.length > 8 * 1024 * 1024) throw new Error("t3.push.large");
          const parsed: unknown = JSON.parse(text);
          const messages = Array.isArray(parsed) ? parsed : [parsed];
          if (messages.length > 1000) throw new Error("t3.push.large");
          receivedAt = now();
          for (const value of messages) {
            const message = z.object({ _tag: z.string(), requestId: z.union([z.string(), z.number()]).optional(), values: z.array(z.unknown()).max(1000).optional() }).parse(value);
            if (message._tag === "Pong") continue;
            if (message._tag !== "Chunk" || String(message.requestId) !== "1" || !message.values) throw new Error("t3.push.protocol");
            for (const event of message.values) decode(event);
            current.send(JSON.stringify({ _tag: "Ack", requestId: "1" }));
          }
        } catch { failed(); }
      });
      current.on("error", () => { if (socket === current) failed(); });
      current.on("close", () => { if (socket === current) failed(); });
    } catch { if (!stopped) failed(); }
    finally { connecting = false; }
  }
  ctx.interval(() => {
    if (stopped) return;
    if (socket && (now() - receivedAt > 20000 || now() - openedAt > 5 * 60000)) close();
    if (!socket) { void connect(); return; }
    if (socket.readyState === 1) { try { socket.send(JSON.stringify({ _tag: "Ping" })); } catch { failed(); } }
  }, 5000);
  void connect();
  return { live: () => live };
}
