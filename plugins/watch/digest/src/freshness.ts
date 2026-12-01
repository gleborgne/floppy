// Fraîcheur : ne jamais ramener de vieux articles.
// Une recherche web rend souvent des pages sans date (guides, pages « evergreen », vieilles dépêches). Avant le
// modèle, on cherche leur date : d'abord dans l'adresse (/2026/11/30/), puis dans la page (métadonnées de
// publication). Ce qui reste sans date est écarté s'il vient d'une recherche : on préfère rater un article que
// ramener un machin périmé. Les flux gardent leurs articles sans date (un flux est chronologique par nature).
import type { FeedFetch } from "./feeds.ts";
import type { Article } from "./presort.ts";

const DAY = 86_400_000;

/**
 * Date lue dans l'adresse. `date` : jour complet (/2026/11/30/, 2026-11-30). `notAfter` : seulement le mois
 * (/2026/11/) : l'article n'est pas plus récent que la fin de ce mois (sert à écarter, jamais à afficher).
 */
export function dateFromUrl(url: string, now: Date): { date?: string; notAfter?: number } {
  let path: string;
  try { path = new URL(url).pathname; } catch { return {}; }
  const ok = (y: number, m: number, d = 1) => y >= 1995 && m >= 1 && m <= 12 && d >= 1 && d <= 31 && Date.UTC(y, m - 1, d) <= now.getTime() + DAY;
  const full = /(?:^|[/_-])((?:19|20)\d\d)[/_-](\d\d?)[/_-](\d\d?)(?=$|[/_.-])/.exec(path);
  if (full) {
    const [y, m, d] = [Number(full[1]), Number(full[2]), Number(full[3])];
    if (ok(y, m, d)) return { date: new Date(Date.UTC(y, m - 1, d)).toISOString() };
  }
  const month = /(?:^|\/)((?:19|20)\d\d)\/(\d\d?)(?=\/)/.exec(path);
  if (month) {
    const [y, m] = [Number(month[1]), Number(month[2])];
    if (ok(y, m)) return { notAfter: Date.UTC(y, m, 1) - 1 };
  }
  return {};
}

/**
 * Date de publication déclarée par la page : balises de publication (Open Graph, Dublin Core, schema.org) ou
 * `datePublished` en JSON-LD. Jamais une date de mise à jour ni la première balise <time> (souvent un commentaire).
 */
export function dateFromHtml(html: string, now: Date): string | undefined {
  const head = html.slice(0, 400_000);
  const candidates: string[] = [];
  const metaRe = /<meta\b[^>]*>/gi;
  for (const m of head.matchAll(metaRe)) {
    const tag = m[0];
    const key = /\b(?:property|name|itemprop)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
    if (!key || !/^(article:published_time|og:published_time|datepublished|date|pubdate|publishdate|publish-date|publish_date|dc\.date|dc\.date\.issued|dcterms\.issued|dcterms\.created|sailthru\.date|parsely-pub-date)$/.test(key)) continue;
    const content = /\bcontent\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (content) candidates.push(content);
  }
  for (const m of head.matchAll(/"datePublished"\s*:\s*"([^"]+)"/g)) candidates.push(m[1]!);
  for (const m of head.matchAll(/<time\b[^>]*\bitemprop\s*=\s*["']datePublished["'][^>]*>/gi)) {
    const dt = /\bdatetime\s*=\s*["']([^"']+)["']/i.exec(m[0])?.[1];
    if (dt) candidates.push(dt);
  }
  for (const c of candidates) {
    if (!/^\d{4}-\d{2}-\d{2}/.test(c.trim())) continue;
    const t = Date.parse(c.trim());
    if (Number.isFinite(t) && t <= now.getTime() + DAY && t >= Date.UTC(1995, 0, 1)) return new Date(t).toISOString();
  }
  return undefined;
}

export interface DatingResult {
  /** Articles gardés : datés, ou sans date mais venus d'un flux. */
  kept: Article[];
  /** Retirés : trop vieux d'après la date trouvée, ou sans date (recherche, discussion). */
  removed: { old: number; undated: number };
}

/**
 * Date ce qui n'a pas de date, puis écarte ce qui est trop vieux ou toujours sans date (hors flux).
 * Lit au plus `maxPages` pages, chacune avec son délai : une page lente n'arrête pas les autres.
 */
export async function dateArticles(items: Article[], o: {
  since: Date; now: Date; fetch: FeedFetch; maxPages?: number; timeoutMs?: number; signal?: AbortSignal;
}): Promise<DatingResult> {
  const removed = { old: 0, undated: 0 };
  const notAfter = new Map<Article, number>();
  for (const a of items) {
    if (a.date) continue;
    const u = dateFromUrl(a.url, o.now);
    if (u.date) a.date = u.date;
    else if (u.notAfter !== undefined) notAfter.set(a, u.notAfter);
  }
  const toRead = items.filter((a) => !a.date && a.kind !== "feed" && !(notAfter.get(a)! < o.since.getTime())).slice(0, o.maxPages ?? 25);
  await Promise.all(toRead.map(async (a) => {
    const d = await pageDate(a.url, o);
    if (d) a.date = d;
  }));
  const kept: Article[] = [];
  for (const a of items) {
    const t = a.date ? Date.parse(a.date) : notAfter.get(a);
    if (t !== undefined && Number.isFinite(t) && t < o.since.getTime()) { removed.old++; continue; }
    if (!a.date && a.kind !== "feed") { removed.undated++; continue; }
    kept.push(a);
  }
  return { kept, removed };
}

async function pageDate(url: string, o: { now: Date; fetch: FeedFetch; timeoutMs?: number; signal?: AbortSignal }): Promise<string | undefined> {
  const ms = o.timeoutMs ?? 8_000;
  try {
    const r = await o.fetch(url, {
      timeoutMs: ms,
      headers: { "user-agent": "Mozilla/5.0 (compatible; Floppy-watch/0.1)", accept: "text/html,application/xhtml+xml" },
      signal: AbortSignal.any([AbortSignal.timeout(ms), ...(o.signal ? [o.signal] : [])]),
    });
    if (!r.ok || !/html/i.test(r.headers.get("content-type") ?? "text/html")) return undefined;
    return dateFromHtml(await r.text(), o.now);
  } catch {
    return undefined; // page injoignable : l'article reste sans date (et sera écarté s'il vient d'une recherche)
  }
}

/** Âge en jours (0 si inconnu ou dans le futur). */
export function ageDays(date: string | undefined, now: Date): number | undefined {
  if (!date) return undefined;
  const t = Date.parse(date);
  return Number.isFinite(t) ? Math.max(0, (now.getTime() - t) / DAY) : undefined;
}
