// Classement après la note du modèle (idée reprise de la skill « last30days ») :
// - la note du modèle (0-10) dit si c'est pertinent POUR l'utilisateur : c'est elle qui décide du seuil ;
// - l'engouement (votes, commentaires), amorti par l'âge : ce dont les gens parlent vraiment, maintenant ;
// - la fraîcheur : à note égale, le plus récent passe devant ;
// - le nombre de sources : une histoire vue à trois endroits compte plus qu'une seule fois.
import { ageDays } from "./freshness.ts";
import type { Article } from "./presort.ts";

/** Votes + commentaires de l'article et des endroits où la même histoire a été vue. */
export function engagementOf(a: Article): number {
  const one = (e?: { points?: number; comments?: number }) => Math.max(0, e?.points ?? 0) + Math.max(0, e?.comments ?? 0);
  return one(a.engagement) + (a.also ?? []).reduce((n, x) => n + one(x.engagement), 0);
}

/**
 * Engouement amorti par l'âge : engagement / √(âge + 1), ×1,5 la première semaine.
 * 300 votes d'il y a 2 jours (≈ 260) valent plus que 300 votes d'il y a 3 semaines (≈ 64).
 */
export function velocity(engagement: number, age: number): number {
  return (engagement / Math.sqrt(age + 1)) * (age < 7 ? 1.5 : 1);
}

/** Bonus d'engouement, 0 à 2 points : 10 → 0,7 ; 100 → 1,3 ; 1 000 et plus → 2. */
export function popularityBonus(a: Article, now: Date): number {
  const e = engagementOf(a);
  if (!e) return 0;
  const v = velocity(e, ageDays(a.date, now) ?? 7);
  return Math.min(2, Math.log10(1 + v) * (2 / 3));
}

/** Bonus de fraîcheur, 0 à 1 point : 1 aujourd'hui, 0 à partir de 7 jours (ou date inconnue). */
export function freshnessBonus(a: Article, now: Date): number {
  const age = ageDays(a.date, now);
  return age === undefined ? 0 : Math.max(0, 1 - age / 7);
}

/** Note de classement : note du modèle + bonus (engouement, fraîcheur, sources multiples). */
export function rankScore(a: Article & { score: number }, now: Date): number {
  const sources = Math.min(2, (a.also?.length ?? 0) * 0.5);
  return a.score + popularityBonus(a, now) + freshnessBonus(a, now) + sources;
}
