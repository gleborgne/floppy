import { z } from "zod";
import { T, TextError } from "@floppy/core";

export const DEFAULT_REDIRECT = "http://localhost:8751/oauth/callback";

/** Seule exception à HTTPS : un serveur de développement sur la boucle locale. */
export function oauthUrl(value: string): URL {
  try {
    const u = new URL(value);
    if (u.username || u.password || u.hash || (u.protocol !== "https:" && !(u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)))) throw new Error();
    return u;
  } catch {
    throw new TextError(T("Adresse OAuth invalide : utilise HTTPS, sans identifiants ni fragment (HTTP permis en boucle locale).", "Invalid OAuth address: use HTTPS without credentials or a fragment (HTTP is allowed on loopback)."));
  }
}

export function callbackUrl(value: string): URL {
  try {
    const u = new URL(value);
    if (u.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(u.hostname) || !u.port || u.username || u.password || u.search || u.hash || u.pathname !== "/oauth/callback") throw new Error();
    return u;
  } catch {
    throw new TextError(T("Le retour OAuth doit être http://localhost:8751/oauth/callback ou http://127.0.0.1:8751/oauth/callback, avec le port local de ton choix.", "The OAuth callback must be http://localhost:8751/oauth/callback or http://127.0.0.1:8751/oauth/callback, with your chosen local port."));
  }
}

export const OAuthConfig = z.object({
  type: z.literal("oauth"),
  clientId: z.string().trim().min(1),
  scopes: z.array(z.string().trim().min(1)).default([]),
  redirectUrl: z.string().default(DEFAULT_REDIRECT),
});
export type OAuthConfig = z.infer<typeof OAuthConfig>;
