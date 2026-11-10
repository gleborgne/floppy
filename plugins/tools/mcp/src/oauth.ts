// OAuth MCP : protocole délégué au SDK, session liée au connecteur, interaction uniquement sur clic.
import { createHash, randomBytes } from "node:crypto";
import {
  discoverOAuthServerInfo, extractWWWAuthenticateParams, selectResourceURL, startAuthorization,
  exchangeAuthorization, refreshAuthorization, type OAuthServerInfo,
} from "@modelcontextprotocol/sdk/client/auth.js";
import { OAuthTokensSchema, type OAuthTokens, type AuthorizationServerMetadata } from "@modelcontextprotocol/sdk/shared/auth.js";
import { OAuthError, ServerError, TemporarilyUnavailableError, TooManyRequestsError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { T, TextError, type Context, type Text } from "@floppy/core";
import { callbackUrl, oauthUrl, type OAuthConfig } from "./oauth-config.ts";
import { cancelled, listenForCode } from "./oauth-callback.ts";
import type { HttpFetch } from "./azcli.ts";

export const signInRequired = () => new TextError(T("Connexion nécessaire : ouvre ce connecteur dans les réglages et clique « Se connecter ».", "Sign-in required: open this connector in Settings and click “Sign in”."));
export const oauthError = (e: unknown): TextError => e instanceof TextError ? e : new TextError(T(
  "Connexion OAuth impossible. Vérifie le client préenregistré, son secret éventuel, les autorisations et l'adresse de retour, puis réessaie.",
  "OAuth sign-in failed. Check the pre-registered client, optional secret, scopes and callback address, then try again.",
));
const discoveryError = () => new TextError(T(
  "Ce serveur ne publie pas de métadonnées OAuth compatibles (découverte, code d'autorisation et PKCE S256). Vérifie son adresse et sa documentation ; utilise un jeton ou Azure CLI si le fournisseur les impose.",
  "This server does not publish compatible OAuth metadata (discovery, authorization code and PKCE S256). Check its address and documentation; use a token or Azure CLI if required by the provider.",
));
const refreshUnavailable = () => new TextError(T(
  "Renouvellement OAuth temporairement indisponible. Réessaie la demande ; ta session est conservée.",
  "OAuth renewal is temporarily unavailable. Retry your request; your session is kept.",
));

interface Discovery {
  issuer: string;
  metadata: AuthorizationServerMetadata;
  resource?: string;
  scope?: string;
}
interface Stored { binding: string; discovery: Discovery; tokens: OAuthTokens; expiresAt: number }
type OAuthContext = Pick<Context, "id" | "secrets" | "fetch" | "effect" | "uiLang">;

/** Aucune découverte lors d'un refresh : les credentials restent liés aux endpoints approuvés au login. */
export class McpOAuth {
  private readonly key: string;
  private readonly binding: string;
  private readonly redirect: URL;
  private readonly server: URL;
  private stored?: Stored;
  private epoch = 0;
  private closed = false;
  private controller = new AbortController();
  private refreshing?: Promise<string>;
  private attempt?: AbortController;
  pending = false;
  error?: Text;
  private ctx: OAuthContext;
  private config: OAuthConfig;
  private clientSecret: string | undefined;
  private changed: () => void;

  constructor(ctx: OAuthContext, id: string, serverUrl: string, config: OAuthConfig, clientSecret: string | undefined, changed: () => void) {
    this.ctx = ctx;
    this.config = config;
    this.clientSecret = clientSecret;
    this.changed = changed;
    this.server = oauthUrl(serverUrl);
    this.redirect = callbackUrl(config.redirectUrl);
    this.key = `tools/${ctx.id}/oauth/${id}/session`;
    this.binding = createHash("sha256").update(JSON.stringify([this.server.href, config, clientSecret])).digest("hex");
    const saved = ctx.secrets.get(this.key);
    if (saved) {
      try {
        const s = JSON.parse(saved) as Stored;
        if (s.binding !== this.binding || !Number.isFinite(s.expiresAt)) throw new Error();
        this.validateDiscovery(s.discovery);
        s.tokens = OAuthTokensSchema.parse(s.tokens);
        if (s.tokens.issuer !== s.discovery.issuer || !/^bearer$/i.test(s.tokens.token_type)) throw new Error();
        this.stored = s;
      } catch { ctx.secrets.delete(this.key); }
    }
  }

  get connected(): boolean { return !!this.stored; }
  private current(epoch: number) { if (this.closed || epoch !== this.epoch) throw cancelled(); }

  private validateDiscovery(d: Discovery): void {
    const issuer = oauthUrl(d.issuer);
    if (oauthUrl(d.metadata.issuer).href !== issuer.href) throw discoveryError();
    oauthUrl(d.metadata.authorization_endpoint);
    oauthUrl(d.metadata.token_endpoint);
    if (!d.metadata.response_types_supported.includes("code") || !d.metadata.code_challenge_methods_supported?.includes("S256")) throw discoveryError();
    if (d.resource) {
      const r = oauthUrl(d.resource);
      if (r.origin !== this.server.origin || !(this.server.pathname === r.pathname || this.server.pathname.startsWith(r.pathname.endsWith("/") ? r.pathname : r.pathname + "/"))) throw discoveryError();
    }
  }

  private client() { return { client_id: this.config.clientId, ...(this.clientSecret ? { client_secret: this.clientSecret } : {}) }; }

  /** Chaque requête OAuth est bornée, sans redirection et sans les headers du serveur MCP. */
  private http(signal: AbortSignal, tokenEndpoint?: string): HttpFetch {
    return async (url, init) => {
      const u = oauthUrl(String(url));
      if (tokenEndpoint && u.href !== oauthUrl(tokenEndpoint).href) throw discoveryError();
      const headers = new Headers(init?.headers);
      if (!tokenEndpoint) { headers.delete("authorization"); headers.delete("cookie"); }
      const response = await this.ctx.fetch(u, {
        ...init, headers, redirect: "error", credentials: "omit", timeoutMs: 30_000,
        signal: AbortSignal.any([signal, ...(init?.signal ? [init.signal] : [])]),
      });
      // Le SDK classe le corps OAuth sans conserver le statut HTTP : un 503/429 prime sur son contenu.
      if (tokenEndpoint && (response.status === 429 || response.status >= 500)) {
        await response.body?.cancel();
        throw new TemporarilyUnavailableError("Service OAuth temporairement indisponible.");
      }
      if (response.status >= 300 && response.status < 400) { await response.body?.cancel(); throw discoveryError(); }
      return response;
    };
  }

  private async discover(signal: AbortSignal): Promise<Discovery> {
    const http = this.http(signal);
    // La réponse 401 peut annoncer une adresse de métadonnées propre au chemin MCP.
    const probe = await http(this.server, { method: "GET", headers: { Accept: "application/json, text/event-stream" } });
    let challenge: ReturnType<typeof extractWWWAuthenticateParams>;
    try { challenge = extractWWWAuthenticateParams(probe); } finally { await probe.body?.cancel(); }
    const info: OAuthServerInfo = await discoverOAuthServerInfo(this.server, { fetchFn: http, resourceMetadataUrl: challenge.resourceMetadataUrl });
    if (!info.authorizationServerMetadata) throw discoveryError();
    const resource = await selectResourceURL(this.server, {
      // Le SDK contrôle que le resource indicator est celui du serveur MCP.
      redirectUrl: this.redirect,
      clientMetadata: { redirect_uris: [this.redirect.href] },
      clientInformation: () => this.client(), tokens: () => undefined,
      saveTokens: () => {}, redirectToAuthorization: () => {}, saveCodeVerifier: () => {}, codeVerifier: () => "",
    }, info.resourceMetadata);
    const d: Discovery = {
      issuer: info.authorizationServerUrl, metadata: info.authorizationServerMetadata,
      ...(resource ? { resource: info.resourceMetadata?.resource ?? resource.href } : {}),
      scope: this.config.scopes.join(" ") || challenge.scope || info.resourceMetadata?.scopes_supported?.join(" "),
    };
    this.validateDiscovery(d);
    return d;
  }

  private save(tokens: OAuthTokens, discovery: Discovery, epoch: number): string {
    this.current(epoch);
    if (!tokens.access_token || !/^bearer$/i.test(tokens.token_type) || (tokens.expires_in !== undefined && (!Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0))) throw oauthError(undefined);
    const next: Stored = {
      binding: this.binding, discovery, tokens: { ...tokens, issuer: discovery.issuer },
      // Sans durée annoncée : utilisable, puis renouvelé sur 401.
      expiresAt: tokens.expires_in === undefined ? Number.MAX_SAFE_INTEGER : Date.now() + tokens.expires_in * 1000,
    };
    this.ctx.secrets.set(this.key, JSON.stringify(next));
    this.stored = next;
    this.error = undefined;
    this.changed();
    return tokens.access_token;
  }

  /** Prépare la page sans l'ouvrir : seul OpResult.open, rendu à l'action volontaire, la fera ouvrir. */
  async login(): Promise<{ url: string; done: Promise<void> }> {
    this.current(this.epoch);
    this.logout();
    const epoch = this.epoch;
    const attempt = new AbortController();
    this.attempt = attempt;
    const signal = AbortSignal.any([attempt.signal, this.controller.signal, AbortSignal.timeout(5 * 60_000)]);
    this.pending = true;
    this.error = undefined;
    this.changed();
    let callback: Awaited<ReturnType<typeof listenForCode>> | undefined;
    try {
      const discovery = await this.discover(signal).catch(() => { if (signal.aborted) throw cancelled(); throw discoveryError(); });
      this.current(epoch);
      if (signal.aborted) throw cancelled();
      const state = randomBytes(32).toString("base64url");
      const { authorizationUrl, codeVerifier } = await startAuthorization(discovery.issuer, {
        metadata: discovery.metadata, clientInformation: this.client(), redirectUrl: this.redirect,
        scope: discovery.scope, state, resource: discovery.resource,
      });
      oauthUrl(authorizationUrl.href);
      callback = await listenForCode(this.ctx, this.redirect, state, discovery.issuer, signal);
      this.current(epoch);
      if (this.attempt !== attempt || signal.aborted) throw cancelled();
      const receiver = callback;
      const done = (async () => {
        try {
          const code = await receiver.code;
          this.current(epoch);
          if (signal.aborted) throw cancelled();
          const tokens = await exchangeAuthorization(discovery.issuer, {
            metadata: discovery.metadata, clientInformation: this.client(), authorizationCode: code,
            codeVerifier, redirectUri: this.redirect, resource: discovery.resource,
            fetchFn: this.http(signal, discovery.metadata.token_endpoint),
          });
          this.save(tokens, discovery, epoch);
        } catch (e) {
          const error = oauthError(signal.aborted ? cancelled() : e);
          if (!this.closed && this.attempt === attempt) this.error = error.text;
          throw error;
        } finally {
          await receiver.close();
          if (this.attempt === attempt) { this.attempt = undefined; this.pending = false; this.changed(); }
        }
      })();
      void done.catch(() => {});
      return { url: authorizationUrl.href, done };
    } catch (e) {
      await callback?.close();
      const error = oauthError(signal.aborted ? cancelled() : e);
      if (this.attempt === attempt) { this.attempt = undefined; this.pending = false; this.error = error.text; this.changed(); }
      throw error;
    }
  }

  cancelAttempt(): void {
    this.attempt?.abort();
    this.attempt = undefined;
    this.pending = false;
  }

  private async token(rejectedToken?: string): Promise<string> {
    this.current(this.epoch);
    const stored = this.stored;
    if (!stored) throw signInRequired();
    // Un 401 retardé d'un autre appel ne renouvelle pas une deuxième fois un jeton déjà tourné.
    if ((rejectedToken && stored.tokens.access_token !== rejectedToken) || (!rejectedToken && stored.expiresAt - Date.now() > 60_000)) return stored.tokens.access_token;
    if (this.refreshing) return this.refreshing;
    if (!stored.tokens.refresh_token) { this.logout(); throw signInRequired(); }
    const epoch = this.epoch;
    const discovery = stored.discovery;
    const refresh = (async () => {
      try {
        const tokens = await refreshAuthorization(discovery.issuer, {
          metadata: discovery.metadata, clientInformation: this.client(), refreshToken: stored.tokens.refresh_token!,
          resource: discovery.resource, fetchFn: this.http(this.controller.signal, discovery.metadata.token_endpoint),
        });
        return this.save(tokens, discovery, epoch);
      } catch (e) {
        this.current(epoch);
        // Seuls les refus OAuth explicites invalident les credentials ; une panne ne prouve pas leur révocation.
        if (e instanceof OAuthError && !(e instanceof ServerError || e instanceof TemporarilyUnavailableError || e instanceof TooManyRequestsError)) {
          this.logout();
          throw signInRequired();
        }
        const error = refreshUnavailable();
        this.error = error.text;
        this.changed();
        throw error;
      }
    })();
    this.refreshing = refresh;
    try { return await refresh; } finally { if (this.refreshing === refresh) this.refreshing = undefined; }
  }

  /** Le transport n'a pas de provider interactif : un 401 n'ouvre jamais le navigateur. */
  readonly fetch: HttpFetch = async (url, init) => {
    const u = oauthUrl(String(url));
    if (u.origin !== this.server.origin) throw discoveryError();
    const epoch = this.epoch;
    const send = async (token: string) => {
      this.current(epoch);
      const headers = new Headers(init?.headers);
      headers.set("Authorization", `Bearer ${token}`);
      headers.delete("cookie");
      return this.ctx.fetch(u, {
        ...init, headers, redirect: "error", credentials: "omit", timeoutMs: 3_600_000,
        signal: AbortSignal.any([this.controller.signal, ...(init?.signal ? [init.signal] : [])]),
      });
    };
    try {
      const token = await this.token();
      let response = await send(token);
      if (this.closed || epoch !== this.epoch) { await response.body?.cancel(); throw cancelled(); }
      if (response.status === 401) {
        await response.body?.cancel();
        response = await send(await this.token(token));
        if (this.closed || epoch !== this.epoch) { await response.body?.cancel(); throw cancelled(); }
        if (response.status === 401) {
          await response.body?.cancel();
          this.current(epoch);
          this.logout();
          throw signInRequired();
        }
      }
      return response;
    } catch (e) { throw oauthError(e); }
  };

  logout(): void {
    this.epoch++;
    this.controller.abort();
    this.controller = new AbortController();
    this.cancelAttempt();
    this.refreshing = undefined;
    this.stored = undefined;
    this.ctx.secrets.delete(this.key);
    this.error = undefined;
    this.changed();
  }

  /** Arrêter ferme les échanges et le callback, mais garde la session au trousseau. */
  stop(): void {
    this.closed = true;
    this.epoch++;
    this.controller.abort();
    this.cancelAttempt();
  }
}
