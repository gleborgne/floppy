// Fournisseur OAuth simulé : aucun compte, aucune page externe ni vrai jeton.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, request } from "node:http";
import { createHash } from "node:crypto";
import { MemorySecrets, TextError, type Context } from "@floppy/core";
import { McpOAuth } from "../src/oauth.ts";
import { callbackUrl, oauthUrl, DEFAULT_REDIRECT } from "../src/oauth-config.ts";
import { listenForCode } from "../src/oauth-callback.ts";
import { formToPatch, KINDS, toSpec } from "../src/connectors.ts";
import plugin from "../src/index.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((ok) => s.close(() => ok()));
  return port;
}

const metadata = () => ({
  issuer: "https://issuer.contoso.test",
  authorization_endpoint: "https://login.contoso.test/authorize",
  token_endpoint: "https://tokens.contoso.test/token",
  response_types_supported: ["code"], code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["client_secret_post"],
});
const json = (v: unknown, status = 200) => Response.json(v, { status });
const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((ok) => { resolve = ok; }); return { promise, resolve }; };

async function setup(secret: string | undefined = "client-secret") {
  const secrets = new MemorySecrets();
  let meta = metadata();
  let tokens: Record<string, unknown> = { access_token: "access-private", token_type: "Bearer", refresh_token: "refresh-private", expires_in: 3600 };
  let onToken: ((params: URLSearchParams) => Promise<Response>) | undefined;
  let onMcp: ((init?: RequestInit) => Response | Promise<Response>) | undefined;
  const calls: { url: string; init?: RequestInit }[] = [];
  const http = vi.fn(async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const u = String(url);
    calls.push({ url: u, init });
    if (u === "https://mcp.contoso.test/mcp") {
      if (new Headers(init?.headers).has("authorization")) return onMcp?.(init) ?? json({ ok: true });
      return new Response(null, { status: 401, headers: { "WWW-Authenticate": 'Bearer resource_metadata="https://mcp.contoso.test/metadata", scope="read"' } });
    }
    if (u === "https://mcp.contoso.test/metadata") return json({ resource: "https://mcp.contoso.test", authorization_servers: ["https://issuer.contoso.test"], scopes_supported: ["default"] });
    if (u.startsWith("https://issuer.contoso.test/.well-known/")) return json(meta);
    if (u === "https://tokens.contoso.test/token") return onToken ? onToken(new URLSearchParams(String(init?.body))) : json(tokens);
    return json({}, 404);
  });
  const disposers = new Set<() => void | Promise<void>>();
  const ctx = {
    id: "entry", secrets, fetch: http, uiLang: () => "fr" as const,
    effect: (close: () => void | Promise<void>) => {
      disposers.add(close);
      return async () => { if (disposers.delete(close)) await close(); };
    },
  } satisfies Pick<Context, "id" | "secrets" | "fetch" | "effect" | "uiLang">;
  const config = { type: "oauth" as const, clientId: "registered-client", redirectUrl: `http://127.0.0.1:${await freePort()}/oauth/callback`, scopes: ["files.read"] };
  const changed = vi.fn();
  const create = (url = "https://mcp.contoso.test/mcp", cfg = config, clientSecret = secret) => {
    const session = new McpOAuth(ctx, "server", url, cfg, clientSecret, changed);
    cleanups.push(() => session.stop());
    return session;
  };
  cleanups.push(async () => { for (const dispose of [...disposers]) await dispose(); });
  const session = create();
  const login = async () => {
    const attempt = await session.login();
    const u = new URL(attempt.url);
    const callback = new URL(u.searchParams.get("redirect_uri")!);
    callback.searchParams.set("state", u.searchParams.get("state")!);
    callback.searchParams.set("code", "code-private");
    await fetch(callback);
    await attempt.done;
    return u;
  };
  return {
    session, secrets, ctx, config, create, http, calls, login, changed,
    setMetadata: (v: ReturnType<typeof metadata>) => { meta = v; },
    setTokens: (v: Record<string, unknown>) => { tokens = v; },
    onToken: (fn: typeof onToken) => { onToken = fn; }, onMcp: (fn: typeof onMcp) => { onMcp = fn; },
    saved: () => secrets.get("tools/entry/oauth/server/session"),
  };
}

describe("OAuth MCP : configuration", () => {
  it("déclare le formulaire OAuth et ne persiste que ses valeurs publiques", () => {
    const form = { label: "Contoso", url: "https://mcp.contoso.test/mcp", connection: "oauth", clientId: "app", clientSecret: "secret-private", scopes: ["read"], token: "old-private" };
    const patch = formToPatch("mcp-remote", form);
    expect(patch.auth).toEqual({ type: "oauth", clientId: "app", scopes: ["read"], redirectUrl: DEFAULT_REDIRECT });
    expect(JSON.stringify(patch)).not.toMatch(/secret-private|old-private/);
    expect(toSpec(patch).auth).toEqual(patch.auth);
    const fields = KINDS.find((k) => k.id === "mcp-remote")!.fields;
    expect(fields.find((f) => f.key === "clientSecret")!.type).toBe("secret");
    expect(fields.find((f) => f.key === "clientId")).toMatchObject({ required: true, showIf: { key: "connection", values: ["oauth"] } });
    expect(() => formToPatch("mcp-remote", { ...form, clientId: "" })).toThrow(TextError);
    expect(formToPatch("mcp-remote", { ...form, connection: "none" }).auth).toBeNull();
    expect(formToPatch("mcp-remote", { ...form, connection: "token" }).auth).toEqual({ type: "token" });
    expect(formToPatch("mcp-remote", { ...form, connection: "azcli", resource: "https://contoso.test" }).auth).toEqual({ type: "azcli", resource: "https://contoso.test" });
    expect(() => formToPatch("mcp-remote", { ...form, connection: "unknown" })).toThrow(TextError);
  });

  it("refuse les URLs dangereuses et les callbacks non locaux", () => {
    for (const u of ["http://contoso.test", "javascript:alert(1)", "https://user:secret@contoso.test", "https://contoso.test/#fragment"]) expect(() => oauthUrl(u)).toThrow(TextError);
    for (const u of ["http://contoso.test:8751/oauth/callback", "http://localhost:8751/elsewhere", "http://127.0.0.1:8751/oauth/callback?next=x", "https://localhost:8751/oauth/callback", "http://localhost/oauth/callback"]) expect(() => callbackUrl(u)).toThrow(TextError);
    expect(oauthUrl("http://127.0.0.1:1234/mcp").hostname).toBe("127.0.0.1");
  });

  it("les adresses OAuth invalides en configuration ont aussi une erreur FR/EN avant toute ouverture", async () => {
    for (const server of [
      { url: "http://contoso.test/mcp", auth: { type: "oauth", clientId: "client", redirectUrl: DEFAULT_REDIRECT, scopes: [] } },
      { command: "node", auth: { type: "oauth", clientId: "client", redirectUrl: DEFAULT_REDIRECT, scopes: [] } },
      { url: "https://contoso.test/mcp", auth: { type: "oauth", clientId: "client", redirectUrl: "https://evil.test/oauth/callback", scopes: [] } },
    ]) {
      // Aucun autre membre du contexte : une ouverture avant validation ferait échouer l'assertion.
      await expect(plugin.apply({} as Context, { port: 0, servers: { contoso: server } } as never)).rejects.toMatchObject({
        text: { fr: expect.any(String), en: expect.any(String) },
      });
    }
  });
});

describe("OAuth MCP : protocole du SDK", () => {
  it("demande un clic sans réseau à froid ; découvre, utilise PKCE et garde les jetons au trousseau", async () => {
    const s = await setup();
    await expect(s.session.fetch("https://mcp.contoso.test/mcp")).rejects.toThrow(/Connexion nécessaire/);
    expect(s.calls).toHaveLength(0);
    const u = await s.login();
    expect(u.origin).toBe("https://login.contoso.test");
    expect(u.searchParams.get("client_id")).toBe("registered-client");
    expect(u.searchParams.get("scope")).toBe("files.read");
    expect(u.searchParams.get("state")!.length).toBeGreaterThan(30);
    expect(u.searchParams.get("resource")).toBe("https://mcp.contoso.test");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    const token = s.calls.find((c) => c.url.endsWith("/token"))!;
    const body = new URLSearchParams(String(token.init!.body));
    expect(body.get("code")).toBe("code-private");
    expect(body.get("client_secret")).toBe("client-secret");
    expect(createHash("sha256").update(body.get("code_verifier")!).digest("base64url")).toBe(u.searchParams.get("code_challenge"));
    expect(s.saved()).toContain("refresh-private");
    await s.session.fetch("https://mcp.contoso.test/mcp");
    expect(new Headers(s.calls.at(-1)!.init!.headers).get("authorization")).toBe("Bearer access-private");
    for (const c of s.calls.filter((c) => c.url !== "https://tokens.contoso.test/token" && c.url !== "https://mcp.contoso.test/mcp")) {
      expect(new Headers(c.init?.headers).has("authorization")).toBe(false);
      expect(String(c.init?.body)).not.toContain("private");
    }
    for (const c of s.calls) { expect(c.init!.redirect).toBe("error"); expect(c.init!.credentials).toBe("omit"); }
    expect(s.create().connected).toBe(true);
  });

  it("supporte un client public sans secret et les scopes annoncés", async () => {
    const s = await setup(undefined);
    s.config.scopes = [];
    const session = s.create("https://mcp.contoso.test/mcp", s.config, "");
    const login = await session.login();
    const u = new URL(login.url);
    expect(u.searchParams.get("scope")).toBe("read");
    const cb = new URL(u.searchParams.get("redirect_uri")!);
    cb.searchParams.set("state", u.searchParams.get("state")!); cb.searchParams.set("code", "public-code");
    await fetch(cb); await login.done;
    const request = s.calls.find((c) => c.url.endsWith("/token"))!;
    expect(new URLSearchParams(String(request.init!.body)).has("client_secret")).toBe(false);
  });

  it("ne réutilise pas la session pour une autre URL, un autre client, des scopes ou un secret différents", async () => {
    const s = await setup(); await s.login();
    const saved = s.saved()!;
    for (const make of [
      () => s.create("https://other.contoso.test/mcp"),
      () => s.create(undefined, { ...s.config, clientId: "other" }),
      () => s.create(undefined, { ...s.config, scopes: ["other"] }),
      () => s.create(undefined, s.config, "other-secret"),
      () => s.create(undefined, { ...s.config, redirectUrl: DEFAULT_REDIRECT }),
    ]) {
      s.secrets.set("tools/entry/oauth/server/session", saved);
      expect(make().connected).toBe(false); expect(s.saved()).toBeUndefined();
    }
  });

  it("renouvelle automatiquement avant expiration, une seule fois en parallèle, et garde le refresh non remplacé", async () => {
    const s = await setup();
    s.setTokens({ access_token: "old", refresh_token: "refresh-private", token_type: "bearer", expires_in: 1 });
    await s.login();
    const gate = deferred<Response>(); s.onToken(() => gate.promise);
    const a = s.session.fetch("https://mcp.contoso.test/mcp");
    const b = s.session.fetch("https://mcp.contoso.test/mcp");
    await vi.waitFor(() => expect(s.calls.filter((c) => c.url.endsWith("/token"))).toHaveLength(2));
    gate.resolve(json({ access_token: "new", token_type: "Bearer", expires_in: 3600 }));
    await Promise.all([a, b]);
    expect(JSON.parse(s.saved()!).tokens).toMatchObject({ access_token: "new", refresh_token: "refresh-private" });
    expect(s.calls.filter((c) => c.url.includes(".well-known"))).toHaveLength(1);
  });

  it("renouvelle sur 401, puis demande une reconnexion si le serveur refuse encore, sans redécouverte", async () => {
    const s = await setup(); await s.login();
    s.onMcp(() => new Response(null, { status: 401 }));
    s.setTokens({ access_token: "renewed", refresh_token: "rotated", token_type: "Bearer", expires_in: 3600 });
    await expect(s.session.fetch("https://mcp.contoso.test/mcp")).rejects.toThrow(/Connexion nécessaire/);
    expect(s.session.connected).toBe(false); expect(s.saved()).toBeUndefined();
    expect(s.calls.filter((c) => c.url.endsWith("/token"))).toHaveLength(2);
    expect(s.calls.filter((c) => c.url.includes(".well-known"))).toHaveLength(1);
  });

  it("un ancien 401 livré après logout et nouvelle connexion ne renouvelle ni n'efface la nouvelle session", async () => {
    const s = await setup(); await s.login();
    const gate = deferred<Response>(); s.onMcp(() => gate.promise);
    const old = s.session.fetch("https://mcp.contoso.test/mcp"); void old.catch(() => {});
    await vi.waitFor(() => expect(s.calls.filter((c) => new Headers(c.init?.headers).has("authorization"))).toHaveLength(1));
    s.session.logout(); s.onMcp(undefined);
    s.setTokens({ access_token: "new-session", refresh_token: "new-refresh", token_type: "Bearer", expires_in: 3600 });
    await s.login(); const saved = s.saved();
    gate.resolve(new Response(null, { status: 401 }));
    await expect(old).rejects.toThrow(TextError);
    expect(s.saved()).toBe(saved); expect(s.session.connected).toBe(true);
    expect(s.calls.filter((c) => c.url.endsWith("/token"))).toHaveLength(2);
  });

  it("les 401 concurrents d'un ancien jeton partagent le refresh et utilisent le jeton tourné", async () => {
    const s = await setup(); await s.login();
    s.onMcp((init) => new Headers(init?.headers).get("authorization") === "Bearer access-private" ? new Response(null, { status: 401 }) : json({ ok: true }));
    s.setTokens({ access_token: "rotated", refresh_token: "refresh-rotated", token_type: "Bearer", expires_in: 3600 });
    await Promise.all([s.session.fetch("https://mcp.contoso.test/mcp"), s.session.fetch("https://mcp.contoso.test/mcp")]);
    expect(s.calls.filter((c) => c.url.endsWith("/token"))).toHaveLength(2);
    expect(s.saved()).toContain("refresh-rotated");
  });

  it("sans refresh token expiré et sur refus du refresh, demande un nouveau clic sans révéler le corps d'erreur", async () => {
    const s = await setup();
    s.setTokens({ access_token: "old", token_type: "Bearer", expires_in: 1 }); await s.login();
    await expect(s.session.fetch("https://mcp.contoso.test/mcp")).rejects.toThrow(/Connexion nécessaire/);
    expect(s.saved()).toBeUndefined();
    s.setTokens({ access_token: "old", refresh_token: "refresh-private", token_type: "Bearer", expires_in: 1 }); await s.login();
    s.onToken(async () => json({ error: "invalid_grant", error_description: "secret-provider-private" }, 400));
    await expect(s.session.fetch("https://mcp.contoso.test/mcp")).rejects.toThrow(/Connexion nécessaire/);
    expect(s.saved()).toBeUndefined();
    expect(JSON.stringify(s.session.error) ?? "").not.toContain("secret-provider-private");
  });

  it("conserve la session sur 503, 429, timeout ou panne réseau et réessaie avec le même refresh", async () => {
    for (const failure of [
      () => json({ error: "server_error", error_description: "private-server-body" }, 503),
      () => json({ error: "server_error", error_description: "private-server-body" }, 400),
      () => json({ error: "invalid_grant", error_description: "private-server-body" }, 503),
      () => json({ error: "temporarily_unavailable", error_description: "private-server-body" }, 400),
      () => json({ error: "too_many_requests", error_description: "private-server-body" }, 429),
      () => json({ error: "too_many_requests", error_description: "private-server-body" }, 400),
      () => { throw new DOMException("private-timeout-details", "TimeoutError"); },
      () => { throw new TypeError("private-network-details"); },
    ]) {
      const s = await setup();
      s.setTokens({ access_token: "old", refresh_token: "refresh-private", token_type: "Bearer", expires_in: 1 });
      await s.login(); const saved = s.saved();
      s.onToken(async () => failure());
      const a = s.session.fetch("https://mcp.contoso.test/mcp");
      const b = s.session.fetch("https://mcp.contoso.test/mcp");
      void b.catch(() => {});
      await expect(a).rejects.toMatchObject({ text: { fr: expect.stringContaining("temporairement"), en: expect.stringContaining("temporarily") } });
      await expect(b).rejects.toThrow(TextError);
      expect(s.saved()).toBe(saved); expect(s.session.connected).toBe(true);
      expect(JSON.stringify(s.session.error)).not.toMatch(/private-server-body|private-timeout-details|private-network-details/);
      expect(s.calls.filter((c) => c.url.endsWith("/token"))).toHaveLength(2);
      s.onToken(async (params) => {
        expect(params.get("refresh_token")).toBe("refresh-private");
        return json({ access_token: "recovered", token_type: "Bearer", refresh_token: "rotated", expires_in: 3600 });
      });
      await s.session.fetch("https://mcp.contoso.test/mcp");
      expect(JSON.parse(s.saved()!).tokens.access_token).toBe("recovered");
      expect(s.session.error).toBeUndefined();
      expect(s.calls.filter((c) => c.url.endsWith("/token"))).toHaveLength(3);
      expect(s.calls.filter((c) => c.url.includes(".well-known"))).toHaveLength(1);
      expect(s.calls.filter((c) => c.url.endsWith("/token")).every((c) => (c.init as RequestInit & { timeoutMs: number }).timeoutMs === 30_000)).toBe(true);
    }
  });

  it("un refus définitif de client ou de grant supprime toujours la session", async () => {
    for (const error of ["invalid_grant", "invalid_client", "unauthorized_client", "access_denied"]) {
      const s = await setup();
      s.setTokens({ access_token: "old", refresh_token: "refresh-private", token_type: "Bearer", expires_in: 1 });
      await s.login();
      s.onToken(async () => json({ error, error_description: "private-provider-body" }, 400));
      await expect(s.session.fetch("https://mcp.contoso.test/mcp")).rejects.toThrow(/Connexion nécessaire/);
      expect(s.saved()).toBeUndefined(); expect(s.session.connected).toBe(false);
    }
  });

  it("un refresh tardif après logout ou arrêt ne ressuscite pas la session", async () => {
    for (const stop of [false, true]) {
      const s = await setup();
      s.setTokens({ access_token: "old", refresh_token: "refresh-private", token_type: "Bearer", expires_in: 1 }); await s.login();
      const saved = s.saved();
      const gate = deferred<Response>(); s.onToken(() => gate.promise);
      const work = s.session.fetch("https://mcp.contoso.test/mcp");
      void work.catch(() => {});
      await vi.waitFor(() => expect(s.calls.filter((c) => c.url.endsWith("/token"))).toHaveLength(2));
      if (stop) s.session.stop(); else s.session.logout();
      gate.resolve(json({ access_token: "late", refresh_token: "late-refresh", token_type: "Bearer", expires_in: 3600 }));
      await expect(work).rejects.toThrow(TextError);
      expect(s.saved()).toBe(stop ? saved : undefined);
      expect(s.saved() ?? "").not.toContain("late-refresh");
    }
  });

  it("ne transmet aucun credential vers une autre origine MCP ou une redirection de token", async () => {
    const s = await setup(); await s.login();
    const n = s.calls.length;
    await expect(s.session.fetch("https://evil.test/mcp")).rejects.toThrow(TextError);
    expect(s.calls).toHaveLength(n);
    s.onMcp(() => new Response(null, { status: 401 }));
    s.onToken(async () => new Response(null, { status: 302, headers: { Location: "https://evil.test/token" } }));
    await expect(s.session.fetch("https://mcp.contoso.test/mcp")).rejects.toThrow(TextError);
    expect(s.session.connected).toBe(true);
    expect(s.calls.some((c) => c.url.includes("evil.test"))).toBe(false);
  });

  it("un échec temporaire tardif après logout ou arrêt ne change pas leur état", async () => {
    for (const stop of [false, true]) {
      const s = await setup();
      s.setTokens({ access_token: "old", refresh_token: "refresh-private", token_type: "Bearer", expires_in: 1 });
      await s.login(); const saved = s.saved();
      const gate = deferred<Response>(); s.onToken(() => gate.promise);
      const work = s.session.fetch("https://mcp.contoso.test/mcp"); void work.catch(() => {});
      await vi.waitFor(() => expect(s.calls.filter((c) => c.url.endsWith("/token"))).toHaveLength(2));
      if (stop) s.session.stop(); else s.session.logout();
      gate.resolve(json({ error: "server_error" }, 503));
      await expect(work).rejects.toThrow(TextError);
      expect(s.saved()).toBe(stop ? saved : undefined); expect(s.session.error).toBeUndefined();
    }
  });

  it("refuse les métadonnées absentes, PKCE incompatible, issuer substitué et endpoints dangereux", async () => {
    for (const patch of [
      { issuer: "https://evil.test" }, { authorization_endpoint: "javascript:alert(1)" },
      { token_endpoint: "http://evil.test/token" }, { code_challenge_methods_supported: ["plain"] },
      { response_types_supported: ["token"] },
    ]) {
      const s = await setup(); s.setMetadata({ ...metadata(), ...patch });
      await expect(s.session.login()).rejects.toThrow(TextError);
      expect(s.calls.some((c) => c.url.endsWith("/token"))).toBe(false);
    }
    const s = await setup(); s.http.mockImplementation(async () => json({}, 404));
    await expect(s.session.login()).rejects.toThrow(/métadonnées OAuth compatibles/);
    expect(s.session.pending).toBe(false);
  });

  it("une découverte annulée ou remplacée ne rend pas une page tardive", async () => {
    const s = await setup(); const gate = deferred<Response>();
    s.http.mockImplementationOnce(() => gate.promise);
    const old = s.session.login(); void old.catch(() => {});
    s.session.logout(); gate.resolve(new Response(null, { status: 401 }));
    await expect(old).rejects.toThrow(TextError);
    expect(s.session.pending).toBe(false); expect(s.saved()).toBeUndefined();
    await s.login(); expect(s.session.connected).toBe(true);
  });

  it("un état sauvegardé corrompu est abandonné sans réseau", async () => {
    const s = await setup();
    s.secrets.set("tools/entry/oauth/server/session", "{invalid");
    expect(s.create().connected).toBe(false);
    expect(s.saved()).toBeUndefined(); expect(s.calls).toHaveLength(0);
  });
});

describe("OAuth MCP : callback et annulation", () => {
  it("valide state, chemin, Host, issuer et unicité ; un retour invalide ne consomme pas le bon retour", async () => {
    const s = await setup(); const login = await s.session.login(); const u = new URL(login.url);
    const cb = new URL(u.searchParams.get("redirect_uri")!);
    cb.searchParams.set("code", "private-code"); cb.searchParams.set("state", "wrong-state");
    expect((await fetch(cb)).status).toBe(400);
    cb.searchParams.set("state", u.searchParams.get("state")!);
    const wrongPath = new URL(cb); wrongPath.pathname = "/other";
    expect((await fetch(wrongPath)).status).toBe(400);
    const hostStatus = await new Promise<number | undefined>((ok, ko) => {
      request(cb, { headers: { Host: "evil.test" } }, (r) => { r.resume(); ok(r.statusCode); }).on("error", ko).end();
    });
    expect(hostStatus).toBe(400);
    cb.searchParams.set("iss", "https://evil.test"); expect((await fetch(cb)).status).toBe(400);
    cb.searchParams.delete("iss"); cb.searchParams.append("code", "second"); expect((await fetch(cb)).status).toBe(400);
    cb.searchParams.set("code", "private-code"); cb.searchParams.set("iss", "https://issuer.contoso.test");
    const response = await fetch(cb); expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).not.toContain("private-code");
    await login.done; expect(s.session.connected).toBe(true);
  });

  it("gère le refus fournisseur sans répercuter error_description", async () => {
    const s = await setup(); const login = await s.session.login(); const u = new URL(login.url);
    const cb = new URL(u.searchParams.get("redirect_uri")!);
    cb.searchParams.set("state", u.searchParams.get("state")!); cb.searchParams.set("error", "access_denied"); cb.searchParams.set("error_description", "private-provider-text");
    await fetch(cb); await expect(login.done).rejects.toThrow(/refusée/);
    expect(s.session.error).toMatchObject({ fr: expect.stringContaining("refusée"), en: expect.stringContaining("refused") });
    expect(JSON.stringify(s.session.error)).not.toContain("private-provider-text");
    expect(s.session.pending).toBe(false); expect(s.session.connected).toBe(false);
  });

  it("logout, arrêt et expiration ferment le callback ; code tardif sans effet", async () => {
    for (const stop of [false, true]) {
      const s = await setup(); const login = await s.session.login();
      if (stop) s.session.stop(); else s.session.logout();
      await expect(login.done).rejects.toThrow(/annulée|expirée/);
      expect(s.session.pending).toBe(false); expect(s.saved()).toBeUndefined();
      expect(s.calls.some((c) => c.url.endsWith("/token"))).toBe(false);
    }
    const s = await setup(); const cb = await listenForCode(s.ctx, callbackUrl(s.config.redirectUrl), "state", "https://issuer.contoso.test", new AbortController().signal, 10);
    await expect(cb.code).rejects.toThrow(/annulée|expirée/);
    await expect(fetch(s.config.redirectUrl)).rejects.toThrow();
  });

  it("un échange du code tardif après logout ne sauvegarde aucun jeton", async () => {
    const s = await setup(); const gate = deferred<Response>(); s.onToken(() => gate.promise);
    const login = await s.session.login(); const u = new URL(login.url);
    const cb = new URL(u.searchParams.get("redirect_uri")!); cb.searchParams.set("state", u.searchParams.get("state")!); cb.searchParams.set("code", "code");
    await fetch(cb);
    await vi.waitFor(() => expect(s.calls.some((c) => c.url.endsWith("/token"))).toBe(true));
    s.session.logout(); gate.resolve(json({ access_token: "late", token_type: "Bearer" }));
    await expect(login.done).rejects.toThrow(TextError); expect(s.saved()).toBeUndefined();
  });

  it("un port occupé donne une erreur actionnable et ne laisse pas l'attente active", async () => {
    const s = await setup(); const server = createServer();
    await new Promise<void>((ok) => server.listen(Number(new URL(s.config.redirectUrl).port), "127.0.0.1", ok));
    cleanups.push(() => new Promise<void>((ok) => server.close(() => ok())));
    await expect(s.session.login()).rejects.toThrow(/port est libre/); expect(s.session.pending).toBe(false);
  });

  it("l'annulation pendant la mise en écoute ne laisse aucune attente ni port ouvert", async () => {
    const s = await setup(); const ac = new AbortController();
    const pending = listenForCode(s.ctx, callbackUrl(s.config.redirectUrl), "state", "https://issuer.contoso.test", ac.signal);
    ac.abort();
    await expect(pending).rejects.toThrow(TextError);
    await expect(fetch(s.config.redirectUrl)).rejects.toThrow();
  });
});
