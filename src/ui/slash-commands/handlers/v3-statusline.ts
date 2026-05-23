/**
 * v3 TUI slash handler — `/statusline [segments...]` configure visible
 * segments on the user-customisable status bar.
 *
 * Default segment ladder:
 *   model · effort · sandbox · branch+dirty · tokens/context% · $burn · goal · uptime
 *
 * Sub-commands:
 *   `/statusline`               — show the current segment list + path to YAML
 *   `/statusline reset`         — restore the W14 default ladder
 *   `/statusline show <token>+` — replace the visible set with the named tokens
 *   `/statusline hide <token>+` — remove the named tokens from the visible set
 *
 * Persistence:
 *   The handler accepts an accessor that owns the in-memory config
 *   plus a persistence callback. The accessor is responsible for
 *   threading `loadStatuslineConfig` / `saveStatuslineConfig` from
 *   `statusline-config.ts` — this keeps the handler pure (QB#7) and
 *   lets hosts without a mounted statusline return an honest failure.
 *
 * Quality bars:
 *   QB#6 honest fallback — unknown tokens are LISTED in the result
 *        rather than silently dropped. Empty visible set after a
 *        `hide` operation returns `ok: false, reason` rather than
 *        rendering a blank bar.
 *   QB#7 per-call state — accessor captured at registration time;
 *        no module-level state.
 */

import type { SlashCommand, SlashContext, SlashHandler, SlashRouter } from "../index.js";
import { ALL_SEGMENTS, DEFAULT_SEGMENTS, type StatuslineSegment } from "../../statusline-config.js";

const SEGMENT_SET: ReadonlySet<string> = new Set<string>(ALL_SEGMENTS);

function isSegment(value: string): value is StatuslineSegment {
  return SEGMENT_SET.has(value);
}

export interface StatuslineAccessor {
  /** Current visible segments. */
  readonly getSegments: () => readonly StatuslineSegment[];
  /** Replace the visible set. Returns the new (possibly normalised) list. */
  readonly setSegments: (next: readonly StatuslineSegment[]) => readonly StatuslineSegment[];
  /** Optional persistence — when defined, called after every mutation. */
  readonly persist?: (segments: readonly StatuslineSegment[]) => string;
  /** Optional reset hook — when defined, clears persisted config too. */
  readonly resetToDefaults?: () => void;
}

function parseTokens(arg: string): {
  readonly known: readonly StatuslineSegment[];
  readonly unknown: readonly string[];
} {
  const tokens = arg
    .split(/\s+/)
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length > 0);
  const known: StatuslineSegment[] = [];
  const unknown: string[] = [];
  for (const t of tokens) {
    if (isSegment(t)) {
      known.push(t);
    } else {
      unknown.push(t);
    }
  }
  return { known: Object.freeze(known), unknown: Object.freeze(unknown) };
}

function buildStatuslineHandler(accessor: StatuslineAccessor): SlashHandler {
  return (_ctx: SlashContext, arg: string): ReturnType<SlashHandler> => {
    const trimmed = arg.trim();
    // Empty → show current state.
    if (trimmed.length === 0) {
      const current = accessor.getSegments();
      const lines: string[] = [];
      lines.push(`Current statusline segments (${current.length}):`);
      lines.push(`  ${current.join(" · ")}`);
      lines.push("");
      lines.push(`Available tokens: ${ALL_SEGMENTS.join(", ")}`);
      lines.push("");
      lines.push(
        "Usage:\n  /statusline show <token>+\n  /statusline hide <token>+\n  /statusline reset",
      );
      return { ok: true, message: lines.join("\n") };
    }
    if (trimmed === "reset") {
      const next = accessor.setSegments(DEFAULT_SEGMENTS);
      if (typeof accessor.resetToDefaults === "function") {
        accessor.resetToDefaults();
      } else if (typeof accessor.persist === "function") {
        accessor.persist(next);
      }
      return { ok: true, message: `Restored default segments: ${next.join(" · ")}` };
    }
    if (trimmed.startsWith("show")) {
      const rest = trimmed.slice(4).trim();
      const { known, unknown } = parseTokens(rest);
      if (known.length === 0) {
        return {
          ok: false,
          reason:
            unknown.length > 0
              ? `No recognised tokens in "${unknown.join(" ")}". Available: ${ALL_SEGMENTS.join(", ")}`
              : "Usage: /statusline show <token>+",
        };
      }
      const applied = accessor.setSegments(known);
      let savedPath: string | undefined;
      if (typeof accessor.persist === "function") {
        savedPath = accessor.persist(applied);
      }
      const lines: string[] = [];
      lines.push(`Statusline segments updated (${applied.length}):`);
      lines.push(`  ${applied.join(" · ")}`);
      if (unknown.length > 0) {
        lines.push("");
        lines.push(`Ignored unknown tokens: ${unknown.join(", ")}`);
      }
      if (savedPath !== undefined) {
        lines.push("");
        lines.push(`Saved to ${savedPath}`);
      }
      return { ok: true, message: lines.join("\n") };
    }
    if (trimmed.startsWith("hide")) {
      const rest = trimmed.slice(4).trim();
      const { known, unknown } = parseTokens(rest);
      if (known.length === 0) {
        return {
          ok: false,
          reason:
            unknown.length > 0
              ? `No recognised tokens in "${unknown.join(" ")}". Available: ${ALL_SEGMENTS.join(", ")}`
              : "Usage: /statusline hide <token>+",
        };
      }
      const current = accessor.getSegments();
      const hideSet = new Set<StatuslineSegment>(known);
      const next = current.filter((s) => !hideSet.has(s));
      if (next.length === 0) {
        return {
          ok: false,
          reason:
            "Hiding those tokens would leave the statusline empty. Run `/statusline reset` first or pick fewer tokens to hide.",
        };
      }
      const applied = accessor.setSegments(next);
      let savedPath: string | undefined;
      if (typeof accessor.persist === "function") {
        savedPath = accessor.persist(applied);
      }
      const lines: string[] = [];
      lines.push(`Statusline segments updated (${applied.length}):`);
      lines.push(`  ${applied.join(" · ")}`);
      if (unknown.length > 0) {
        lines.push("");
        lines.push(`Ignored unknown tokens: ${unknown.join(", ")}`);
      }
      if (savedPath !== undefined) {
        lines.push("");
        lines.push(`Saved to ${savedPath}`);
      }
      return { ok: true, message: lines.join("\n") };
    }
    // Treat bare tokens as `show` for ergonomics.
    const { known, unknown } = parseTokens(trimmed);
    if (known.length > 0) {
      const applied = accessor.setSegments(known);
      let savedPath: string | undefined;
      if (typeof accessor.persist === "function") {
        savedPath = accessor.persist(applied);
      }
      const lines: string[] = [];
      lines.push(`Statusline segments updated (${applied.length}):`);
      lines.push(`  ${applied.join(" · ")}`);
      if (unknown.length > 0) {
        lines.push("");
        lines.push(`Ignored unknown tokens: ${unknown.join(", ")}`);
      }
      if (savedPath !== undefined) {
        lines.push("");
        lines.push(`Saved to ${savedPath}`);
      }
      return { ok: true, message: lines.join("\n") };
    }
    return {
      ok: false,
      reason: `Unknown subcommand "${trimmed}". Usage: /statusline [show|hide <token>+|reset]`,
    };
  };
}

export function buildV3StatuslineCommands(accessor: StatuslineAccessor): readonly SlashCommand[] {
  return [
    {
      id: "/statusline",
      description: "Configure user-customisable status bar segments",
      category: "Config",
      handler: buildStatuslineHandler(accessor),
    },
  ];
}

export function registerV3StatuslineCommands(
  router: SlashRouter,
  accessor: StatuslineAccessor,
): void {
  for (const cmd of buildV3StatuslineCommands(accessor)) {
    router.register(cmd);
  }
}
