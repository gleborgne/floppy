// Plugin `reddit` : les discussions de Reddit, pour la Veille (service `discussions`).
// L'idée vient de la skill « last30days » : ce dont les gens parlent vraiment, avec votes et commentaires.
// Recherche publique de Reddit (search.json), sans compte ni clé. Rien n'est gardé entre deux recherches.
import { z } from "zod";
import { definePlugin, T, TextError } from "@floppy/core";
import type { DiscussionsService, SearchHit } from "@floppy/contracts";

export const Config = z.object({
  /** Score minimum d'un post (en dessous : du bruit). */
  minScore: z.number().int().min(0).default(10),
  /** Communautés où chercher (sans « r/ ») ; vide : tout Reddit. */
  subreddits: z.array(z.string()).default([]),
  timeoutMs: z.number().int().min(1000).default(10_000),
});
type Config = z.infer<typeof Config>;

type FetchLike = (url: string, init?: RequestInit & { timeoutMs?: number }) => Promise<Response>;

interface RawPost {
  title?: unknown; permalink?: unknown; url?: unknown; created_utc?: unknown; score?: unknown; num_comments?: unknown;
  subreddit_name_prefixed?: unknown; selftext?: unknown; is_self?: unknown; over_18?: unknown; stickied?: unknown;
}

/** `t` de la recherche Reddit : la plus petite période qui couvre « depuis ». */
export function period(since: Date | undefined, now = new Date()): "day" | "week" | "month" | "year" | "all" {
  if (!since) return "month";
  const days = (now.getTime() - since.getTime()) / 86_400_000;
  return days <= 1 ? "day" : days <= 7 ? "week" : days <= 31 ? "month" : days <= 365 ? "year" : "all";
}

/** Un post Reddit en résultat : l'article partagé (ou le fil, pour un post texte), votes, date, lien du fil. */
export function toHit(p: RawPost, minScore: number, since?: Date): SearchHit | undefined {
  const title = typeof p.title === "string" ? p.title.trim() : "";
  const permalink = typeof p.permalink === "string" ? p.permalink : "";
  const created = Number(p.created_utc) * 1000;
  const score = Number(p.score) || 0;
  if (!title || !permalink.startsWith("/") || !Number.isFinite(created) || created <= 0 || score < minScore) return undefined;
  if (p.over_18 === true || p.stickied === true) return undefined;
  if (since && created < since.getTime()) return undefined;
  const thread = `https://www.reddit.com${permalink}`;
  const external = p.is_self !== true && typeof p.url === "string" && /^https?:\/\//i.test(p.url) && !/^https?:\/\/(www\.|old\.)?reddit\.com\//i.test(p.url) && !/^https?:\/\/(i|v)\.redd\.it\//i.test(p.url);
  const text = typeof p.selftext === "string" ? p.selftext.replace(/\s+/g, " ").trim().slice(0, 300) : "";
  return {
    title, url: external ? String(p.url) : thread,
    source: typeof p.subreddit_name_prefixed === "string" ? p.subreddit_name_prefixed : "Reddit",
    date: new Date(created).toISOString(),
    engagement: { points: score, comments: Number(p.num_comments) || 0 },
    discussion: thread,
    ...(text ? { summary: text } : {}),
  };
}

export async function searchReddit(cfg: Config, q: string, opts: { max?: number; since?: Date; signal?: AbortSignal }, fetchImpl: FetchLike, now = new Date()): Promise<SearchHit[]> {
  const subs = cfg.subreddits.map((s) => s.trim().replace(/^\/?r\//i, "")).filter((s) => /^[A-Za-z0-9_]+$/.test(s));
  const u = new URL(subs.length ? `https://www.reddit.com/r/${subs.join("+")}/search.json` : "https://www.reddit.com/search.json");
  u.searchParams.set("q", q);
  if (subs.length) u.searchParams.set("restrict_sr", "1");
  u.searchParams.set("sort", "relevance");
  u.searchParams.set("t", period(opts.since, now));
  u.searchParams.set("limit", String(Math.min(50, (opts.max ?? 10) * 2)));
  u.searchParams.set("raw_json", "1");
  let r: Response;
  try {
    r = await fetchImpl(u.toString(), {
      timeoutMs: cfg.timeoutMs,
      headers: { accept: "application/json", "user-agent": "Floppy-watch/0.1 (local news watch)" },
      signal: AbortSignal.any([AbortSignal.timeout(cfg.timeoutMs), ...(opts.signal ? [opts.signal] : [])]),
    });
  } catch (e) {
    if (e instanceof TextError) throw e;
    throw new TextError(T("Reddit ne répond pas.", "Reddit is not answering."));
  }
  if (r.status === 429) throw new TextError(T("Reddit limite les recherches pour l'instant (trop de demandes) : réessaie plus tard.", "Reddit is limiting searches for now (too many requests): try again later."));
  if (!r.ok) throw new TextError(T(`Reddit répond avec une erreur ${r.status}.`, `Reddit answers with error ${r.status}.`));
  const j = (await r.json().catch(() => undefined)) as { data?: { children?: { data?: RawPost }[] } } | undefined;
  const list = j?.data?.children;
  if (!Array.isArray(list)) throw new TextError(T("Réponse inattendue de Reddit.", "Unexpected answer from Reddit."));
  return list.map((c) => toHit(c.data ?? {}, cfg.minScore, opts.since)).filter((x): x is SearchHit => !!x).slice(0, opts.max ?? 10);
}

/** `fetchImpl` : faux réseau des tests ; sinon le `ctx.fetch` du plugin. */
export function createRedditPlugin(fetchImpl?: FetchLike) {
  return definePlugin<Config>({
    manifest: {
      id: "reddit",
      version: "0.1.0",
      licence: "MIT",
      description: "Discussions de Reddit pour la Veille : votes et commentaires comptent dans le classement.",
      provides: ["discussions"],
      permissions: { net: ["www.reddit.com"] },
      addable: {
        section: "watch",
        single: true,
        label: T("Reddit", "Reddit"),
        description: T(
          "La Veille lit aussi les discussions de Reddit sur tes sujets : ce dont les gens parlent, avec leurs votes. Sans compte ni clé.",
          "The news watch also reads Reddit discussions on your topics: what people talk about, with their votes. No account, no key.",
        ),
        aliases: ["reddit"],
        fields: [
          { key: "subreddits", label: T("Communautés (facultatif)", "Communities (optional)"), type: "list", placeholder: T("LocalLLaMA\nMachineLearning", "LocalLLaMA\nMachineLearning"), hint: T("Une par ligne, sans « r/ ». Vide : tout Reddit.", "One per line, without “r/”. Empty: all of Reddit.") },
          { key: "minScore", label: T("Score minimum", "Minimum score"), type: "number", default: 10, min: 0, advanced: true, hint: T("Un post avec un score plus bas est ignoré.", "A post with a lower score is ignored.") },
        ],
      },
    },
    config: Config,
    apply(ctx, cfg) {
      const http: FetchLike = fetchImpl ?? ((u, i) => ctx.fetch(u, i));
      const service: DiscussionsService = { label: "Reddit", cloud: true, search: (q, opts) => searchReddit(cfg, q, opts ?? {}, http) };
      ctx.offer("discussions", {
        items: () => [{ id: "reddit", label: "Reddit", cloud: true }],
        start(f) { f.provide("discussions", service); },
      });
    },
  });
}

export default createRedditPlugin();
