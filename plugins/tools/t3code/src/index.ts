import { z } from "zod";
import { definePlugin, T } from "@floppy/core";
import { createAgentReferences } from "@floppy/toolkit";
import { createCli, projectLabel, clip, type T3Cli } from "./client.ts";
import { activity, createRuntime, stateText } from "./runtime.ts";
import { createTools, origin, reference } from "./tools.ts";
import { startPush } from "./push.ts";

const Config = z.object({
  command: z.string().trim().min(1).default("t3"),
  baseDir: z.string().default(""),
  projects: z.string().max(8000).refine(s => s.split(/\r?\n/).filter(x => x.trim()).length <= 8).default(""),
  pollSeconds: z.number().min(5).max(600).default(15),
  notifications: z.enum(["all", "important", "none"]).default("important"),
  serverUrl: z.string().default("http://127.0.0.1:3773"),
  push: z.boolean().default(true),
});
export function createT3CodePlugin(options: { cli?: T3Cli; now?: () => number; push?: typeof startPush } = {}) {
  return definePlugin({
    manifest: {
      id: "t3code", version: "0.1.0", licence: "MIT", provides: ["agentTracking"],
      description: "Suit les conversations de T3 Code et transmet des consignes après accord.",
      permissions: { exec: ["t3"], net: ["localhost", "127.0.0.1", "::1"] },
      sections: [{ id: "connectors", label: T("Connecteurs", "Connectors") }],
      addable: {
        section: "connectors", single: true, label: "T3 Code", aliases: ["t3 code", "t3code", "t trois code", "t three code"],
        description: T("Suivre les agents, annoncer leurs fins de tour et leur transmettre des consignes.", "Track agents, announce completed runs and send instructions."),
        fields: [
          { key: "push", type: "boolean", label: T("Notifications immédiates", "Immediate notifications"), default: true, hint: T("Abonnement au flux local T3 Code. La vérification périodique reste active en secours.", "Subscribe to the local T3 Code stream. Periodic checks remain active as a fallback.") },
          { key: "serverUrl", type: "text", label: T("Adresse locale du serveur T3 Code", "Local T3 Code server address"), default: "http://127.0.0.1:3773", advanced: true },
          { key: "command", type: "path", label: T("Programme t3", "t3 program"), default: "t3", hint: T("Exécutable natif de T3 Code proposant la commande thread.", "Native T3 Code executable supporting the thread command.") },
          { key: "projects", type: "textarea", label: T("Projets à suivre", "Projects to track"), default: "", hint: T("Un dossier de projet T3 Code par ligne, huit au plus. Vide : le dossier de travail de Floppy.", "One T3 Code project folder per line, up to eight. Empty: Floppy's workspace.") },
          { key: "baseDir", type: "path", directory: true, label: T("Dossier de données T3 Code", "T3 Code data folder"), default: "", advanced: true, hint: T("Vide : le dossier par défaut de t3. Sinon, celui du serveur à suivre.", "Empty: t3's default folder. Otherwise, the data folder of the server to track.") },
          { key: "pollSeconds", type: "number", label: T("Vérifier toutes les (secondes)", "Check every (seconds)"), default: 15, min: 5, max: 600, advanced: true },
        ],
      },
    },
    config: Config,
    apply(ctx, cfg) {
      const cli = options.cli ?? createCli(ctx, cfg);
      const now = options.now ?? Date.now;
      const references = createAgentReferences({ now });
      let pushLive = false;
      const announcements = new Map<string, { ref: ReturnType<typeof reference>; at: number }>();
      let notifications = ctx.settings.saved<typeof cfg.notifications>("t3code_notifications") ?? cfg.notifications;
      const projects = [...new Set(cfg.projects.split(/\r?\n/).map(s => s.trim()).filter(Boolean))];
      if (!projects.length) projects.push(ctx.workspace());
      const runtime = createRuntime(ctx, cli, projects.map(target => ({ target, label: projectLabel(target) })), now, (value, previous, key) => {
        if (notifications === "none") return;
        const state = activity(value.thread), before = activity(previous.thread);
        const waiting = state === "waiting" && before !== "waiting";
        const finished = state === "finished" && (before === "working" || before === "waiting") && value.thread.latestRunId === previous.thread.latestRunId;
        if (!waiting && !finished) return;
        const ref = reference(value);
        announcements.set(key, { ref, at: now() });
        while (announcements.size > 100) announcements.delete(announcements.keys().next().value!);
        ctx.emit("initiative", { source: ctx.id, key, importance: notifications === "all" || waiting || value.thread.status === "failed" ? "important" : "normal",
          text: `${clip(ref.label)} (${ref.project}, T3 Code) : ${stateText(value.thread, ctx.assistant.language === "en")}.` });
      });
      ctx.hook("initiative.presented", async (event, next) => {
        if (event.source === ctx.id && event.key) {
          const entry = announcements.get(event.key);
          if (event.stage === "scheduled") {
            if (entry && now() - entry.at < 30 * 60000) references.rememberPresented(origin(event), [entry.ref], event.key);
            else references.clear(origin(event));
          }
          if (event.stage === "interrupted") references.revokeAnnouncement(origin(event), event.key);
        }
        return next(event);
      });
      ctx.effect(() => { references.clear(); announcements.clear(); });
      ctx.provide("agentTracking", { snapshot: runtime.snapshot, subscribe: runtime.subscribe, async refresh(signal) { signal?.throwIfAborted(); await runtime.sync(); signal?.throwIfAborted(); } });
      ctx.tools.register(createTools(ctx, runtime, cli, references));
      const status = () => ctx.items.status(runtime.snapshot().connection.state === "offline" ? T("T3 Code indisponible : vérifie le programme, le serveur et les projets", "T3 Code unavailable: check the program, server and projects") : pushLive ? T("notifications immédiates · suivi actif", "immediate notifications · tracking active") : T(`flux indisponible ou coupé · vérification toutes les ${cfg.pollSeconds} s`, `stream unavailable or off · checking every ${cfg.pollSeconds} s`), runtime.snapshot().connection.state === "offline" ? "warn" : "ok");
      ctx.effect(runtime.subscribe(status));
      ctx.settings.declare([{
        key: "t3code_notifications", type: "enum", risk: "free", section: "connectors", group: "T3 Code",
        label: T("Annonces des agents T3 Code", "T3 Code agent announcements"),
        description: T("Le suivi reste actif quand les annonces sont coupées.", "Tracking remains active when announcements are off."),
        options: [ { value: "all", label: T("Tout dire", "Say everything"), aliases: ["tout", "all"] },
          { value: "important", label: T("Attentes et échecs", "Waiting and failures"), aliases: ["important", "importantes"] },
          { value: "none", label: T("Rien", "Nothing"), aliases: ["aucune", "silence", "none", "off"] } ],
        get: () => notifications, set: value => { notifications = value as typeof notifications; },
      }]);
      status();
      if (cfg.push) (options.push ?? startPush)(ctx, cfg, { thread: runtime.push, reset: () => { void runtime.sync().catch(() => {}); }, status: live => { pushLive = live; if (ctx.alive) status(); } });
      void runtime.sync().catch(() => {});
      ctx.interval(() => { void runtime.sync().catch(() => {}); }, cfg.pollSeconds * 1000);
    },
  });
}
export default createT3CodePlugin();
