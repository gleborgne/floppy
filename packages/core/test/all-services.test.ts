import { expect, it } from "vitest";
import { Kernel, definePlugin, type Context } from "../src/index.ts";

it("énumère seulement les fournisseurs actifs déclarés, indépendamment du fournisseur choisi", async () => {
  let consumer!: Context;
  const make = (id: string, lazy = false) => definePlugin({ manifest: { id, version: "0", licence: "MIT", provides: ["a"], lazy }, apply(ctx) { ctx.provide("a", { name: id }); } });
  const k = new Kernel({ logger() {}, plugins: [make("one"), make("two"), make("sleeping", true), definePlugin({ manifest: { id: "consumer", version: "0", licence: "MIT", optional: ["a"] }, apply(ctx) { consumer = ctx; } })] });
  const plugins = [{ id: "one", plugin: "one" }, { id: "two", plugin: "two" }, { id: "sleeping", plugin: "sleeping" }, { id: "consumer", plugin: "consumer" }];
  try {
    await k.applyConfig({ plugins, services: { a: "two" } });
    expect(consumer.maybe("a")).toEqual({ name: "two" });
    expect(consumer.all("a")).toEqual([{ id: "one", label: "one", service: { name: "one" } }, { id: "two", label: "two", service: { name: "two" } }]);
    expect(() => consumer.all("b")).toThrow(/non déclaré/);
    const events: string[] = []; k.bus.on("service.changed", e => events.push(e.name));
    await k.applyConfig({ plugins: plugins.filter(p => p.id !== "one"), services: { a: "two" } });
    expect(events).toContain("a"); expect(consumer.all("a").map(p => p.id)).toEqual(["two"]);
  } finally { await k.stopAll(); }
  expect(consumer.all("a")).toEqual([]);
});
