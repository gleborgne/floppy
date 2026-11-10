// Parcours complet par le catalogue : OAuth HTTP et MCP simulés sur la boucle locale.
import { afterEach, expect, it, vi } from "vitest";
import { createServer, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kernel, MemoryAudit, MemorySecrets, SECRET_SET } from "@floppy/core";
import type { McpEndpoint } from "@floppy/contracts";
import plugin from "../src/index.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });
const json = (res: ServerResponse, body: unknown, status = 200) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };

async function fixture(base = false) {
  const secrets = new MemorySecrets(); const audit = new MemoryAudit(); const logs: unknown[] = [];
  let origin = "";
  let issued = 0;
  let mcpCalls = 0;
  let blockTools: (() => void) | undefined;
  let toolsWaiting = false;
  let rejectAccess = false;
  const tokenFailures: (number | "network")[] = [];
  let tokenTimeout = false;
  const authBodies: URLSearchParams[] = [];
  const http = createServer(async (req, res) => {
    const u = new URL(req.url!, origin);
    if (u.pathname === "/metadata") return json(res, { resource: origin, authorization_servers: [origin] });
    if (u.pathname === "/.well-known/oauth-authorization-server") return json(res, {
      issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`,
      response_types_supported: ["code"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["client_secret_post"],
    });
    if (u.pathname === "/token") {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      authBodies.push(new URLSearchParams(Buffer.concat(chunks).toString()));
      const failure = tokenFailures.shift();
      if (failure === "network") { req.socket.destroy(); return; }
      if (failure) return json(res, { error: failure === 429 ? "too_many_requests" : "server_error", error_description: "private-token-failure" }, failure);
      issued++;
      rejectAccess = false;
      return json(res, { access_token: `access-private-${issued}`, refresh_token: `refresh-private-${issued}`, token_type: "Bearer", expires_in: 3600 });
    }
    if (u.pathname === "/mcp") {
      mcpCalls++;
      if (rejectAccess || req.headers.authorization !== `Bearer access-private-${issued}` || issued === 0) {
        res.setHeader("WWW-Authenticate", `Bearer resource_metadata="${origin}/metadata"`);
        return json(res, { error: "unauthorized" }, 401);
      }
      if (req.method !== "POST") { res.writeHead(405).end(); return; }
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString()) as { id?: string | number; method: string };
      if (body.id === undefined) { res.writeHead(202).end(); return; }
      let result: unknown;
      if (body.method === "initialize") result = { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "simulation", version: "1" } };
      else if (body.method === "tools/list") {
        if (blockTools) { toolsWaiting = true; await new Promise<void>((ok) => { blockTools = ok; }); }
        result = { tools: [{ name: "contoso_read", description: "Lit la simulation.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }] };
      } else result = { content: [{ type: "text", text: "résultat simulé" }] };
      return json(res, { jsonrpc: "2.0", id: body.id, result });
    }
    json(res, {}, 404);
  });
  await new Promise<void>((ok) => http.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
  cleanups.push(() => new Promise<void>((ok) => { blockTools?.(); http.closeAllConnections(); http.close(() => ok()); }));
  const portServer = createServer(); await new Promise<void>((ok) => portServer.listen(0, "127.0.0.1", ok));
  const callbackPort = (portServer.address() as { port: number }).port;
  await new Promise<void>((ok) => portServer.close(() => ok()));
  const redirectUrl = `http://127.0.0.1:${callbackPort}/oauth/callback`;
  const home = mkdtempSync(join(tmpdir(), "oauth-items-"));
  const config = { port: 0, servers: base ? { contoso: { url: `${origin}/mcp`, auth: { type: "oauth", clientId: "client", redirectUrl, scopes: ["read"] } } } : {} };
  const installed: typeof plugin = {
    ...plugin,
    apply(ctx, cfg) {
      return plugin.apply({ ...ctx, fetch: (url, init) => {
        if (tokenTimeout && new URL(String(url)).pathname === "/token") {
          tokenTimeout = false;
          authBodies.push(new URLSearchParams(String(init?.body)));
          expect(init?.timeoutMs).toBe(30_000);
          return Promise.reject(new DOMException("private-timeout-details", "TimeoutError"));
        }
        return ctx.fetch(url, init);
      } }, cfg);
    },
  };
  const start = async () => {
    const kernel = new Kernel({ home, secrets, audit, logger: (...args) => logs.push(args), plugins: [installed] });
    cleanups.push(() => kernel.stopAll());
    await kernel.applyConfig({ plugins: [{ id: "tools", plugin: "tools", config }] });
    await kernel.service<McpEndpoint>("mcp")!.connected?.();
    return kernel;
  };
  let k = await start();
  const run = (op: Record<string, unknown>, via: "ui" | "voice" | "cli" = "ui") => k.items.run({ provider: "connectors", ...op } as never, via);
  const item = async () => (await k.items.provider("connectors")!.list()).find((i) => i.id === "contoso")!;
  const form = { label: "Contoso", connection: "oauth", url: `${origin}/mcp`, clientId: "client", clientSecret: "client-secret-private", scopes: ["read"], redirectUrl, trustAnnotations: true };
  const add = () => run({ op: "add", kind: "mcp-remote", values: form });
  const callback = async (reply: { open?: string }, extra: Record<string, string> = {}) => {
    const auth = new URL(reply.open!);
    const cb = new URL(auth.searchParams.get("redirect_uri")!);
    cb.searchParams.set("state", auth.searchParams.get("state")!); cb.searchParams.set("code", "private-code");
    for (const [key, value] of Object.entries(extra)) cb.searchParams.set(key, value);
    return fetch(cb);
  };
  const login = async () => {
    const reply = await run({ op: "action", id: "contoso", action: "login" });
    expect(reply.ok).toBe(true); expect(reply.open).toBeTruthy();
    await callback(reply);
    await vi.waitFor(async () => expect((await item()).status).toBe("ok"));
    return reply;
  };
  return {
    get k() { return k; }, run, item, add, callback, login, form, home, secrets, audit, logs, authBodies,
    mcpCalls: () => mcpCalls,
    failRefresh: (failure: number | "network" | "timeout") => { rejectAccess = true; if (failure === "timeout") tokenTimeout = true; else tokenFailures.push(failure); },
    toolsWaiting: () => toolsWaiting,
    restart: async () => { await k.stopAll(); k = await start(); },
    holdTools: () => { blockTools = () => {}; },
    unblockTools: () => { blockTools?.(); blockTools = undefined; },
    file: () => readFileSync(join(home, "items", "tools.json"), "utf8"),
  };
}

it("config OAuth au démarrage : signale la connexion nécessaire sans réseau ni ouverture du navigateur", async () => {
  const s = await fixture(true);
  expect(s.mcpCalls()).toBe(0);
  expect((await s.item()).statusText).toMatchObject({ fr: expect.stringContaining("Connexion nécessaire"), en: expect.stringContaining("Sign-in required") });
  expect((await s.item()).actions?.map((a) => a.id)).toEqual(["login", "logout"]);
  expect(s.k.tools.list().some((t) => t.name === "contoso_read")).toBe(false);
  expect((await s.run({ op: "action", id: "contoso", action: "login" }, "voice")).ok).toBe(false);
  expect(s.mcpCalls()).toBe(0);
});

it("formulaire, clic, callback, outils MCP, redémarrage et logout ; les secrets ne sortent jamais du trousseau", async () => {
  const s = await fixture();
  expect(await s.add()).toMatchObject({ ok: true, id: "contoso" });
  expect(s.mcpCalls()).toBe(0);
  const item = await s.item();
  expect(item.values!.clientSecret).toBe(SECRET_SET);
  expect(s.secrets.get("tools/contoso/oauthClientSecret")).toBe("client-secret-private");
  await s.login();
  expect(s.authBodies[0]!.get("client_secret")).toBe("client-secret-private");
  expect(await s.k.tools.call("contoso_read", {})).toMatchObject({ status: "done", text: "résultat simulé" });
  const serialized = JSON.stringify([s.file(), await s.item(), s.audit.records, s.logs]);
  expect(serialized).not.toMatch(/client-secret-private|access-private|refresh-private|private-code/);
  await s.restart();
  expect((await s.item()).status).toBe("ok");
  expect(s.authBodies).toHaveLength(1);
  expect(await s.run({ op: "action", id: "contoso", action: "logout" })).toMatchObject({ ok: true });
  expect(s.secrets.has("tools/tools/oauth/contoso/session")).toBe(false);
  expect(s.k.tools.list().some((t) => t.name === "contoso_read")).toBe(false);
  expect((await s.item()).statusText).toMatchObject({ fr: expect.stringContaining("Connexion nécessaire") });
  await s.k.settings.change("ui_language", "en", "ui");
  const test = await s.run({ op: "test", kind: "mcp-remote", values: s.form, id: "contoso" });
  expect(test).toMatchObject({ ok: false, text: expect.stringContaining("Save the connector") });
  const reply = await s.run({ op: "action", id: "contoso", action: "login" });
  expect(reply.text).toContain("The sign-in page");
  await s.run({ op: "action", id: "contoso", action: "logout" });
  await expect(s.callback(reply)).rejects.toThrow();
});

it("modifier la config ou le secret invalide la session ; supprimer efface aussi le secret client", async () => {
  const s = await fixture(); await s.add(); await s.login();
  expect((await s.run({ op: "update", id: "contoso", values: { ...(await s.item()).values, clientId: "other" } })).ok).toBe(true);
  expect(s.secrets.has("tools/tools/oauth/contoso/session")).toBe(false);
  expect(s.k.tools.list().some((t) => t.name === "contoso_read")).toBe(false);
  await s.login();
  await s.run({ op: "update", id: "contoso", values: { ...(await s.item()).values, clientSecret: "changed-secret-private" } });
  expect(s.secrets.has("tools/tools/oauth/contoso/session")).toBe(false);
  expect(s.file()).not.toContain("changed-secret-private");
  const pending = await s.run({ op: "action", id: "contoso", action: "login" });
  await s.run({ op: "remove", id: "contoso" });
  await expect(s.callback(pending)).rejects.toThrow();
  expect(s.secrets.has("tools/contoso/oauthClientSecret")).toBe(false);
  expect((await s.k.items.provider("connectors")!.list())).toHaveLength(0);
});

it("désactiver ou arrêter annule une tentative ; rallumer ne lance pas le navigateur", async () => {
  const s = await fixture(); await s.add();
  const reply = await s.run({ op: "action", id: "contoso", action: "login" });
  await s.run({ op: "enable", id: "contoso", on: false });
  await expect(s.callback(reply)).rejects.toThrow();
  expect((await s.item()).enabled).toBe(false);
  expect((await s.run({ op: "enable", id: "contoso", on: true })).open).toBeUndefined();
  const second = await s.run({ op: "action", id: "contoso", action: "login" });
  await s.k.stopAll();
  await expect(s.callback(second)).rejects.toThrow();
  expect(s.authBodies).toHaveLength(0);
});

it("logout pendant l'initialisation MCP ferme la connexion sans réinscrire les outils tardifs", async () => {
  const s = await fixture(); await s.add();
  s.holdTools();
  const reply = await s.run({ op: "action", id: "contoso", action: "login" });
  await s.callback(reply);
  await vi.waitFor(() => expect(s.toolsWaiting()).toBe(true));
  const logout = s.run({ op: "action", id: "contoso", action: "logout" });
  await expect(logout).resolves.toMatchObject({ ok: true });
  s.unblockTools();
  expect(s.k.tools.list().some((t) => t.name === "contoso_read")).toBe(false);
  expect(s.secrets.has("tools/tools/oauth/contoso/session")).toBe(false);
});

it("un refresh temporairement indisponible reste réessayable par le vrai transport MCP, sans consentement", async () => {
  const s = await fixture(); await s.add(); await s.login();
  for (const failure of [503, 429, "network", "timeout"] as const) {
    const saved = s.secrets.get("tools/tools/oauth/contoso/session")!;
    const refreshToken = JSON.parse(saved).tokens.refresh_token as string;
    const before = s.authBodies.length;
    s.failRefresh(failure);
    const failed = await s.k.tools.call("contoso_read", {});
    expect(failed).toMatchObject({ status: "failed", text: expect.stringContaining("temporairement") });
    expect(s.secrets.get("tools/tools/oauth/contoso/session")).toBe(saved);
    expect(s.k.tools.list().some((t) => t.name === "contoso_read")).toBe(true);
    expect((await s.item()).statusText).toMatchObject({ fr: expect.stringContaining("temporairement"), en: expect.stringContaining("temporarily") });
    expect(await s.k.tools.call("contoso_read", {})).toMatchObject({ status: "done", text: "résultat simulé" });
    expect(s.authBodies.slice(before).map((p) => [p.get("grant_type"), p.get("refresh_token")])).toEqual([
      ["refresh_token", refreshToken], ["refresh_token", refreshToken],
    ]);
    expect((await s.item()).status).toBe("ok");
  }
  expect(s.audit.records.filter((r) => r.kind === "catalog" && r.action === "login")).toHaveLength(1);
  expect(JSON.stringify([s.audit.records, s.logs, await s.item()])).not.toMatch(/private-token-failure|private-timeout-details/);
});

it("après un échec de refresh au démarrage, rallumer reconnecte le MCP avec la session conservée", async () => {
  const s = await fixture(); await s.add(); await s.login();
  const stored = JSON.parse(s.secrets.get("tools/tools/oauth/contoso/session")!);
  stored.expiresAt = 0;
  const saved = JSON.stringify(stored);
  s.secrets.set("tools/tools/oauth/contoso/session", saved);
  const before = s.authBodies.length;
  s.failRefresh(503);
  await s.restart();
  expect((await s.item()).statusText).toMatchObject({ fr: expect.stringContaining("temporairement") });
  expect(s.secrets.get("tools/tools/oauth/contoso/session")).toBe(saved);
  const retry = await s.run({ op: "enable", id: "contoso", on: true });
  expect(retry.ok).toBe(true); expect(retry.open).toBeUndefined();
  expect((await s.item()).status).toBe("ok");
  expect(await s.k.tools.call("contoso_read", {})).toMatchObject({ status: "done", text: "résultat simulé" });
  expect(s.authBodies.slice(before).map((p) => p.get("refresh_token"))).toEqual([stored.tokens.refresh_token, stored.tokens.refresh_token]);
  expect(s.audit.records.filter((r) => r.kind === "catalog" && r.action === "login")).toHaveLength(1);
});
