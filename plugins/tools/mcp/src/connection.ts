// Une connexion = un connecteur ouvert : serveur MCP (stdio ou HTTP) ou commande transformée en outil.
// Ouvrir, fermer et filtrer les outils se font à chaud, pour un seul connecteur à la fois.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { errorText, imageLogo, itemSecret, slugify, T, TextError, tr, type Context, type ItemSecret, type Level, type Rule, type Text, type ToolDef, type ToolOutput, type ToolResult } from "@floppy/core";
import { resolveLevel, type LevelSetting } from "./levels.ts";
import { azTokenProvider, bearerFetch, runAz, type HttpFetch } from "./azcli.ts";
import { oauthError, signInRequired, type McpOAuth } from "./oauth.ts";
import type { OAuthConfig } from "./oauth-config.ts";

/** Ce qu'un connecteur est, une fois les valeurs de la config et de l'utilisateur fusionnées. */
export interface Spec {
  kind: "mcp-local" | "mcp-remote" | "command";
  label?: string;
  command?: string;
  args: string[];
  env: Record<string, string>;
  cwd?: string;
  url?: string;
  headers: Record<string, string>;
  auth?: { type: "azcli"; resource: string } | { type: "token" } | OAuthConfig;
  cloud: boolean;
  levels: Record<string, LevelSetting>;
  /**
   * Serveur distant : croire ses outils « lecture seule » (readOnlyHint), donc sans accord. Défaut : non, un serveur
   * distant pourrait mentir. Un serveur local (la commande de l'utilisateur) est cru.
   */
  trustAnnotations?: boolean;
  include?: string[];
  exclude: string[];
  /** Nom de la variable d'environnement dont la valeur est un secret (rangée dans ctx.secrets). */
  secretEnvName?: string;
  /** Note pour le cerveau, ajoutée à la description de chaque outil (ex. comment faire l'adresse web d'une PR). */
  note?: string;
  // Type « commande »
  description?: string;
  level?: Level;
  timeoutS?: number;
}

export interface RawTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  level: Level;
  rule?: Rule;
}

export interface Opened {
  tools: RawTool[];
  /** Icône que le serveur envoie (serverInfo.icons), en adresse data:image/… seulement (rien n'est téléchargé). */
  icon?: string;
  /** Le texte peut être en français et en anglais (le noyau choisit la langue). */
  call(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolOutput>;
  close(): Promise<void>;
}

export const secretName = (id: string, what: "env" | "token" | "oauthClientSecret"): string => `tools/${id}/${what}`;
/** Les deux secrets possibles d'un connecteur : variable d'environnement (local) ou jeton (distant). */
export const connectorSecrets = (ctx: Pick<Context, "secrets">): Record<"env" | "token" | "oauthClientSecret", ItemSecret> => ({
  env: itemSecret(ctx, (id) => secretName(id, "env")),
  token: itemSecret(ctx, (id) => secretName(id, "token")),
  oauthClientSecret: itemSecret(ctx, (id) => secretName(id, "oauthClientSecret")),
});

/** Message d'une erreur : bilingue quand c'est une TextError. */
export function errText(e: unknown): Text {
  return errorText(e);
}

/** Texte bilingue construit autour d'un autre texte (ex. une erreur). */
export function wrap(inner: Text, fr: (s: string) => string, en: (s: string) => string): Text {
  return T(fr(tr(inner, "fr")), en(tr(inner, "en")));
}

const MAX_OUT = 4000;

/** Nom d'outil valable pour un modèle : lettres, chiffres, soulignés. */
export function toolNameOf(label: string): string {
  return slugify(label, "_").slice(0, 60) || "commande";
}

export function clipOut(s: string): string {
  const t = s.trim();
  return t.length > MAX_OUT ? t.slice(0, MAX_OUT) + "\n[sortie tronquée]" : t;
}

/** Erreur (en français, pour le modèle) si `texte` remplirait tout un argument en commençant par « - » : injection d'option. */
export function textError(args: string[], texte: string): string | undefined {
  if (args.includes("{text}") && texte.trimStart().startsWith("-")) {
    return "Le texte ne doit pas commencer par « - » (il serait pris pour une option de la commande). Reformule sans tiret au début.";
  }
  return undefined;
}

/** Remplace `{text}` dans chaque argument (sans shell : pas d'injection possible). */
export function fillArgs(args: string[], texte: string): string[] {
  return args.map((a) => a.split("{text}").join(texte));
}

function commandTool(spec: Spec, id: string, exec: Context["exec"] | undefined): { tool: RawTool; run: Opened["call"] } {
  const name = toolNameOf(spec.label ?? id);
  const takesText = spec.args.some((a) => a.includes("{text}"));
  const timeout = Math.max(1, spec.timeoutS ?? 30) * 1000;
  const tool: RawTool = {
    name,
    description: spec.description || `Lance la commande ${spec.command}.`,
    inputSchema: takesText
      ? { type: "object", properties: { text: { type: "string", description: "Texte donné à la commande." } }, required: ["text"] }
      : { type: "object", properties: {} },
    level: spec.level ?? "write", // sans choix explicite : avec accord
  };
  const run: Opened["call"] = (_n, args, signal) => new Promise<ToolOutput>((ok) => {
    const texte = typeof args.text === "string" ? args.text : "";
    const bad = textError(spec.args, texte);
    if (bad) return ok({ status: "failed", text: bad });
    if (!exec) return ok({ status: "failed", text: T("Commande indisponible (plugin arrêté).", "Command unavailable (plugin stopped).") });
    // Par ctx.exec : sans shell, avec un délai, arrêtée avec le plugin.
    exec(spec.command!, fillArgs(spec.args, texte), {
      timeoutMs: timeout, maxBuffer: 4 * 1024 * 1024, allowFailure: true,
      ...(spec.cwd ? { cwd: spec.cwd } : {}), ...(signal ? { signal } : {}),
    }).then((r) => {
      const out = clipOut(`${r.stdout}${r.stderr ? `${r.stdout ? "\n" : ""}${r.stderr}` : ""}`);
      if (r.code === 0) return ok({ status: "done", text: out || "(pas de sortie)" });
      ok({ status: "failed", text: out || T(`La commande a échoué (code ${r.code}).`, `The command failed (code ${r.code}).`) });
    }, (e: unknown) => {
      const msg = e instanceof Error ? e.message : String(e);
      ok({ status: "failed", text: /délai dépassé/.test(msg)
        ? T(`Délai dépassé (${timeout / 1000} s).`, `Timed out (${timeout / 1000} s).`)
        : T(`La commande a échoué : ${msg}`, `The command failed: ${msg}`) });
    });
  });
  return { tool, run };
}

/**
 * Borne d'une requête HTTP vers un serveur MCP distant, flux compris : la connexion garde un flux ouvert (notifications)
 * et une réponse d'outil peut venir en flux. 1 h, bien au-delà du délai d'un outil ; le SDK rouvre seul un flux coupé.
 */
export const MCP_HTTP_TIMEOUT_MS = 3_600_000;

function makeTransport(spec: Spec, secret: string | undefined, onStderr: (s: string) => void, exec: Context["exec"] | undefined, http: Context["fetch"] | undefined, oauth?: McpOAuth, signal?: AbortSignal): Transport {
  if (spec.url) {
    const az = (r: string) => (exec ? runAz(r, exec) : Promise.reject(new TextError(T("az indisponible (plugin arrêté)", "az unavailable (plugin stopped)"))));
    // Sans `http` (essai hors contexte) : le SDK utilise son propre fetch.
    const viaCtx: HttpFetch | undefined = http ? (url, init) => http(url, { ...init, timeoutMs: MCP_HTTP_TIMEOUT_MS, signal: AbortSignal.any([...(signal ? [signal] : []), ...(init?.signal ? [init.signal] : [])]) }) : undefined;
    const fetchOpt = spec.auth?.type === "oauth" ? oauth?.fetch : spec.auth?.type === "azcli" && viaCtx ? bearerFetch(azTokenProvider(spec.auth.resource, az), viaCtx) : viaCtx;
    const headers = { ...spec.headers, ...(spec.auth?.type === "token" && secret ? { Authorization: `Bearer ${secret}` } : {}) };
    return new StreamableHTTPClientTransport(new URL(spec.url), { requestInit: { headers }, ...(fetchOpt ? { fetch: fetchOpt } : {}) });
  }
  const t = new StdioClientTransport({
    command: spec.command!,
    args: spec.args,
    env: { ...getDefaultEnvironment(), PYTHONUTF8: "1", ...spec.env, ...(spec.secretEnvName && secret ? { [spec.secretEnvName]: secret } : {}) },
    ...(spec.cwd ? { cwd: spec.cwd } : {}),
    stderr: "pipe",
  });
  t.stderr?.on("data", (d: Buffer) => onStderr(d.toString()));
  return t;
}

/** Délai pour se connecter et lister les outils d'un serveur MCP. */
export const CONNECT_TIMEOUT_MS = 30_000;

/** Ouvre un connecteur (sans rien enregistrer dans le registre d'outils). */
export async function open(
  id: string, spec: Spec, secret: string | undefined,
  hooks: { onStderr?: (s: string) => void; onClose?: () => void; timeoutMs?: number; exec?: Context["exec"]; fetch?: Context["fetch"]; oauth?: McpOAuth; signal?: AbortSignal } = {},
): Promise<Opened> {
  if (spec.kind === "command") {
    if (!spec.command) throw new TextError(T("commande manquante", "missing command"));
    const { tool, run } = commandTool(spec, id, hooks.exec);
    return { tools: [tool], call: run, close: async () => {} };
  }
  if (spec.auth?.type === "token" && !secret) throw new TextError(T("jeton manquant", "missing token"));
  if (spec.auth?.type === "oauth" && !hooks.oauth?.connected) throw signInRequired();
  const c = new Client({ name: "floppy", version: "0.1.0" });
  let closing = false;
  const transport = makeTransport(spec, secret, hooks.onStderr ?? (() => {}), hooks.exec, hooks.fetch, hooks.oauth, hooks.signal);
  let rejectAbort!: (e: unknown) => void;
  const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
  void aborted.catch(() => {});
  const abort = () => {
    rejectAbort(new TextError(T("Connexion annulée.", "Connection cancelled.")));
    closing = true;
    void transport.close();
    void c.close().catch(() => {});
  };
  hooks.signal?.addEventListener("abort", abort, { once: true });
  c.onclose = () => { if (!closing) hooks.onClose?.(); };
  const ms = hooks.timeoutMs ?? CONNECT_TIMEOUT_MS;
  let timer: NodeJS.Timeout | undefined;
  try {
    if (hooks.signal?.aborted) throw new TextError(T("Connexion annulée.", "Connection cancelled."));
    // Un serveur qui ne répond pas ne doit pas bloquer : délai, puis le processus est fermé et ce connecteur seul tombe en erreur.
    const work = (async () => { await c.connect(transport); return c.listTools(); })();
    work.catch(() => {});
    const { tools } = await Promise.race([
      work,
      aborted,
      new Promise<never>((_, ko) => { timer = setTimeout(() => ko(new TextError(T(`pas de réponse après ${Math.round(ms / 1000)} s`, `no answer after ${Math.round(ms / 1000)} s`))), ms); }),
    ]);
    clearTimeout(timer);
    const icon = serverIcon(c.getServerVersion()?.icons);
    return {
      ...(icon ? { icon } : {}),
      tools: tools.map((t) => {
        const { level, rule } = resolveLevel(t.name, spec.levels, t.annotations, spec.kind !== "mcp-remote" || spec.trustAnnotations === true);
        return { name: t.name, description: t.description ?? "", inputSchema: t.inputSchema as Record<string, unknown>, level, ...(rule ? { rule } : {}) };
      }),
      call: async (name, args, signal) => {
        const r = await c.callTool({ name, arguments: args }, undefined, signal ? { signal } : {}).catch((e: unknown) => { throw spec.auth?.type === "oauth" ? oauthError(e) : e; });
        const content = (r.content ?? []) as { type: string; text?: string }[];
        const text = content.map((x) => (x.type === "text" ? x.text : `[${x.type}]`)).join("\n");
        return { status: r.isError ? "failed" : "done", text, raw: r.content };
      },
      close: async () => { closing = true; hooks.signal?.removeEventListener("abort", abort); await c.close().catch(() => {}); },
    };
  } catch (e) {
    clearTimeout(timer);
    closing = true;
    hooks.signal?.removeEventListener("abort", abort);
    await Promise.allSettled([c.close(), transport.close()]);
    throw spec.auth?.type === "oauth" ? oauthError(e) : e;
  }
}

/**
 * L'icône d'un serveur (spec MCP : serverInfo.icons). Seules les images déjà dans le message (data:image/…) sont gardées :
 * une adresse web voudrait dire contacter un autre site. SVG d'abord, sinon la plus grande.
 */
export function serverIcon(icons: unknown): string | undefined {
  if (!Array.isArray(icons)) return undefined;
  const ok = icons.filter((i): i is { src: string; mimeType?: string; sizes?: string[] } => !!imageLogo((i as { src?: unknown })?.src));
  const size = (i: { sizes?: string[] }): number => Math.max(0, ...(i.sizes ?? []).map((s) => (s === "any" ? 1e4 : parseInt(s, 10) || 0)));
  const best = ok.find((i) => i.src.startsWith("data:image/svg+xml")) ?? ok.sort((a, b) => size(b) - size(a))[0];
  return best?.src;
}

export type State = "off" | "connecting" | "on" | "error";

export interface Connection {
  readonly id: string;
  state(): State;
  error(): Text;
  /** Tous les outils du serveur (avant filtre). */
  tools(): RawTool[];
  /** Nombre d'outils donnés au cerveau. */
  visibleCount(): number;
  /** Icône envoyée par le serveur à la dernière connexion. */
  icon(): string | undefined;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  /** Refait le filtre des outils sans rouvrir la connexion. */
  refilter(): void;
}

export function secretFor(ctx: Context, id: string, spec: Spec): string | undefined {
  const sec = connectorSecrets(ctx);
  if (spec.auth?.type === "token") return sec.token.get(id);
  if (spec.secretEnvName) return sec.env.get(id);
  return undefined;
}

/** Un connecteur de la liste. `spec()` et `visible()` sont relus à chaque fois : un changement s'applique à chaud. */
export function makeConnection(
  ctx: Context, id: string,
  get: { spec(): Spec; oauth?(): McpOAuth | undefined; visible(name: string): boolean; onTools(tools: RawTool[]): void; onChange(): void },
): Connection {
  let state: State = "off";
  let error: Text = "";
  let opened: Opened | undefined;
  let raw: RawTool[] = [];
  let icon: string | undefined;
  let unregister: (() => void) | undefined;
  let visible = 0;
  let stderrTail = "";
  let chain: Promise<unknown> = Promise.resolve();
  let generation = 0;
  let pending: AbortController | undefined;
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = chain.then(fn, fn);
    chain = p.catch(() => {});
    return p;
  };

  const drop = (): void => { unregister?.(); unregister = undefined; visible = 0; };

  const register = (): void => {
    unregister?.(); unregister = undefined;
    const o = opened;
    if (!o) return;
    const note = get.spec().note?.trim();
    const defs: ToolDef[] = raw.filter((t) => get.visible(t.name)).map((t) => ({
      name: t.name,
      description: note ? `${t.description}
Note : ${note}` : t.description,
      inputSchema: t.inputSchema,
      level: t.level,
      ...(t.rule ? { rule: t.rule } : {}),
      // Carte d'accord lisible : « Office 365 · ask : Combien de mails non lus… ? » (pas de JSON brut).
      summary: (args: Record<string, unknown>) => readableSummary(get.spec().label ?? id, t.name, args),
      handler: async (args, meta) => o.call(t.name, args, meta.signal),
    }));
    unregister = defs.length ? ctx.tools.register(defs) : undefined;
    visible = defs.length;
  };

  const doConnect = async (): Promise<void> => {
    if (state === "on") return;
    state = "connecting";
    error = "";
    stderrTail = "";
    get.onChange();
    const attempt = new AbortController();
    pending = attempt;
    const gen = generation;
    try {
      const spec = get.spec();
      let o: Opened | undefined;
      o = await open(id, spec, secretFor(ctx, id, spec), {
        exec: ctx.exec, fetch: ctx.fetch, oauth: get.oauth?.(), signal: attempt.signal,
        onStderr: (s) => { stderrTail = (stderrTail + s).slice(-2000); },
        onClose: () => {
          if (!o || opened !== o) return;
          // Arrêt inattendu : ce connecteur seul tombe en erreur, le reste continue.
          opened = undefined;
          drop();
          state = "error";
          const tail = stderrTail ? stderrTail.trim().split("\n").pop() : "";
          error = T(`le serveur s'est arrêté${tail ? ` : ${tail}` : ""}`, `the server stopped${tail ? `: ${tail}` : ""}`);
          ctx.log("error", `connecteur ${id} : ${tr(error)}`);
          ctx.audit.write({ kind: "mcp.server_down", server: id, error: tr(error) });
          get.onChange();
        },
      });
      if (gen !== generation) { await o.close(); return; }
      opened = o;
      raw = o.tools;
      icon = o.icon;
      get.onTools(raw);
      register();
      state = "on";
      ctx.log("info", `connecteur ${id} : ${visible} outils sur ${raw.length}`, {
        read: raw.filter((d) => d.level === "read").length,
        never: raw.filter((d) => d.rule === "never").length,
      });
    } catch (e) {
      if (gen !== generation) return;
      opened = undefined;
      drop();
      state = "error";
      error = errText(e);
      ctx.log("error", `connecteur ${id} : démarrage impossible : ${tr(error)}`);
      ctx.audit.write({ kind: "mcp.server_failed", server: id, error: tr(error) });
      get.onChange();
      throw e;
    } finally {
      if (pending === attempt) pending = undefined;
    }
    get.onChange();
  };

  const doDisconnect = async (): Promise<void> => {
    const o = opened;
    opened = undefined; // fait ignorer onClose
    drop();
    state = "off";
    error = "";
    if (o) await o.close();
    get.onChange();
  };

  return {
    id,
    state: () => state,
    error: () => error,
    tools: () => raw,
    visibleCount: () => visible,
    icon: () => icon,
    connect: () => serial(doConnect),
    disconnect: () => { generation++; pending?.abort(); drop(); return serial(doDisconnect); },
    refilter: () => { if (state === "on") register(); },
  };
}

/** Résumé d'un appel pour la carte d'accord : connecteur, outil, et les valeurs en clair (sans accolades). */
export function readableSummary(label: string, tool: string, args: Record<string, unknown>): string {
  const vals = Object.values(args ?? {}).flatMap((v) => (typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? [String(v)] : []));
  const text = vals.join(" · ").replace(/\s+/g, " ").trim();
  const clipped = text.length > 160 ? text.slice(0, 157) + "…" : text;
  return clipped ? `${label} · ${tool} : ${clipped}` : `${label} · ${tool}`;
}
