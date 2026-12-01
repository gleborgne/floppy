// Recherche web en service (websearch, searxng…), pour la Veille et les autres plugins.

/** Un résultat de recherche. */
export interface SearchHit {
  title: string;
  url: string;
  summary?: string;
  /** Site ou flux d'origine (ex. « lemonde.fr »). */
  source?: string;
  /** Date de publication, si connue (ISO 8601). */
  date?: string;
  /** Engouement, si la source le donne (votes, commentaires) : sert au classement de la Veille. */
  engagement?: { points?: number; comments?: number };
  /** Fil de discussion (ex. la page Hacker News ou Reddit), quand `url` est l'article commenté. */
  discussion?: string;
}

/**
 * Recherche web en service, pour les autres plugins (la Veille). Le même plugin donne en général aussi un outil
 * au cerveau : un seul code, deux usages. Offert élément par élément (ctx.offer) pour être choisi dans un slot.
 */
export interface SearchService {
  label?: string;
  /** Les requêtes partent dans le cloud. */
  cloud?: boolean;
  search(q: string, opts?: { max?: number; /** Seulement après cette date (au mieux). */ since?: Date; signal?: AbortSignal }): Promise<SearchHit[]>;
}

/**
 * Discussions d'une communauté (Hacker News, Reddit…) : ce que les gens disent d'un sujet, avec votes et commentaires.
 * Même forme que `search`, mais la Veille les interroge TOUS (ctx.offers), pas un seul choisi dans un slot.
 * Chaque résultat a une date (sinon il est écarté) et, si possible, `engagement` et `discussion`.
 */
export type DiscussionsService = SearchService;

declare module "@floppy/core" {
  interface Services {
    search: SearchService;
    discussions: DiscussionsService;
  }
}
