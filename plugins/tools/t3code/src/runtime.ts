// Un relevé n'est publié qu'après validation. Une panne ne devient jamais une liste vide.
import { z } from "zod";
import type { AgentTrackingRecord, AgentTrackingSnapshot } from "@floppy/contracts";
import { T, TextError, type Context } from "@floppy/core";
import { Detail, Thread, clip, parse, type T3Cli } from "./client.ts";
import type { PushThread } from "./push.ts";

export interface Observed { thread: Thread; project: string }
export function activity(thread: Thread): AgentTrackingRecord["activity"] {
  if (["preparing", "starting", "running"].includes(thread.status)) return "working";
  if (thread.status === "waiting") return "waiting";
  if (["completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(thread.status)) return "finished";
  if (["idle", "queued"].includes(thread.status)) return "idle";
  return "unknown";
}
export function outcome(thread: Thread): AgentTrackingRecord["outcome"] {
  // completed prouve la fin du tour, pas la réussite du travail demandé.
  return thread.status === "failed" ? "failure" : ["cancelled", "interrupted", "rolled_back"].includes(thread.status) ? "interruption" : "unknown";
}
export function stateText(thread: Thread, en: boolean): string {
  const labels: Record<string, [string, string]> = {
    preparing: ["prépare le tour", "preparing the run"], starting: ["démarre", "starting"], rolled_back: ["tour annulé avec retour en arrière", "run rolled back"],
    running: ["travaille", "working"], waiting: ["attend une réponse dans T3 Code", "waiting for an answer in T3 Code"],
    queued: ["en file d'attente", "queued"], completed: ["tour terminé, résultat à vérifier", "turn finished, result to verify"],
    failed: ["échec du tour", "run failed"], cancelled: ["tour annulé", "run cancelled"],
    interrupted: ["tour interrompu", "run interrupted"], idle: ["au repos", "idle"],
  };
  return (labels[thread.status] ?? ["état inconnu", "unknown state"])[en ? 1 : 0];
}
export function createRuntime(ctx: Context, cli: T3Cli, projects: { target: string; label: string }[], now: () => number,
  changed: (current: Observed, previous: Observed, key: string) => void) {
  let current = new Map<string, Observed>();
  let snapshot: AgentTrackingSnapshot = { at: now(), agents: [], events: [], connection: { state: "unknown", coverage: "unknown" } };
  let inflight: Promise<void> | undefined;
  let stopped = false, sequence = 0;
  const listeners = new Set<() => void>();
  const details = new Map<string, Detail>();
  const pushed = new WeakSet<Observed>();
  const freshest = (value: Observed): Observed => {
    const old = current.get(value.thread.threadId);
    const delta = old ? Date.parse(old.thread.updatedAt) - Date.parse(value.thread.updatedAt) : -1;
    return old && (delta > 0 || (delta === 0 && pushed.has(old))) ? old : value;
  };
  const stop = new AbortController();
  const publish = () => { for (const fn of listeners) fn(); };
  ctx.effect(() => { stopped = true; stop.abort(); listeners.clear(); });
  async function collect() {
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(30000)]);
    const incoming = new Map<string, Observed>();
    const changes: { current: Observed; previous: Observed; key: string }[] = [];
    try {
      // Le nombre de projets et chaque processus sont bornés ; pas de processus simultanés sans limite.
      for (const project of projects) {
        signal.throwIfAborted();
        const threads = parse(z.array(Thread).max(2000), await cli(["list", "--project", project.target], signal));
        if (stopped) return;
        for (const thread of threads) {
          if (thread.relationshipToParent === "subagent") continue;
          // Les pages sont lues à des instants différents ; ne pas régresser une source plus récente.
          const value = freshest({ thread, project: project.label });
          incoming.set(thread.threadId, value);
        }
      }
      const at = now();
      const agents: AgentTrackingRecord[] = [];
      // Un événement peut arriver pendant la lecture d'un autre projet.
      for (const [id, value] of incoming) incoming.set(id, freshest(value));
      for (const [id, value] of incoming) {
        const { thread, project } = value;
        const old = current.get(id);
        if (old && (old.thread.status !== thread.status || old.thread.latestRunId !== thread.latestRunId)) {
          const key = `${ctx.id}:${++sequence}`;
          snapshot.events.push({ eventId: key, agentId: id, at, kind: "transition", summary: `${clip(thread.title)} : ${stateText(thread, ctx.uiLang() === "en")}` });
          changes.push({ current: value, previous: old, key });
        }
        const detail = details.get(id);
        const fresh = detail?.thread.latestRunId === thread.latestRunId && detail.thread.updatedAt === thread.updatedAt ? detail : undefined;
        const reply = fresh?.messages.findLast(m => m.role === "assistant" && m.runId === thread.latestRunId)?.text;
        agents.push({ id, label: clip(thread.title) || "T3 Code", project, activity: activity(thread), outcome: outcome(thread),
          // Une conversation conservée ne prouve pas qu'un processus d'agent est vivant.
          presence: thread.status === "running" ? "live" : "unknown", observedAt: at, lastSeenAt: at,
          mission: clip(thread.title), declaredResult: reply ? clip(reply, 1500) : undefined,
          waitingReason: thread.status === "waiting" ? stateText(thread, ctx.uiLang() === "en") : undefined,
          progress: thread.status === "queued" ? stateText(thread, ctx.uiLang() === "en") : undefined });
      }
      current = incoming;
      for (const id of details.keys()) if (!current.has(id)) details.delete(id);
      snapshot = { at, agents, events: snapshot.events.filter(e => at - e.at < 48 * 3600000).slice(-300),
        connection: { state: "connected", coverage: "full", lastSyncAt: at } };
      publish();
      for (const change of changes) changed(change.current, change.previous, change.key);
    } catch (error) {
      if (!stopped) {
        snapshot = { ...snapshot, at: now(), agents: snapshot.agents.map(a => ({ ...a, presence: "unknown" })),
          connection: { ...snapshot.connection, state: "offline", coverage: "outage" } };
        publish();
      }
      throw error;
    }
  }
  function sync(): Promise<void> {
    if (stopped) return Promise.reject(new TextError(T("Le suivi T3 Code est arrêté.", "T3 Code tracking is stopped.")));
    return inflight ??= collect().finally(() => { inflight = undefined; });
  }
  return {
    sync,
    push(value: PushThread) {
      if (stopped) return;
      const old = current.get(value.id);
      if (!old) { void sync().catch(() => {}); return; }
      if (value.projectId !== old.thread.projectId || value.createdAt !== old.thread.createdAt || value.providerInstanceId !== old.thread.providerInstanceId || Date.parse(value.updatedAt) < Date.parse(old.thread.updatedAt)) return;
      const thread = { ...old.thread, title: value.title, latestRunId: value.latestRunId, updatedAt: value.updatedAt,
        status: value.pendingRuntimeRequest && value.pendingRuntimeRequest.blocking !== false ? "waiting" : value.activityRunStatus ?? value.status };
      const next = { ...old, thread };
      pushed.add(next);
      current.set(value.id, next);
      const at = now();
      snapshot.at = at;
      snapshot.agents = snapshot.agents.map(a => a.id === value.id ? { ...a, label: clip(thread.title), mission: clip(thread.title), activity: activity(thread), outcome: outcome(thread),
        presence: thread.status === "running" ? "live" : "unknown", observedAt: at, lastSeenAt: at, declaredResult: undefined,
        waitingReason: thread.status === "waiting" ? stateText(thread, ctx.uiLang() === "en") : undefined,
        progress: thread.status === "queued" ? stateText(thread, ctx.uiLang() === "en") : undefined } : a);
      if (thread.status !== old.thread.status || thread.latestRunId !== old.thread.latestRunId) {
        const key = `${ctx.id}:${++sequence}`;
        snapshot.events.push({ eventId: key, agentId: value.id, at, kind: "transition", summary: `${clip(thread.title)} : ${stateText(thread, ctx.uiLang() === "en")}` });
        snapshot.events = snapshot.events.filter(e => at - e.at < 48 * 3600000).slice(-300);
        changed(next, old, key);
      }
      publish();
    },
    current: () => [...current.values()],
    snapshot: (): AgentTrackingSnapshot => structuredClone(snapshot),
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    async read(id: string, signal?: AbortSignal): Promise<Detail> {
      const detail = parse(Detail, await cli(["show", id, "--messages", "6"], signal ? AbortSignal.any([signal, stop.signal]) : stop.signal));
      if (detail.thread.threadId !== id || detail.thread.projectId !== current.get(id)?.thread.projectId) throw new TextError(T("La conversation T3 Code a changé. Redemande sa fiche.", "The T3 Code thread changed. Request its details again."));
      if (!stopped) { details.set(id, detail); }
      return detail;
    },
  };
}
export type Runtime = ReturnType<typeof createRuntime>;
