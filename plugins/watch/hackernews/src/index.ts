// Plugin `hackernews` : les discussions de Hacker News, pour la Veille (service `discussions`).
// L'idée vient de la skill « last30days » : ce dont les gens parlent vraiment, avec votes et commentaires.
// API publique d'Algolia (hn.algolia.com), sans clé. Rien n'est gardé entre deux recherches.
import { z } from "zod";
import { definePlugin, T, TextError } from "@floppy/core";
import type { DiscussionsService, SearchHit } from "@floppy/contracts";

export const Config = z.object({
  /** Points minimum d'une discussion (en dessous : du bruit). */
  minPoints: z.number().int().min(0).default(5),
  timeoutMs: z.number().int().min(1000).default(10_000),
});
type Config = z.infer<typeof Config>;

type FetchLike = (url: string, init?: RequestInit & { timeoutMs?: number }) => Promise<Response>;

interface RawHit { objectID?: unknown; title?: unknown; url?: unknown; points?: unknown; num_comments?: unknown; created_at?: unknown; story_text?: unknown }

const API = "https://hn.algolia.com/api/v1/search";
const THREAD = "https://news.ycombinator.com/item?id=";

/** Une discussion Hacker News en résultat : l'article commenté (ou le fil, pour un « Ask HN »), votes, date. */
export function toHit(h: RawHit, minPoints: number, since?: Date): SearchHit | undefined {
  const id = typeof h.objectID === "string" || typeof h.objectID === "number" ? String(h.objectID) : "";
  const title = typeof h.title === "string" ? h.title.trim() : "";
  const created = typeof h.created_at === "string" ? Date.parse(h.created_at) : NaN;
  const points = Number(h.points) || 0;
  if (!id || !title || !Number.isFinite(created) || points < minPoints) return undefined;
  if (since && created < since.getTime()) return undefined;
  const thread = `${THREAD}${encodeURIComponent(id)}`;
  const url = typeof h.url === "string" && /^https?:\/\//i.test(h.url) ? h.url : thread;
  const text = typeof h.story_text === "string" ? h.story_text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300) : "";
  return {
    title, url, source: "Hacker News", date: new Date(created).toISOString(),
    engagement: { points, comments: Number(h.num_comments) || 0 },
    discussion: thread,
    ...(text ? { summary: text } : {}),
  };
}

export async function searchHackerNews(cfg: Config, q: string, opts: { max?: number; since?: Date; signal?: AbortSignal }, fetchImpl: FetchLike): Promise<SearchHit[]> {
  const u = new URL(API);
  u.searchParams.set("query", q);
  u.searchParams.set("tags", "story");
  u.searchParams.set("hitsPerPage", String(Math.min(50, (opts.max ?? 10) * 2)));
  if (opts.since) u.searchParams.set("numericFilters", `created_at_i>${Math.floor(opts.since.getTime() / 1000)}`);
  let r: Response;
  try {
    r = await fetchImpl(u.toString(), { timeoutMs: cfg.timeoutMs, headers: { accept: "application/json" }, signal: AbortSignal.any([AbortSignal.timeout(cfg.timeoutMs), ...(opts.signal ? [opts.signal] : [])]) });
  } catch (e) {
    if (e instanceof TextError) throw e;
    throw new TextError(T("Hacker News ne répond pas.", "Hacker News is not answering."));
  }
  if (!r.ok) throw new TextError(T(`Hacker News répond avec une erreur ${r.status}.`, `Hacker News answers with error ${r.status}.`));
  const j = (await r.json().catch(() => undefined)) as { hits?: RawHit[] } | undefined;
  if (!j || !Array.isArray(j.hits)) throw new TextError(T("Réponse inattendue de Hacker News.", "Unexpected answer from Hacker News."));
  return j.hits.map((h) => toHit(h, cfg.minPoints, opts.since)).filter((x): x is SearchHit => !!x).slice(0, opts.max ?? 10);
}

/** `fetchImpl` : faux réseau des tests ; sinon le `ctx.fetch` du plugin. */
export function createHackerNewsPlugin(fetchImpl?: FetchLike) {
  return definePlugin<Config>({
    manifest: {
      id: "hackernews",
      version: "0.1.0",
      licence: "MIT",
      description: "Discussions de Hacker News pour la Veille : votes et commentaires comptent dans le classement.",
      provides: ["discussions"],
      permissions: { net: ["hn.algolia.com"] },
      addable: {
        section: "watch",
        single: true,
        label: T("Hacker News", "Hacker News"),
        description: T(
          "La Veille lit aussi les discussions de Hacker News sur tes sujets : ce dont les gens parlent, avec leurs votes. Sans compte ni clé.",
          "The news watch also reads Hacker News discussions on your topics: what people talk about, with their votes. No account, no key.",
        ),
        aliases: ["hacker news", "hn", "ycombinator"],
        fields: [
          { key: "minPoints", label: T("Points minimum", "Minimum points"), type: "number", default: 5, min: 0, advanced: true, hint: T("Une discussion avec moins de points est ignorée.", "A discussion with fewer points is ignored.") },
        ],
      },
    },
    config: Config,
    apply(ctx, cfg) {
      const http: FetchLike = fetchImpl ?? ((u, i) => ctx.fetch(u, i));
      const service: DiscussionsService = { label: "Hacker News", cloud: true, search: (q, opts) => searchHackerNews(cfg, q, opts ?? {}, http) };
      ctx.offer("discussions", {
        items: () => [{ id: "hackernews", label: "Hacker News", cloud: true }],
        start(f) { f.provide("discussions", service); },
      });
    },
  });
}

export default createHackerNewsPlugin();
