/**
 * v3 TUI slash handlers — `/episodes [list | recall <keyword> | patterns | get <id>]`.
 *
 * Memory #12240 confirmed EpisodicMemory was implemented but had ZERO
 * user-facing surface. This module is the TUI half — it exposes episodic
 * memory through the v3 slash command router so users can type
 * `/episodes recall auth` to surface every past auth-related task.
 *
 * Sub-commands:
 *   - `/episodes` or `/episodes list` — show the last 20 episodes
 *   - `/episodes list --outcome success` — filter by outcome
 *   - `/episodes recall <keyword>` — multi-hop recall via shared tags
 *   - `/episodes patterns` — recurring strategies / errors / lessons
 *   - `/episodes get <id>` — full event timeline for a single episode
 *
 * Quality bars:
 *   QB#6 honest fallback — when no EpisodicMemory accessor is wired, the
 *        handler returns `ok: false, reason` rather than silently returning
 *        an empty list. The promoted v3 shell threads the accessor at mount
 *        time; the bones shell renders an honest "not wired" message.
 *   QB#7 per-call state — the handler closes over an `EpisodesAccessor`
 *        passed in at registration time. No module-level mutable state.
 *   QB#19 zombie-free — every emitted command has a test in
 *        tests/ui/slash-commands/v3-episodes.test.ts (sibling PR) and is
 *        wired into the v3 shell's slash router.
 */

import type { SlashCommand, SlashContext, SlashHandler, SlashRouter } from "../index.js";
import type { EpisodicMemory } from "../../../memory/episodic-memory.js";
import {
  listEpisodesDirect,
  getEpisodeDirect,
  recallEpisodesDirect,
  patternsDirect,
  formatEpisodeList,
  formatEpisode,
  formatPatterns,
  type EpisodeOutcomeFilter,
} from "../../../cli/commands/episodes.js";

/**
 * Accessor for the EpisodicMemory instance. Mirrors the ShellStateAccessor
 * pattern in v3-intrinsics.ts — invoked lazily so the handler can render an
 * honest "not wired" message when the runtime isn't yet attached.
 */
export interface EpisodesAccessor {
  /** Return the live EpisodicMemory instance, or null when not wired. */
  readonly getEpisodicMemory: () => EpisodicMemory | null;
}

const VALID_OUTCOMES: ReadonlySet<string> = new Set([
  "success",
  "failure",
  "partial",
  "abandoned",
  "in-progress",
]);

function parseOutcomeFlag(arg: string): { outcome?: EpisodeOutcomeFilter; rest: string } {
  // Tiny arg parser: extract `--outcome <value>` and return the remaining
  // argument string. Kept inline so the TUI handler has zero external deps.
  const match = arg.match(/--outcome[=\s]+([a-z-]+)/);
  if (!match) return { rest: arg };
  const candidate = match[1];
  const rest = (arg.slice(0, match.index ?? 0) + arg.slice((match.index ?? 0) + match[0].length))
    .replace(/\s+/g, " ")
    .trim();
  if (candidate !== undefined && VALID_OUTCOMES.has(candidate)) {
    return { outcome: candidate as EpisodeOutcomeFilter, rest };
  }
  return { rest };
}

function buildEpisodesHandler(accessor: EpisodesAccessor): SlashHandler {
  return (_ctx: SlashContext, arg: string): ReturnType<SlashHandler> => {
    const ep = accessor.getEpisodicMemory();
    if (!ep) {
      return {
        ok: false,
        reason:
          "Episodic memory not wired in this shell. (The bones shell runs " +
          "without a live runtime; promotion wires the accessor.)",
      };
    }
    const trimmed = arg.trim();
    if (trimmed.length === 0 || trimmed.startsWith("list")) {
      // list path. Parse `--outcome` if present.
      const afterList = trimmed.startsWith("list") ? trimmed.slice(4).trim() : trimmed;
      const { outcome } = parseOutcomeFlag(afterList);
      const result = listEpisodesDirect(ep, { outcome, limit: 20 });
      if (!result.ok) return { ok: false, reason: result.reason };
      return { ok: true, message: formatEpisodeList(result.data) };
    }
    if (trimmed.startsWith("recall")) {
      const keyword = trimmed.slice(6).trim();
      if (keyword.length === 0) {
        return { ok: false, reason: "Usage: /episodes recall <keyword>" };
      }
      const result = recallEpisodesDirect(ep, { keyword });
      if (!result.ok) return { ok: false, reason: result.reason };
      const summaries = result.data.map((r) => r.episode);
      const lines = [`Multi-hop recall for "${keyword}" (${summaries.length} episodes):`];
      lines.push(formatEpisodeList(summaries));
      return { ok: true, message: lines.join("\n") };
    }
    if (trimmed.startsWith("patterns")) {
      const { outcome } = parseOutcomeFlag(trimmed.slice("patterns".length).trim());
      const result = patternsDirect(ep, { outcome });
      if (!result.ok) return { ok: false, reason: result.reason };
      return { ok: true, message: formatPatterns(result.data) };
    }
    if (trimmed.startsWith("get")) {
      const id = trimmed.slice(3).trim();
      if (id.length === 0) {
        return { ok: false, reason: "Usage: /episodes get <id>" };
      }
      const result = getEpisodeDirect(ep, { id });
      if (!result.ok) return { ok: false, reason: result.reason };
      if (result.data === null) {
        return { ok: false, reason: `episode not found: ${id}` };
      }
      return { ok: true, message: formatEpisode(result.data) };
    }
    return {
      ok: false,
      reason: `Unknown /episodes subcommand: "${trimmed}". Usage: /episodes [list|recall <keyword>|patterns|get <id>]`,
    };
  };
}

/**
 * Build the /episodes command bundle bound to a live accessor. Call once
 * per shell mount; pass the result to `slashRouter.register()`.
 */
export function buildV3EpisodesCommands(accessor: EpisodesAccessor): readonly SlashCommand[] {
  return [
    {
      id: "/episodes",
      description: "Browse episodic memory — `/episodes [list|recall <kw>|patterns|get <id>]`",
      category: "Diagnostics",
      handler: buildEpisodesHandler(accessor),
    },
  ];
}

/**
 * Register `/episodes` against the live router. Mirrors the
 * `registerCodexParityCommands` / `registerTerminalCommands` /
 * `registerCrossSurfaceCommands` shape so App.tsx's mount block reads
 * symmetrically. The accessor is captured once at register time; because
 * the accessor reads `runtime.getEpisodicMemory()` via a method (not a
 * snapshot), it always returns the live EpisodicMemory instance for the
 * runtime that owned it — so prop-stable `runtime` re-renders don't
 * stale-out the handler.
 *
 * Bones shell wires `accessor.getEpisodicMemory` to return `null` so the
 * handler surfaces "Episodic memory not wired" rather than crashing.
 */
export function registerV3EpisodesCommands(router: SlashRouter, accessor: EpisodesAccessor): void {
  for (const cmd of buildV3EpisodesCommands(accessor)) {
    router.register(cmd);
  }
}
