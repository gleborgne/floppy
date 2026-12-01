import { describe, it, expect } from "vitest";
import { Kernel, definePlugin, type Context } from "@floppy/core";
import type { DiscussionsService } from "@floppy/contracts";
import { Config, createHackerNewsPlugin, searchHackerNews } from "../src/index.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Hacker News", () => {
  it("cherche les discussions récentes : article commenté, votes, fil ; écarte le bruit et le trop vieux", async () => {
    const asked: string[] = [];
    const since = new Date("2026-11-01T00:00:00Z");
    const hits = await searchHackerNews(Config.parse({}), "llama.cpp", { max: 5, since }, async (u) => {
      asked.push(u);
      return json({ hits: [
        { objectID: "1", title: "llama.cpp adds MTP", url: "https://github.com/x", points: 320, num_comments: 95, created_at: "2026-11-30T10:00:00Z" },
        { objectID: "2", title: "Ask HN: best local model?", url: null, points: 40, num_comments: 60, created_at: "2026-11-29T10:00:00Z", story_text: "<p>Which one?</p>" },
        { objectID: "3", title: "Peu de points", url: "https://y", points: 2, num_comments: 0, created_at: "2026-11-29T10:00:00Z" },
        { objectID: "4", title: "Trop vieux", url: "https://z", points: 900, num_comments: 300, created_at: "2025-01-01T10:00:00Z" },
      ] });
    });
    const u = new URL(asked[0]!);
    expect(u.host).toBe("hn.algolia.com");
    expect(u.searchParams.get("query")).toBe("llama.cpp");
    expect(u.searchParams.get("numericFilters")).toBe(`created_at_i>${since.getTime() / 1000}`);
    expect(hits).toEqual([
      { title: "llama.cpp adds MTP", url: "https://github.com/x", source: "Hacker News", date: "2026-11-30T10:00:00.000Z", engagement: { points: 320, comments: 95 }, discussion: "https://news.ycombinator.com/item?id=1" },
      { title: "Ask HN: best local model?", url: "https://news.ycombinator.com/item?id=2", source: "Hacker News", date: "2026-11-29T10:00:00.000Z", engagement: { points: 40, comments: 60 }, discussion: "https://news.ycombinator.com/item?id=2", summary: "Which one?" },
    ]);
  });

  it("une erreur claire, dans les deux langues", async () => {
    await expect(searchHackerNews(Config.parse({}), "x", {}, async () => json({}, 503))).rejects.toMatchObject({ text: { fr: "Hacker News répond avec une erreur 503.", en: "Hacker News answers with error 503." } });
  });

  it("offert comme communauté à la Veille", async () => {
    let ctxRef: Context | undefined;
    const user = definePlugin({ manifest: { id: "user", version: "0", licence: "MIT", optional: ["discussions"] }, apply(ctx) { ctxRef = ctx; } });
    const k = new Kernel({ logger: () => {}, plugins: [createHackerNewsPlugin(async () => json({ hits: [] })), user] });
    await k.applyConfig({ plugins: [{ id: "hackernews", plugin: "hackernews" }, { id: "u", plugin: "user" }] });
    const offers = ctxRef!.offers("discussions");
    expect(offers.map((o) => o.value)).toEqual(["hackernews/hackernews"]);
    const b = await ctxRef!.borrowItem<DiscussionsService>("discussions", offers[0]!.value);
    expect(await b!.service.search("x")).toEqual([]);
    b!.release();
    await k.stopAll();
  });
});
