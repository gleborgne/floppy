import { describe, it, expect } from "vitest";
import { Kernel, definePlugin, type Context } from "@floppy/core";
import type { DiscussionsService } from "@floppy/contracts";
import { Config, createRedditPlugin, period, searchReddit } from "../src/index.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const post = (d: Record<string, unknown>) => ({ data: { permalink: "/r/LocalLLaMA/comments/abc/x/", subreddit_name_prefixed: "r/LocalLLaMA", score: 50, num_comments: 12, created_utc: Date.parse("2026-11-30T10:00:00Z") / 1000, ...d } });

describe("Reddit", () => {
  it("choisit la plus petite période qui couvre « depuis »", () => {
    const now = new Date("2026-12-02T00:00:00Z");
    expect(period(new Date("2026-12-01T12:00:00Z"), now)).toBe("day");
    expect(period(new Date("2026-11-28T00:00:00Z"), now)).toBe("week");
    expect(period(new Date("2026-11-02T00:00:00Z"), now)).toBe("month");
    expect(period(undefined, now)).toBe("month");
  });

  it("cherche les posts récents : lien partagé ou fil, votes, communauté ; écarte le bruit, le NSFW, l'épinglé, le trop vieux", async () => {
    const asked: string[] = [];
    const since = new Date("2026-11-01T00:00:00Z");
    const cfg = Config.parse({ subreddits: ["r/LocalLLaMA", "Machine Learning!"] });
    const hits = await searchReddit(cfg, "gemma 5", { max: 5, since }, async (u) => {
      asked.push(u);
      return json({ data: { children: [
        post({ title: "Gemma 5 is out", url: "https://blog.google/gemma5", is_self: false }),
        post({ title: "My Gemma 5 tests", url: "https://www.reddit.com/r/LocalLLaMA/comments/abc/x/", is_self: true, selftext: "It is  fast." }),
        post({ title: "Image", url: "https://i.redd.it/a.png", is_self: false }),
        post({ title: "Bruit", score: 3 }),
        post({ title: "NSFW", over_18: true }),
        post({ title: "Épinglé", stickied: true }),
        post({ title: "Vieux", created_utc: Date.parse("2025-01-01T00:00:00Z") / 1000 }),
      ] } });
    }, new Date("2026-12-02T00:00:00Z"));
    const u = new URL(asked[0]!);
    expect(u.pathname).toBe("/r/LocalLLaMA/search.json"); // le nom invalide est ignoré
    expect(u.searchParams.get("restrict_sr")).toBe("1");
    expect(u.searchParams.get("t")).toBe("month");
    const thread = "https://www.reddit.com/r/LocalLLaMA/comments/abc/x/";
    expect(hits).toEqual([
      { title: "Gemma 5 is out", url: "https://blog.google/gemma5", source: "r/LocalLLaMA", date: "2026-11-30T10:00:00.000Z", engagement: { points: 50, comments: 12 }, discussion: thread },
      { title: "My Gemma 5 tests", url: thread, source: "r/LocalLLaMA", date: "2026-11-30T10:00:00.000Z", engagement: { points: 50, comments: 12 }, discussion: thread, summary: "It is fast." },
      { title: "Image", url: thread, source: "r/LocalLLaMA", date: "2026-11-30T10:00:00.000Z", engagement: { points: 50, comments: 12 }, discussion: thread },
    ]);
  });

  it("trop de demandes : le dit clairement", async () => {
    await expect(searchReddit(Config.parse({}), "x", {}, async () => json({}, 429))).rejects.toMatchObject({ text: { fr: expect.stringMatching(/Reddit limite/), en: expect.stringMatching(/Reddit is limiting/) } });
  });

  it("offert comme communauté à la Veille", async () => {
    let ctxRef: Context | undefined;
    const user = definePlugin({ manifest: { id: "user", version: "0", licence: "MIT", optional: ["discussions"] }, apply(ctx) { ctxRef = ctx; } });
    const k = new Kernel({ logger: () => {}, plugins: [createRedditPlugin(async () => json({ data: { children: [] } })), user] });
    await k.applyConfig({ plugins: [{ id: "reddit", plugin: "reddit" }, { id: "u", plugin: "user" }] });
    const offers = ctxRef!.offers("discussions");
    expect(offers.map((o) => o.value)).toEqual(["reddit/reddit"]);
    const b = await ctxRef!.borrowItem<DiscussionsService>("discussions", offers[0]!.value);
    expect(await b!.service.search("x")).toEqual([]);
    b!.release();
    await k.stopAll();
  });
});
