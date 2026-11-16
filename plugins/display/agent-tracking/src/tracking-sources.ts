// Plusieurs fournisseurs indépendants : une panne n'efface pas les autres et les ids ne se confondent jamais.
import { createHash } from "node:crypto";
import type { AgentTrackingService, AgentTrackingSnapshot } from "@floppy/contracts";
import { emptyTracking, watchTracking } from "./tracking-source.ts";

export interface TrackingSource { id: string; label: string; service: AgentTrackingService }
export function mergeTracking(values: { id: string; label: string; snapshot: AgentTrackingSnapshot }[]): AgentTrackingSnapshot {
  if (!values.length) return { ...emptyTracking(), connection: { state: "offline", coverage: "outage" }, sources: [] };
  const namespace = (source: string, id: string) => createHash("sha256").update(JSON.stringify([source, id])).digest("hex");
  const states = values.map(v => v.snapshot.connection);
  const connected = states.filter(s => s.state === "connected").length;
  const allFull = connected === states.length && states.every(s => s.coverage === "full");
  const times = states.map(s => s.lastSyncAt).filter((t): t is number => t !== undefined);
  const agents = values.flatMap(v => v.snapshot.agents.map(a => ({ ...a, id: namespace(v.id, a.id), source: v.label,
    presence: v.snapshot.connection.state === "offline" || v.snapshot.connection.state === "stale" ? "unknown" as const : a.presence })));
  return {
    at: Math.max(...values.map(v => v.snapshot.at)), agents: agents.slice(0, 400),
    events: values.flatMap(v => v.snapshot.events.map(e => ({ ...e, eventId: namespace(v.id, e.eventId), agentId: namespace(v.id, e.agentId) }))).sort((a, b) => a.at - b.at).slice(-300),
    diagnostics: values.flatMap(v => (v.snapshot.diagnostics ?? []).map(d => ({ ...d, component: d.component ?? v.id,
      agentId: d.agentId ? namespace(v.id, d.agentId) : undefined, eventId: d.eventId ? namespace(v.id, d.eventId) : undefined }))).sort((a, b) => a.at - b.at).slice(-40),
    connection: { state: connected === states.length ? "connected" : connected || states.some(s => s.state === "stale") ? "stale" : "offline",
      coverage: allFull && agents.length <= 400 ? "full" : states.every(s => s.coverage === "outage") ? "outage" : "partial",
      lastSyncAt: times.length === states.length ? Math.min(...times) : undefined },
    sources: values.map(v => ({ id: v.id, label: v.label, connection: { ...v.snapshot.connection } })),
  };
}
export function watchTrackingSources(deps: { sources(): TrackingSource[]; changed(fn: (name: string) => void): () => void; publish(value: AgentTrackingSnapshot): void }) {
  const entries = new Map<string, TrackingSource & { snapshot: AgentTrackingSnapshot; relay?: ReturnType<typeof watchTracking> }>();
  let stopped = false;
  const publish = () => { if (!stopped) deps.publish(mergeTracking([...entries.values()])); };
  const watch = () => {
    if (stopped) return;
    const next = deps.sources();
    for (const [id, entry] of entries) if (!next.some(s => s.id === id && s.service === entry.service)) { entry.relay?.stop(); entries.delete(id); }
    for (const source of next) {
      if (entries.has(source.id)) continue;
      const entry = { ...source, snapshot: emptyTracking(), relay: undefined as ReturnType<typeof watchTracking> | undefined };
      entries.set(source.id, entry);
      entry.relay = watchTracking({ service: () => source.service, changed: () => () => {}, publish: value => { entry.snapshot = value; publish(); } });
    }
    publish();
  };
  const off = deps.changed(name => { if (name === "agentTracking") watch(); });
  watch();
  return {
    async refresh(): Promise<boolean> { const all = [...entries.values()]; const results = await Promise.all(all.map(e => e.relay!.refresh())); return all.length > 0 && results.every(Boolean); },
    stop() { stopped = true; off(); for (const e of entries.values()) e.relay?.stop(); entries.clear(); },
  };
}
