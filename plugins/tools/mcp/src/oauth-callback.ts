// Réception locale à usage unique ; aucune URL reçue, aucun code ni état n'est journalisé.
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { T, TextError, tr, type Context } from "@floppy/core";

export const OAUTH_WAIT_MS = 5 * 60_000;
export const cancelled = () => new TextError(T("Connexion annulée ou expirée. Clique « Se connecter » pour réessayer.", "Sign-in cancelled or expired. Click “Sign in” to try again."));

export async function listenForCode(ctx: Pick<Context, "effect" | "uiLang">, redirect: URL, state: string, issuer: string, signal: AbortSignal, waitMs = OAUTH_WAIT_MS) {
  let resolve!: (code: string) => void;
  let reject!: (error: unknown) => void;
  const code = new Promise<string>((ok, ko) => { resolve = ok; reject = ko; });
  void code.catch(() => {});
  let settled = false;
  const finish = (error?: unknown, value?: string) => {
    if (settled) return;
    settled = true;
    if (error) reject(error); else resolve(value!);
    void dispose();
  };
  const server = createServer({ maxHeaderSize: 8192 }, (req, res) => {
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    let u: URL;
    try { u = new URL(req.url ?? "", redirect); } catch { res.writeHead(400).end(); return; }
    const got = u.searchParams.get("state") ?? "";
    const validState = Buffer.byteLength(got) === Buffer.byteLength(state) && timingSafeEqual(Buffer.from(got), Buffer.from(state));
    const single = ["state", "code", "error", "iss"].every((k) => u.searchParams.getAll(k).length <= 1);
    if (settled || req.method !== "GET" || req.headers.host !== redirect.host || u.origin !== redirect.origin || u.pathname !== redirect.pathname || !single || !validState || (u.searchParams.has("iss") && u.searchParams.get("iss") !== issuer)) {
      res.writeHead(400).end(tr(T("Retour de connexion invalide. Reviens aux réglages.", "Invalid sign-in callback. Return to Settings."), ctx.uiLang()));
      return;
    }
    if (u.searchParams.has("error")) {
      res.end(tr(T("Connexion refusée. Reviens aux réglages pour réessayer.", "Sign-in refused. Return to Settings to try again."), ctx.uiLang()));
      finish(new TextError(T("Connexion refusée par le fournisseur. Clique « Se connecter » pour réessayer.", "Sign-in refused by the provider. Click “Sign in” to try again.")));
    } else if (u.searchParams.get("code") && u.searchParams.get("code")!.length <= 4096) {
      res.end(tr(T("Retour reçu. Tu peux fermer cette page et revenir aux réglages.", "Callback received. You can close this page and return to Settings."), ctx.uiLang()));
      finish(undefined, u.searchParams.get("code")!);
    } else {
      res.writeHead(400).end(tr(T("Code de connexion manquant.", "Missing sign-in code."), ctx.uiLang()));
    }
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;
  const abort = () => finish(cancelled());
  const timer = setTimeout(abort, waitMs);
  const dispose = ctx.effect(() => {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    server.close();
    server.closeAllConnections();
    if (!settled) { settled = true; reject(cancelled()); }
  });
  signal.addEventListener("abort", abort, { once: true });
  try {
    if (signal.aborted) throw cancelled();
    const listening = new Promise<void>((ok, ko) => {
      server.once("error", ko);
      server.listen(Number(redirect.port), "127.0.0.1", () => {
        server.removeListener("error", ko);
        if (signal.aborted || settled) { server.close(); server.closeAllConnections(); ko(cancelled()); }
        else ok();
      });
    });
    // L'annulation peut arriver avant même l'événement listening : elle termine aussi cette attente.
    await Promise.race([listening, code.then(() => {})]);
    if (signal.aborted || settled) throw cancelled();
    server.on("error", () => finish(cancelled()));
    return { code, close: dispose };
  } catch {
    await dispose();
    throw new TextError(T("Impossible d'écouter le retour OAuth local. Vérifie que le port est libre, puis clique « Se connecter ».", "Cannot listen for the local OAuth callback. Check that the port is free, then click “Sign in”."));
  }
}
