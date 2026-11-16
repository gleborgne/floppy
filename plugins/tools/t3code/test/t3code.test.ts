import { afterEach, expect, it, vi } from "vitest";
import { Kernel, definePlugin, type Context } from "@floppy/core";
import type { AgentTrackingService } from "@floppy/contracts";
import { createT3CodePlugin } from "../src/index.ts";
import { createCli, nativeCommand, type Thread } from "../src/client.ts";
import { activity, outcome } from "../src/runtime.ts";
import type { startPush } from "../src/push.ts";

const kernels: Kernel[] = [];
afterEach(async () => { for (const k of kernels.splice(0)) await k.stopAll(); });
const thread = (id = "thread-a", title = "Migration"): Thread => ({ threadId: id, projectId: "project-a", title, status: "running", latestRunId: "run-a", providerInstanceId: "codex", model: "test", createdAt: "2026-11-10T10:00:00Z", updatedAt: "2026-11-10T10:01:00Z", parentThreadId: null, relationshipToParent: null });
async function fixture(config: Record<string, unknown> = {}, language = "fr") {
  const state = { threads: [thread(), thread("thread-b", "Revue")], offline: false, invalid: false, pending: 0, archived: false, replacement: false, badReceipt: false, delivery: "queued", sends: 0, at: 1000 };
  const cli = vi.fn(async (args: string[]): Promise<unknown> => {
    if (state.offline) throw new Error("indisponible");
    if (args[0] === "list") return state.invalid ? { threads: [] } : structuredClone(state.threads);
    if (args[0] === "show") {
      const t = state.threads.find(t => t.threadId === args[1]);
      if (!t) throw new Error("absent");
      return { thread: { ...t, createdAt: state.replacement ? "2026-11-11T10:00:00Z" : t.createdAt, pendingRequestCount: state.pending, activeRunId: t.latestRunId, archived: state.archived, branch: "main", worktreePath: "/repo/contoso" }, messages: [{ role: "assistant", runId: t.latestRunId, text: "Tests terminés" }] };
    }
    if (args[0] === "send") { state.sends++; if (state.badReceipt) throw new Error("transport coupé"); return { threadId: args[1], runId: "new-run", messageId: "message-1", status: "queued", delivery: state.delivery }; }
    throw new Error("commande inattendue");
  });
  let presenter!: Context;
  let pushEvents!: Parameters<typeof startPush>[2];
  const k = new Kernel({ logger() {}, plugins: [createT3CodePlugin({ cli, now: () => state.at, push: (_ctx, _cfg, deps) => { pushEvents = deps; return { live: () => true }; } }), definePlugin({ manifest: { id: "presenter", version: "0", licence: "MIT" }, apply(ctx) { presenter = ctx; } })] });
  kernels.push(k);
  const announcements: { text: string; key?: string; importance: string }[] = [];
  k.bus.on("initiative", e => announcements.push(e));
  await k.applyConfig({ assistant: { language }, plugins: [{ id: "presenter", plugin: "presenter" }, { id: "t3code", plugin: "t3code", config: { projects: "/repo/Contoso", push: false, ...config } }] });
  const service = k.service<AgentTrackingService>("agentTracking")!;
  expect(service).toBeDefined(); await service.refresh();
  return { k, state, cli, service, announcements, presenter, pushEvents, refresh: async () => { state.at++; await service.refresh(); }, approve: (accept = true) => k.bus.on("approval.request", r => k.approvals.respond(r.id, accept, "test")) };
}
it("les événements poussés annoncent immédiatement un cycle rapide et gagnent sur une collecte ancienne", async () => {
  const f = await fixture({ push: true });
  const value = { ...f.state.threads[0]!, id: "thread-a", status: "completed", updatedAt: "2026-11-10T10:02:00Z", pendingRuntimeRequest: null };
  const calls = f.cli.mock.calls.length;
  f.pushEvents.thread(value);
  expect(f.announcements).toHaveLength(1); expect(f.cli).toHaveBeenCalledTimes(calls);
  expect(f.service.snapshot().agents[0]!.activity).toBe("finished");
  await f.refresh(); expect(f.service.snapshot().agents[0]!.activity).toBe("finished"); expect(f.announcements).toHaveLength(1);
  // Le relevé CLI peut encore exposer l'ancien statut avec la même date que le flux.
  f.state.threads[0]!.updatedAt = value.updatedAt;
  await f.refresh(); expect(f.service.snapshot().agents[0]!.activity).toBe("finished"); expect(f.announcements).toHaveLength(1);
  // Le relevé CLI peut encore exposer l'ancien statut avec la même date que le flux.
  f.state.threads[0]!.updatedAt = value.updatedAt;
  await f.refresh(); expect(f.service.snapshot().agents[0]!.activity).toBe("finished"); expect(f.announcements).toHaveLength(1);
  f.pushEvents.thread({ ...value, status: "running", latestRunId: "run-two", updatedAt: "2026-11-10T10:03:00Z" });
  f.pushEvents.thread({ ...value, latestRunId: "run-two", updatedAt: "2026-11-10T10:04:00Z" });
  expect(f.announcements).toHaveLength(2);
  f.pushEvents.thread({ ...value, projectId: "wrong-project", status: "waiting", updatedAt: "2026-11-10T10:05:00Z" });
  expect(f.announcements).toHaveLength(2);
  await f.k.stopAll(); f.pushEvents.thread({ ...value, status: "waiting", updatedAt: "2026-11-10T10:06:00Z" }); expect(f.announcements).toHaveLength(2);
});
it("liste, filtre, pagine et lit les messages sans transmettre ; suit les ordinaux par conversation", async () => {
  const f = await fixture();
  const list = await f.k.tools.call("t3code_agents", { limit: 1 }, { session: "a" });
  expect(list.raw).toMatchObject({ total: 2, nextOffset: 1, agents: [{ id: "thread-a" }] });
  f.state.threads.reverse();
  const detail = await f.k.tools.call("t3code_detail", { name: "le premier" }, { session: "a" });
  expect(detail.text).toContain("Migration"); expect(detail.text).toContain("Tests terminés");
  expect((await f.k.tools.call("t3code_detail", { name: "lui" }, { session: "b" })).status).toBe("failed");
  expect((await f.k.tools.call("t3code_agents", { filter: "finished" })).raw).toMatchObject({ total: 0 });
  expect((await f.k.tools.call("t3code_agents", { limit: 999 })).status).toBe("failed");
  expect(f.state.sends).toBe(0);
});
it("annonce une transition une seule fois ; aucune ancienne fin au démarrage ni succès inventé", async () => {
  const f = await fixture(); expect(f.announcements).toHaveLength(0);
  f.state.threads[0]!.status = "completed"; await f.refresh(); await f.refresh();
  expect(f.announcements).toHaveLength(1); expect(f.announcements[0]!.text).toContain("résultat à vérifier");
  expect(f.service.snapshot().agents[0]).toMatchObject({ activity: "finished", outcome: "unknown", presence: "unknown" });
  f.state.threads[0]!.title = "Migration achevée"; await f.refresh(); expect(f.announcements).toHaveLength(1);
  f.state.threads[0]!.status = "running"; f.state.threads[0]!.latestRunId = "run-new"; await f.refresh();
  f.state.threads[0]!.status = "waiting"; await f.refresh(); expect(f.announcements).toHaveLength(2);
  expect(f.announcements[1]!.importance).toBe("important");
});
it("annonces coupées : conserve le suivi ; une panne ne vide pas les faits et la reprise marche", async () => {
  const f = await fixture({ notifications: "none" });
  f.state.threads[0]!.status = "completed"; await f.refresh(); expect(f.announcements).toHaveLength(0);
  f.state.offline = true; await expect(f.refresh()).rejects.toThrow();
  expect(f.service.snapshot()).toMatchObject({ agents: [{ label: "Migration", presence: "unknown" }, {}], connection: { state: "offline", coverage: "outage" } });
  f.state.offline = false; f.state.invalid = true; await expect(f.refresh()).rejects.toThrow();
  expect(f.service.snapshot().agents).toHaveLength(2);
  f.state.invalid = false; await f.refresh(); expect(f.service.snapshot().connection.state).toBe("connected");
});
it("un relevé ancien ne remplace pas un état récent ; les sous-agents ne sont pas pilotés", async () => {
  const f = await fixture();
  f.state.threads[0]!.status = "completed"; f.state.threads[0]!.updatedAt = "2026-11-10T10:02:00Z"; await f.refresh();
  f.state.threads[0]!.status = "running"; f.state.threads[0]!.updatedAt = "2026-11-10T10:00:00Z";
  f.state.threads[1]!.relationshipToParent = "subagent"; await f.refresh();
  expect(f.service.snapshot().agents).toMatchObject([{ activity: "finished" }]); expect(f.announcements).toHaveLength(1);
});
it("fige la cible avant accord, transmet le texte comme un argument et distingue la mise en file", async () => {
  const f = await fixture();
  const approval: { id: string; summary: string }[] = [];
  f.k.bus.on("approval.request", r => approval.push(r));
  await f.k.tools.call("t3code_detail", { name: "Migration" });
  const message = 'Corrige "a & b" ; $(echo test)';
  const call = f.k.tools.call("t3code_send", { message });
  await vi.waitFor(() => expect(approval).toHaveLength(1)); expect(f.state.sends).toBe(0);
  expect(approval[0]!.summary).toContain("Migration");
  await f.k.tools.call("t3code_detail", { name: "Revue" });
  f.k.approvals.respond(approval[0]!.id, true, "test");
  expect(await call).toMatchObject({ status: "done", raw: { delivery: "queued", threadId: "thread-a" } });
  expect(f.cli.mock.calls.filter(([a]) => a[0] === "send")).toEqual([[["send", "thread-a", message], undefined]]);
});
it.each(["disparu", "remplacé", "permission", "archivé"])("%s pendant l'accord : ne transmet pas", async scenario => {
  const f = await fixture();
  f.k.bus.on("approval.request", r => {
    if (scenario === "disparu") f.state.threads.shift();
    if (scenario === "remplacé") f.state.replacement = true;
    if (scenario === "permission") f.state.pending = 1;
    if (scenario === "archivé") f.state.archived = true;
    f.k.approvals.respond(r.id, true, "test");
  });
  expect((await f.k.tools.call("t3code_send", { name: "Migration", message: "Continue" })).status).toBe("failed");
  expect(f.state.sends).toBe(0);
});
it("refus, ambiguïté, attente et texte invalide ne transmettent rien", async () => {
  const f = await fixture(); f.approve(false);
  expect((await f.k.tools.call("t3code_send", { name: "Migration", message: "Continue" })).status).toBe("refused");
  f.state.threads[1]!.title = "Migration";
  expect((await f.k.tools.call("t3code_send", { name: "Migration", message: "Continue" })).status).toBe("failed");
  f.state.pending = 1;
  expect((await f.k.tools.call("t3code_send", { id: "thread-a", message: "Oui" })).status).toBe("failed");
  for (const message of ["", "--help", "a\nb", "x".repeat(4001)]) expect((await f.k.tools.call("t3code_send", { id: "thread-a", message })).status).toBe("failed");
  expect(f.state.sends).toBe(0);
});
it("ne renvoie jamais après une réponse incertaine et parle anglais si demandé", async () => {
  const f = await fixture({}, "en"); f.approve(); f.state.badReceipt = true;
  const result = await f.k.tools.call("t3code_send", { name: "Migration", message: "Continue" });
  expect(result.status).toBe("unverified"); expect(result.text).toContain("No automatic retry");
  await f.refresh(); expect(f.state.sends).toBe(1);
});
it("une annonce ne donne un référent qu'après présentation dans cette conversation", async () => {
  const f = await fixture(); f.approve(); f.state.threads[0]!.status = "completed"; await f.refresh();
  expect((await f.k.tools.call("t3code_send", { message: "Continue" }, { origin: "voice", session: "v" })).status).toBe("failed");
  await f.presenter.runHook("initiative.presented", { source: "t3code", key: f.announcements[0]!.key, origin: "voice", session: "v", stage: "scheduled" }, async () => {});
  expect((await f.k.tools.call("t3code_send", { message: "Continue" }, { origin: "voice", session: "v" })).status).toBe("done");
});
it("états nouveaux explicites et inconnus conservateurs", () => {
  for (const status of ["preparing", "starting", "running"]) expect(activity({ ...thread(), status })).toBe("working");
  expect(activity({ ...thread(), status: "new-future-state" })).toBe("unknown");
  expect(outcome({ ...thread(), status: "rolled_back" })).toBe("interruption");
});
it("CLI native : arguments séparés, environnement choisi, délai et aucune commande shell", async () => {
  const exec = vi.fn(async () => ({ stdout: "[]", stderr: "", code: 0 }));
  const cli = createCli({ exec, workspace: () => "/repo/contoso" } as unknown as Context, { command: "/tools/t3", baseDir: "/data/t3" });
  await cli(["list", "--project", "/repo/contoso"]);
  expect(exec).toHaveBeenCalledWith("/tools/t3", ["thread", "list", "--project", "/repo/contoso", "--json", "--base-dir", "/data/t3"], expect.objectContaining({ timeoutMs: 20000, cwd: "/repo/contoso" }));
  expect(() => nativeCommand("/tools/t3.cmd")).toThrow(); expect(() => nativeCommand("/tools/t3.ps1")).toThrow();
});
