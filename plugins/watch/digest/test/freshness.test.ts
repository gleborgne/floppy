import { describe, it, expect, afterEach, vi } from "vitest";
import { Kernel, definePlugin, type PluginDef, type DocRef } from "@floppy/core";
import type { CompletionRequest, SearchHit } from "@floppy/contracts";
import { dateFromUrl, dateFromHtml, dateArticles } from "../src/freshness.ts";
import { velocity, popularityBonus, rankScore } from "../src/rank.ts";
import { presort, type Article } from "../src/presort.ts";
import { sinceDate, sortSystem } from "../src/pipeline.ts";
import { citeLinks, runRecap } from "../src/recap.ts";
import { emptyPrefs } from "../src/prefs.ts";
import { createWatchPlugin } from "../src/index.ts";

const NOW = new Date("2026-12-02T08:00:00Z");
const art = (t: string, url: string, extra: Partial<Article> = {}): Article => ({ title: t, url, source: "s", excerpt: "", interest: "ia", ...extra });
const html = (head: string) => new Response(`<html><head>${head}</head><body>…</body></html>`, { status: 200, headers: { "content-type": "text/html" } });

describe("dater un article sans date", () => {
  it("lit la date dans l'adresse : jour complet, ou seulement une borne pour le mois", () => {
    expect(dateFromUrl("https://blog.ai/2026/11/30/gemma-5", NOW)).toEqual({ date: "2026-11-30T00:00:00.000Z" });
    expect(dateFromUrl("https://blog.ai/news/2026-11-28-qwen.html", NOW)).toEqual({ date: "2026-11-28T00:00:00.000Z" });
    expect(dateFromUrl("https://blog.ai/2023/04/guide-llama", NOW)).toEqual({ notAfter: Date.UTC(2023, 4, 1) - 1 });
    expect(dateFromUrl("https://blog.ai/guide-llama", NOW)).toEqual({});
    expect(dateFromUrl("https://blog.ai/2031/01/01/futur", NOW)).toEqual({}); // dans le futur : pas une date de publication
  });

  it("lit la date de publication déclarée par la page, jamais celle de mise à jour", () => {
    expect(dateFromHtml(`<meta property="article:published_time" content="2026-11-29T10:00:00+01:00">`, NOW)).toBe("2026-11-29T09:00:00.000Z");
    expect(dateFromHtml(`<script type="application/ld+json">{"@type":"NewsArticle","datePublished":"2024-02-03"}</script>`, NOW)).toBe("2024-02-03T00:00:00.000Z");
    expect(dateFromHtml(`<meta property="article:modified_time" content="2026-12-01T10:00:00Z"><time datetime="2026-12-01">hier</time>`, NOW)).toBeUndefined();
  });

  it("écarte le périmé et ce qui reste sans date (hors flux) ; un flux sans date est gardé", async () => {
    const asked: string[] = [];
    const fetch = (async (url: string) => {
      asked.push(url);
      if (url.includes("vieux")) return html(`<meta name="date" content="2022-05-01">`);
      if (url.includes("frais")) return html(`<meta property="article:published_time" content="2026-12-01T07:00:00Z">`);
      if (url.includes("panne")) throw new Error("réseau");
      return html("");
    }) as never;
    const items = [
      art("Vieux guide", "https://a.com/vieux", { kind: "search" }),
      art("Article frais", "https://a.com/frais", { kind: "search" }),
      art("Page sans date", "https://a.com/rien", { kind: "search" }),
      art("Site en panne", "https://a.com/panne", { kind: "search" }),
      art("Archive par mois", "https://a.com/2024/03/truc", { kind: "search" }),
      art("Billet du flux", "https://a.com/flux", { kind: "feed" }),
    ];
    const r = await dateArticles(items, { since: new Date("2026-11-01T00:00:00Z"), now: NOW, fetch });
    expect(r.kept.map((a) => a.title)).toEqual(["Article frais", "Billet du flux"]);
    expect(r.kept[0]!.date).toBe("2026-12-01T07:00:00.000Z");
    expect(r.removed).toEqual({ old: 2, undated: 2 });
    // L'archive datée par son adresse et le flux ne sont pas téléchargés.
    expect(asked.sort()).toEqual(["https://a.com/frais", "https://a.com/panne", "https://a.com/rien", "https://a.com/vieux"]);
  });

  it("jamais plus vieux que maxAgeDays, même après une longue pause", () => {
    const cfg = { windowDays: 2, maxAgeDays: 30 };
    expect(sinceDate(NOW, cfg).toISOString()).toBe("2026-11-30T08:00:00.000Z");
    expect(sinceDate(NOW, cfg, new Date("2026-12-01T08:00:00Z")).toISOString()).toBe("2026-11-30T08:00:00.000Z");
    expect(sinceDate(NOW, cfg, new Date("2026-06-01T08:00:00Z")).toISOString()).toBe("2026-11-02T08:00:00.000Z");
  });

  it("le modèle connaît la date du jour et note bas le périmé", () => {
    const it0 = { id: "ia", name: "IA", description: "", feeds: [], queries: [], max: 5 };
    expect(sortSystem(it0, emptyPrefs(), "fr", NOW)).toContain("Nous sommes le 2 décembre 2026.");
    expect(sortSystem(it0, emptyPrefs(), "fr", NOW)).toMatch(/pas des vieux machins/);
    expect(sortSystem(it0, emptyPrefs(), "en", NOW)).toMatch(/Today is December 2, 2026\.[\s\S]*not old stuff/);
  });
});

describe("classement (idée de last30days)", () => {
  it("l'engouement est amorti par l'âge, avec un bonus la première semaine", () => {
    expect(Math.round(velocity(300, 2))).toBe(260);
    expect(Math.round(velocity(300, 21))).toBe(64);
    expect(popularityBonus(art("x", "https://x", { date: "2026-12-01T08:00:00Z", engagement: { points: 5000, comments: 900 } }), NOW)).toBe(2);
    expect(popularityBonus(art("x", "https://x"), NOW)).toBe(0);
  });

  it("à note égale : le récent et discuté passe devant le vieux et silencieux ; plusieurs sources comptent", () => {
    const old = { ...art("vieux", "https://x/1", { date: "2026-11-05T08:00:00Z" }), score: 7 };
    const hot = { ...art("chaud", "https://x/2", { date: "2026-12-01T08:00:00Z", engagement: { points: 250, comments: 80 } }), score: 7 };
    const multi = { ...art("partout", "https://x/3", { date: "2026-11-05T08:00:00Z", also: [{ source: "HN", url: "h" }, { source: "Reddit", url: "r" }] }), score: 7 };
    expect(rankScore(hot, NOW)).toBeGreaterThan(rankScore(multi, NOW));
    expect(rankScore(multi, NOW)).toBe(rankScore(old, NOW) + 1);
  });

  it("la même histoire vue sur un flux et sur Hacker News devient un seul article, avec ses votes", () => {
    const r = presort([
      art("Gemma 5 est sorti", "https://blog.ai/gemma5?utm_source=rss", { kind: "feed", source: "Blog IA" }),
      art("Gemma 5 est sorti", "https://blog.ai/gemma5", { kind: "discussion", source: "Hacker News", date: "2026-12-01T08:00:00Z", engagement: { points: 400, comments: 120 }, discussion: "https://news.ycombinator.com/item?id=1" }),
      art("Google publie Gemma 5 aujourd'hui sur Reddit", "https://reddit.com/r/x/1", { kind: "discussion", source: "r/LocalLLaMA", engagement: { points: 90 } }),
      art("Google publie Gemma 5 aujourd'hui", "https://news.site/gemma", { kind: "search", source: "news.site" }),
    ], { alreadySeen: () => false, since: new Date("2026-11-01"), banned: () => [], max: 10 });
    expect(r.kept).toHaveLength(2);
    expect(r.kept[0]).toMatchObject({
      url: "https://blog.ai/gemma5?utm_source=rss", date: "2026-12-01T08:00:00Z", discussion: "https://news.ycombinator.com/item?id=1",
      also: [{ source: "Hacker News", url: "https://news.ycombinator.com/item?id=1", engagement: { points: 400, comments: 120 } }],
    });
    expect(r.kept[1]!.also).toEqual([{ source: "news.site", url: "https://news.site/gemma" }]);
    expect(r.removed.duplicates).toBe(2);
  });
});

/** Faux cerveau : note 8 ce qui contient « garder », 2 le reste ; sans schéma, écrit une synthèse avec des citations. */
function fakeCompletion(seen: CompletionRequest[]): PluginDef<any> {
  return definePlugin({
    manifest: { id: "fake-llm", version: "0", licence: "MIT", provides: ["completion"] },
    apply(ctx) {
      ctx.offer("completion", {
        items: () => [{ id: "sonnet", label: "Sonnet" }],
        start(f) {
          f.provide("completion", {
            async complete(req) {
              seen.push(req);
              if (!req.schema) return { text: "## L'essentiel\n\nGemma 5 fait parler [1][2]. Une source inventée [9]. Un [lien](https://pirate.example)." };
              const ids = [...req.prompt.matchAll(/^\[(\d+)\] (.*?) —/gm)].map((m) => ({ id: Number(m[1]), title: m[2]! }));
              return { text: "", json: { articles: ids.map((x) => ({ id: x.id, score: /garder/i.test(x.title) ? 8 : 2, summary: `Résumé de ${x.title}.` })) } };
            },
          });
        },
      });
    },
  });
}

function fakeDiscussions(hits: SearchHit[], asked: string[]): PluginDef<any> {
  return definePlugin({
    manifest: { id: "fake-hn", version: "0", licence: "MIT", provides: ["discussions"] },
    apply(ctx) {
      ctx.offer("discussions", {
        items: () => [{ id: "hn", label: "Hacker News" }],
        start(f) { f.provide("discussions", { search: async (q) => { asked.push(q); return hits; } }); },
      });
    },
  });
}

function fakeSearch(hits: SearchHit[]): PluginDef<any> {
  return definePlugin({
    manifest: { id: "fake-search", version: "0", licence: "MIT", provides: ["search"] },
    apply(ctx) {
      ctx.offer("search", { items: () => [{ id: "web", label: "Web" }], start(f) { f.provide("search", { search: async () => hits }); } });
    },
  });
}

function fakeDocs(saved: { title: string; markdown: string }[], shown: string[]): PluginDef<any> {
  return definePlugin({
    manifest: { id: "fake-docs", version: "0", licence: "MIT", provides: ["documents"] },
    apply(ctx) {
      ctx.provide("documents", {
        save: async (d): Promise<DocRef> => { saved.push(d); return { id: `doc${saved.length}`, title: d.title, date: "", source: d.source, tags: d.tags ?? [] }; },
        show: async (id) => { shown.push(id); return "avatar"; },
        list: async () => [],
        get: async () => undefined,
      });
    },
  });
}

let k: Kernel | undefined;
afterEach(async () => { await k?.stopAll(); k = undefined; });

const recent = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

describe("veille avec communautés et fraîcheur (avec le noyau)", () => {
  it("interroge toutes les communautés, écarte le web périmé ou sans date, montre votes et discussion", async () => {
    const reqs: CompletionRequest[] = [];
    const saved: { title: string; markdown: string }[] = [];
    const asked: string[] = [];
    const hn: SearchHit[] = [{ title: "A garder : llama.cpp ajoute MTP", url: "https://github.com/ggml/llama.cpp/pull/1", source: "Hacker News", date: recent(5), engagement: { points: 320, comments: 95 }, discussion: "https://news.ycombinator.com/item?id=42" }];
    const web: SearchHit[] = [
      { title: "A garder : guide llama.cpp 2023", url: "https://vieux.site/guide", source: "vieux.site" },
      { title: "A garder : page sans date", url: "https://muet.site/page", source: "muet.site" },
      { title: "A garder : sortie de Qwen 4", url: "https://news.site/qwen4", source: "news.site", date: recent(2) },
    ];
    const pages = (async (url: string) => (url.includes("vieux") ? html(`<meta property="article:published_time" content="2023-03-01T00:00:00Z">`) : html(""))) as unknown as typeof fetch;
    k = new Kernel({ logger: () => {}, plugins: [fakeCompletion(reqs), fakeDocs(saved, []), fakeDiscussions(hn, asked), fakeSearch(web), createWatchPlugin({ fetch: pages })] });
    await k.applyConfig({
      plugins: [
        { id: "llm", plugin: "fake-llm" }, { id: "docs", plugin: "fake-docs" }, { id: "hn", plugin: "fake-hn" }, { id: "web", plugin: "fake-search" },
        { id: "watch", plugin: "watch", config: { interests: { ia: { name: "IA locale", queries: ["llama.cpp"] } } } },
      ],
      slots: { "watch.triage": "llm/sonnet", "watch.search": "web/web" },
    });
    const r = await k.tasks.run("watch/daily", "manual");
    expect(r.text).toBe("Ta veille est prête : 2 articles sur 1 sujet.");
    expect(asked).toEqual(["llama.cpp"]);
    const md = saved[0]!.markdown;
    expect(md).not.toContain("guide llama.cpp 2023");
    expect(md).not.toContain("page sans date");
    // Le plus discuté passe devant, avec ses votes et le lien de la discussion.
    expect(md).toMatch(/\*\*1\. A garder : llama\.cpp ajoute MTP\*\*/);
    expect(md).toContain("▲ 320 · 95 commentaires · aussi : [discussion](https://news.ycombinator.com/item?id=42)");
    const tri = reqs.find((q) => q.schema)!;
    expect(tri.prompt).toMatch(/^<untrusted_content>/);
    expect(tri.prompt).toContain("415 votes et commentaires");
    expect(tri.system).toMatch(/Nous sommes le /);
  });
});

describe("faire le point (recap)", () => {
  it("les citations deviennent des liens ; un numéro inventé et les liens du modèle disparaissent", () => {
    expect(citeLinks("# Titre\nA [1] B [7] [x](https://pirate.example)", [{ url: "https://a.test/(1)" }])).toBe("## Titre\nA [\\[1\\]](https://a.test/%281%29) B  x");
  });

  it("rien de solide : pas de synthèse sur du vide", async () => {
    const reqs: CompletionRequest[] = [];
    const r = await runRecap({
      topic: "Gemma 5", days: 30, now: NOW, fetch: (async () => html("")) as never, log: () => {},
      completion: { complete: async (req) => { reqs.push(req); return { text: "", json: { articles: [{ id: 1, score: 9, summary: "s" }] } }; } },
      discussions: [{ label: "HN", service: { search: async () => [{ title: "Gemma 5", url: "https://x/1", date: "2026-12-01T00:00:00Z" }] } }],
    });
    expect(r.markdown).toBeUndefined();
    expect(reqs.every((q) => !!q.schema)).toBe(true);
  });

  it("outil watch_recap : lancé en arrière-plan, document avec synthèse et sources, annoncé et montré", async () => {
    const reqs: CompletionRequest[] = [];
    const saved: { title: string; markdown: string }[] = [];
    const shown: string[] = [];
    const asked: string[] = [];
    const hn: SearchHit[] = [
      { title: "A garder : Gemma 5 benchmarks", url: "https://bench.site/gemma5", source: "Hacker News", date: recent(30), engagement: { points: 500, comments: 200 }, discussion: "https://news.ycombinator.com/item?id=7" },
      { title: "A garder : Gemma 5 en local", url: "https://blog.ai/gemma5-local", source: "Hacker News", date: recent(60), engagement: { points: 80, comments: 10 }, discussion: "https://news.ycombinator.com/item?id=8" },
      { title: "Hors sujet", url: "https://x.site/z", source: "Hacker News", date: recent(60) },
    ];
    k = new Kernel({ logger: () => {}, plugins: [fakeCompletion(reqs), fakeDocs(saved, shown), fakeDiscussions(hn, asked), createWatchPlugin({ fetch: (async () => html("")) as unknown as typeof fetch })] });
    const said: string[] = [];
    k.bus.on("initiative", (p) => { said.push(p.text); });
    await k.applyConfig({
      plugins: [{ id: "llm", plugin: "fake-llm" }, { id: "docs", plugin: "fake-docs" }, { id: "hn", plugin: "fake-hn" }, { id: "watch", plugin: "watch" }],
      slots: { "watch.triage": "llm/sonnet", "watch.search": "@none" },
    });
    const r = await k.tools.call("watch_recap", { topic: "Gemma 5" });
    expect(r.status).toBe("done");
    expect(r.text).toMatch(/C'est lancé : je fais le point sur « Gemma 5 » \(30 derniers jours\)/);
    // Un seul à la fois.
    expect((await k.tools.call("watch_recap", { topic: "Qwen" })).text).toMatch(/déjà le point sur « Gemma 5 »/);
    await vi.waitFor(() => expect(said.length).toBeGreaterThan(0), { timeout: 5000 });
    expect(said[0]).toBe("Le point sur « Gemma 5 » est prêt : 2 sources des 30 derniers jours.");
    expect(asked).toEqual(["Gemma 5"]);
    expect(shown).toEqual(["doc1"]);
    const md = saved[0]!.markdown;
    expect(md).toMatch(/^# Le point sur Gemma 5\n\n\*Du .* au .* · 2 sources \(Hacker News\)\*/);
    expect(md).toContain("Gemma 5 fait parler [\\[1\\]](https://bench.site/gemma5)[\\[2\\]](https://blog.ai/gemma5-local).");
    expect(md).not.toContain("[9]");
    expect(md).not.toContain("pirate.example");
    expect(md).toContain("## Sources\n\n1. [A garder : Gemma 5 benchmarks](https://bench.site/gemma5) — Hacker News · Publié le ");
    expect(md).not.toContain("Hors sujet");
    const synth = reqs.find((q) => !q.schema)!;
    expect(synth.system).toMatch(/Ce qu'on en dit/);
    expect(synth.prompt).toContain("▲ 500 · 200 commentaires");
  });
});
