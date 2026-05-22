/**
 * v3 TUI slash handler — `/snippets` exposes the shared SQLite prompt library.
 *
 * This is the TUI twin of `wotann snip`: same `WOTANN_HOME/snippets.db`,
 * same `SnippetStore`, no mock data. `use` renders a snippet and, when the
 * shell provides a draft setter, inserts it into the composer for immediate
 * editing/submission.
 */

import { parse as parseShell } from "shell-quote";

import { SnippetStore, type Snippet } from "../../../snippets/snippet-store.js";
import { resolveWotannHomeSubdir } from "../../../utils/wotann-home.js";
import type { SlashCommand, SlashContext, SlashHandler, SlashRouter } from "../index.js";

export interface SnippetAccessor {
  /** Override used by tests and embedded shells. Production uses WOTANN_HOME. */
  readonly getDbPath?: () => string;
  /** Insert rendered snippet text into the active composer. */
  readonly setDraft?: (value: string) => void;
}

function defaultSnippetDbPath(): string {
  return resolveWotannHomeSubdir("snippets.db");
}

function openStore(accessor: SnippetAccessor): SnippetStore {
  return new SnippetStore(accessor.getDbPath?.() ?? defaultSnippetDbPath());
}

function parseWords(input: string): { readonly ok: true; readonly words: readonly string[] } | { readonly ok: false; readonly reason: string } {
  const parsed = parseShell(input);
  const words: string[] = [];
  for (const part of parsed) {
    if (typeof part === "string") {
      words.push(part);
    } else {
      return { ok: false, reason: "Shell operators and environment substitutions are not supported in /snippets arguments." };
    }
  }
  return { ok: true, words };
}

function formatSnippetLine(snippet: Snippet): string {
  const fav = snippet.isFavorite ? "★ " : "";
  const category = snippet.category ? ` · ${snippet.category}` : "";
  const vars = snippet.variables.length > 0 ? ` · vars: ${snippet.variables.join(",")}` : "";
  return `${fav}${snippet.id} — ${snippet.title}${category} · used ${snippet.useCount}${vars}`;
}

function formatList(snippets: readonly Snippet[], total: number, label: string): string {
  if (snippets.length === 0) {
    return `${label}: no snippets yet.\nSave one with /snippets save <title> <body>`;
  }
  return [
    `${label}: ${snippets.length} shown / ${total} total`,
    ...snippets.map((snippet) => `  ${formatSnippetLine(snippet)}`),
    "",
    "Usage: /snippets use <id> [key=value...] · save <title> <body> · delete <id> · fav <id> [on|off]",
  ].join("\n");
}

function parseVars(words: readonly string[]): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const word of words) {
    const idx = word.indexOf("=");
    if (idx > 0) {
      const key = word.slice(0, idx).trim();
      if (key.length > 0) vars[key] = word.slice(idx + 1);
    }
  }
  return vars;
}

function buildSnippetHandler(accessor: SnippetAccessor): SlashHandler {
  return (_ctx: SlashContext, arg: string): ReturnType<SlashHandler> => {
    const parsed = parseWords(arg.trim());
    if (!parsed.ok) return { ok: false, reason: parsed.reason };

    const [verbRaw, ...rest] = parsed.words;
    const verb = (verbRaw ?? "list").toLowerCase();
    const store = openStore(accessor);
    try {
      if (verb === "list" || verbRaw === undefined) {
        const snippets = store.list({ limit: 12 });
        return { ok: true, message: formatList(snippets, store.count(), "Snippet library") };
      }
      if (verb === "search") {
        const query = rest.join(" ").trim();
        if (query.length === 0) return { ok: false, reason: "Usage: /snippets search <query>" };
        const snippets = store.list({ query, limit: 12 });
        return { ok: true, message: formatList(snippets, store.count(), `Snippet search "${query}"`) };
      }
      if (verb === "save") {
        const [title, ...bodyParts] = rest;
        const body = bodyParts.join(" ").trim();
        if (title === undefined || body.length === 0) {
          return { ok: false, reason: "Usage: /snippets save <title> <body>" };
        }
        const snippet = store.upsert({
          title,
          body,
          category: "tui",
          tags: ["tui"],
          source: "wotann-tui",
          isFavorite: false,
        });
        const vars = snippet.variables.length > 0 ? ` Variables: ${snippet.variables.join(", ")}.` : "";
        return { ok: true, message: `Saved ${snippet.id} — ${snippet.title}.${vars}` };
      }
      if (verb === "use") {
        const [id, ...varWords] = rest;
        if (id === undefined) return { ok: false, reason: "Usage: /snippets use <id> [key=value...]" };
        const result = store.use(id, parseVars(varWords));
        if (result === null) return { ok: false, reason: `Snippet not found: ${id}` };
        if (accessor.setDraft) {
          queueMicrotask(() => accessor.setDraft?.(result.render.rendered));
        }
        const missing =
          result.render.missingVars.length > 0
            ? ` Missing variables: ${result.render.missingVars.join(", ")}.`
            : "";
        const inserted = accessor.setDraft ? " Inserted into composer." : "";
        return { ok: true, message: `Rendered ${result.snippet.title}.${inserted}${missing}` };
      }
      if (verb === "delete" || verb === "rm") {
        const [id] = rest;
        if (id === undefined) return { ok: false, reason: "Usage: /snippets delete <id>" };
        const deleted = store.delete(id);
        return deleted ? { ok: true, message: `Deleted ${id}.` } : { ok: false, reason: `Snippet not found: ${id}` };
      }
      if (verb === "fav" || verb === "favorite") {
        const [id, desiredRaw] = rest;
        if (id === undefined) return { ok: false, reason: "Usage: /snippets fav <id> [on|off]" };
        const current = store.getById(id);
        if (current === null) return { ok: false, reason: `Snippet not found: ${id}` };
        const desired =
          desiredRaw === "on" ? true : desiredRaw === "off" ? false : !current.isFavorite;
        store.upsert({
          id: current.id,
          title: current.title,
          body: current.body,
          category: current.category,
          tags: current.tags,
          source: current.source,
          externalId: current.externalId,
          sourceUrl: current.sourceUrl,
          version: current.version,
          isFavorite: desired,
        });
        return { ok: true, message: `${desired ? "Favorited" : "Unfavorited"} ${current.title}.` };
      }
      return {
        ok: false,
        reason: `Unknown /snippets subcommand "${verb}". Use list, search, save, use, delete, or fav.`,
      };
    } finally {
      store.close();
    }
  };
}

export function buildV3SnippetCommands(accessor: SnippetAccessor = {}): readonly SlashCommand[] {
  return [
    {
      id: "/snippets",
      aliases: ["/snippet", "/snip"],
      description: "List, save, render, and favorite shared prompt snippets",
      category: "Tools",
      handler: buildSnippetHandler(accessor),
    },
  ];
}

export function registerV3SnippetCommands(router: SlashRouter, accessor: SnippetAccessor = {}): void {
  for (const cmd of buildV3SnippetCommands(accessor)) {
    router.register(cmd);
  }
}
