import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import type { Context } from "@floppy/core";
import { pushDecoder, socketUrl, startPush } from "../src/push.ts";

const thread = { id: "thread-a", projectId: "project-a", title: "Migration", status: "running", latestRunId: "run-a", providerInstanceId: "codex", createdAt: "2026-11-10T10:00:00Z", updatedAt: "2026-11-10T10:01:00Z", pendingRuntimeRequest: null };
it("initialise sans annoncer l'historique, déduplique les séquences et refuse les données invalides", () => {
  const event = vi.fn(), reset = vi.fn(), decode = pushDecoder(event, reset);
  expect(() => decode({ kind: "thread.updated", sequence: 1, location: "active", thread })).toThrow();
  decode({ kind: "snapshot", snapshot: { snapshotSequence: 5, threads: [thread] } });
  expect(reset).toHaveBeenCalledOnce(); expect(event).not.toHaveBeenCalled();
  decode({ kind: "thread.updated", sequence: 6, location: "active", thread });
  decode({ kind: "thread.updated", sequence: 6, location: "active", thread });
  decode({ kind: "thread.updated", sequence: 4, location: "active", thread });
  expect(event).toHaveBeenCalledOnce();
  decode({ kind: "thread.removed", sequence: 7, threadId: thread.id }); expect(reset).toHaveBeenCalledTimes(2);
  expect(() => decode({ kind: "thread.updated", sequence: 8, location: "active", thread: { ...thread, id: "--help" } })).toThrow();
  expect(() => decode({ kind: "snapshot-required" })).toThrow();
});
it("le jeton n'est envoyé qu'à un serveur local, dans un en-tête et jamais dans l'URL", () => {
  expect(socketUrl("http://127.0.0.1:3773")).toBe("ws://127.0.0.1:3773/ws?orchestrationProtocol=2");
  for (const url of ["https://contoso.example", "file:///tmp/t3", "http://user:pass@localhost:3773", "http://localhost:3773/?token=x", "http://localhost:3773/mcp"]) expect(() => socketUrl(url)).toThrow();
});
it("s'abonne, acquitte et se reconnecte après une panne ; ferme le flux à l'arrêt", async () => {
  let tick = () => {}, dispose = () => {}, now = 1000;
  const exec = vi.fn(async (_command: string, _args: string[], _options: unknown) => ({ code: 0, stdout: JSON.stringify({ token: "test-private-token", scopes: ["orchestration:read"] }), stderr: "" }));
  const ctx = { exec, interval(fn: () => void) { tick = fn; }, effect(fn: () => void) { dispose = fn; } } as unknown as Context;
  const sockets: (EventEmitter & { readyState: number; send: ReturnType<typeof vi.fn>; terminate: ReturnType<typeof vi.fn> })[] = [];
  const socket = vi.fn((_url: string, _token: string) => { const s = Object.assign(new EventEmitter(), { readyState: 1, send: vi.fn(), terminate: vi.fn() }); sockets.push(s); return s; });
  const status = vi.fn(), onThread = vi.fn(), reset = vi.fn();
  const push = startPush(ctx, { command: "/tools/t3", baseDir: "/data/t3", serverUrl: "http://localhost:3773" }, { socket, now: () => now, thread: onThread, reset, status });
  await vi.waitFor(() => expect(sockets).toHaveLength(1));
  expect(exec.mock.calls[0]![1]).toEqual(["auth", "session", "issue", "--scope", "orchestration:read", "--ttl", "10m", "--label", "Floppy notifications", "--json", "--base-dir", "/data/t3"]);
  expect(socket.mock.calls[0]![0]).not.toContain("token"); expect(socket.mock.calls[0]![1]).toBe("test-private-token");
  const s = sockets[0]!; s.emit("open");
  expect(JSON.parse(s.send.mock.calls[0]![0])).toEqual({ _tag: "Request", id: "1", tag: "orchestration.subscribeShell", payload: {}, headers: [] });
  const chunk = (values: unknown[]) => s.emit("message", Buffer.from(JSON.stringify({ _tag: "Chunk", requestId: "1", values })));
  chunk([{ kind: "snapshot", snapshot: { snapshotSequence: 0 } }, { kind: "thread.updated", sequence: 1, location: "active", thread }]);
  expect(push.live()).toBe(true); expect(onThread).toHaveBeenCalledOnce();
  expect(JSON.parse(s.send.mock.lastCall![0])).toEqual({ _tag: "Ack", requestId: "1" });
  s.emit("message", "invalid"); expect(push.live()).toBe(false); expect(s.terminate).toHaveBeenCalledOnce();
  tick(); expect(sockets).toHaveLength(1);
  now += 30001; tick(); await vi.waitFor(() => expect(sockets).toHaveLength(2));
  dispose(); expect(sockets[1]!.terminate).toHaveBeenCalledOnce(); tick(); expect(sockets).toHaveLength(2);
});
it("un échec d'authentification garde le secours sans ouvrir de socket ni révéler la sortie", async () => {
  let dispose = () => {};
  const socket = vi.fn();
  const ctx = { exec: async () => ({ code: 1, stdout: "secret", stderr: "secret" }), effect(fn: () => void) { dispose = fn; }, interval() {} } as unknown as Context;
  const push = startPush(ctx, { command: "/tools/t3", baseDir: "", serverUrl: "http://localhost:3773" }, { socket, thread() {}, reset() {}, status() {} });
  await Promise.resolve(); await Promise.resolve(); expect(socket).not.toHaveBeenCalled(); expect(push.live()).toBe(false); dispose();
});
