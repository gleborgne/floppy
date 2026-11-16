// Contrats de la CLI native `t3 thread` : aucune lecture de sa base ni de ses secrets.
import { z } from "zod";
import { basename } from "node:path";
import { findExe, T, TextError, type Context } from "@floppy/core";

export const identifier = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/);
const date = z.string().refine(s => Number.isFinite(Date.parse(s)));
export const Thread = z.object({
  threadId: identifier, projectId: identifier, title: z.string().max(10000),
  status: z.string().max(80), latestRunId: identifier.nullable(),
  providerInstanceId: identifier, model: z.string().max(300),
  createdAt: date, updatedAt: date,
  parentThreadId: identifier.nullable(), relationshipToParent: z.enum(["fork", "subagent"]).nullable(),
});
export type Thread = z.infer<typeof Thread>;
export const Detail = z.object({
  thread: Thread.extend({
    activeRunId: identifier.nullable(), pendingRequestCount: z.number().int().nonnegative(),
    archived: z.boolean(), branch: z.string().nullable(), worktreePath: z.string().nullable(),
  }),
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), runId: identifier.nullable(), text: z.string().nullable() })).max(10),
});
export type Detail = z.infer<typeof Detail>;
export const Receipt = z.object({ threadId: identifier, runId: identifier, messageId: identifier,
  status: z.string(), delivery: z.enum(["started", "queued"]) });
export type T3Cli = (args: string[], signal?: AbortSignal) => Promise<unknown>;
export const unavailable = () => new TextError(T(
  "T3 Code ne répond pas ou sa réponse est incompatible. Vérifie que le serveur tourne, que la commande t3 propose thread et que le projet est ajouté dans T3 Code.",
  "T3 Code is unavailable or its response is incompatible. Check that the server is running, the t3 command supports thread and the project is added in T3 Code.",
));
export function nativeCommand(command: string): string {
  const exe = /[\\/]/.test(command) ? command : findExe(command) ?? command;
  if (/\.(cmd|bat|ps1)$/i.test(exe)) throw new TextError(T(
    "Choisis l'exécutable natif t3, sans script intermédiaire, dans les réglages T3 Code.",
    "Choose the native t3 executable, without an intermediate script, in T3 Code settings.",
  ));
  return exe;
}
export function createCli(ctx: Context, cfg: { command: string; baseDir: string }): T3Cli {
  return async (args, signal) => {
    const exe = nativeCommand(cfg.command);
    try {
      const result = await ctx.exec(exe, ["thread", ...args, "--json", ...(cfg.baseDir ? ["--base-dir", cfg.baseDir] : [])],
        { cwd: ctx.workspace(), timeoutMs: 20000, maxBuffer: 4 * 1024 * 1024, signal });
      return JSON.parse(result.stdout);
    } catch { throw unavailable(); }
  };
}
export function projectLabel(project: string): string {
  return basename(project.replace(/\\/g, "/").replace(/\/$/, "")) || project;
}
export const clip = (text: string, max = 300): string => text.replace(/\s+/g, " ").trim().slice(0, max);
export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw unavailable();
  return result.data;
}
