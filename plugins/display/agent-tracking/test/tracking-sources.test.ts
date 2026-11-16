import { expect, it, vi } from "vitest";
import type { AgentTrackingService, AgentTrackingSnapshot } from "@floppy/contracts";
import { mergeTracking, watchTrackingSources, type TrackingSource } from "../src/tracking-sources.ts";

function provider(id: string) {
  const snapshot: AgentTrackingSnapshot = { at: 10, agents: [{ id: "same-id", label: "Migration", project: "Contoso", activity: "working", outcome: "unknown", presence: "live", observedAt: 10, lastSeenAt: 10 }],
    events: [{ eventId: "same-event", agentId: "same-id", at: 10, kind: "transition" }], connection: { state: "connected", coverage: "full", lastSyncAt: 10 } };
  let notify = () => {};
  const off = vi.fn();
  const service: AgentTrackingService = { snapshot: () => snapshot, subscribe(fn) { notify = fn; return off; }, refresh: vi.fn(async () => {}) };
  return { id, label: id, service, snapshot, off, notify: () => notify() };
}
it("réunit les sources, distingue leurs identifiants et garde l'état de connexion de chacune", () => {
  const a = provider("Orca"), b = provider("T3 Code");
  const result = mergeTracking([a, b]);
  expect(result.agents.map(a => a.source)).toEqual(["Orca", "T3 Code"]);
  expect(new Set(result.agents.map(a => a.id)).size).toBe(2);
  expect(result.events.map(e => e.agentId)).toEqual(result.agents.map(a => a.id));
  expect(new Set(result.events.map(e => e.eventId)).size).toBe(2);
  expect(result.connection).toMatchObject({ state: "connected", coverage: "full" });
  b.snapshot.connection = { state: "offline", coverage: "outage", lastSyncAt: 5 };
  const partial = mergeTracking([a, b]);
  expect(partial.agents).toHaveLength(2); expect(partial.agents[1]!.presence).toBe("unknown");
  expect(partial.sources).toMatchObject([{ label: "Orca", connection: { state: "connected" } }, { label: "T3 Code", connection: { state: "offline" } }]);
  expect(partial.connection).toMatchObject({ state: "stale", coverage: "partial", lastSyncAt: 5 });
  expect(mergeTracking([b, a]).agents[1]!.id).toBe(result.agents[0]!.id);
});
it("actualise toutes les sources, conserve les autres après panne et ferme chaque abonnement", async () => {
  const a = provider("Orca"), b = provider("T3 Code"); let sources: TrackingSource[] = [a, b];
  let changed!: (name: string) => void;
  const publish = vi.fn(), unwatch = vi.fn();
  const relay = watchTrackingSources({ sources: () => sources, changed(fn) { changed = fn; return unwatch; }, publish });
  expect(publish.mock.lastCall![0].agents).toHaveLength(2);
  b.service.refresh = vi.fn(async () => { throw new Error("panne"); });
  expect(await relay.refresh()).toBe(false);
  expect(a.service.refresh).toHaveBeenCalledOnce(); expect(b.service.refresh).toHaveBeenCalledOnce();
  expect(publish.mock.lastCall![0].agents).toHaveLength(2);
  sources = [b]; changed("agentTracking"); expect(a.off).toHaveBeenCalledOnce();
  const n = publish.mock.calls.length; a.notify(); expect(publish).toHaveBeenCalledTimes(n);
  const replacement = provider("T3 Code"); sources = [replacement]; changed("agentTracking"); expect(b.off).toHaveBeenCalledOnce();
  relay.stop(); replacement.notify(); expect(replacement.off).toHaveBeenCalledOnce(); expect(unwatch).toHaveBeenCalledOnce();
});
