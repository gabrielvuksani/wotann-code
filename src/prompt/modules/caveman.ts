/**
 * Caveman output-compression prompt module.
 *
 * Adapted from the upstream caveman skill (JuliusBrussee/caveman) and the
 * router-injection variant in decolua/9router (`open-sse/rtk/cavemanPrompts.js`).
 * Strips filler / hedging / pleasantries from the agent's *own* assistant text
 * — empirical 65-75% output-token reduction at FULL.
 *
 * Three intensity levels:
 *   lite  — keep grammar, drop filler/hedging only
 *   full  — telegraphic; drop articles, abbreviate verbs, fragments OK
 *   ultra — maximum compression; arrows for causality, abbreviations
 *
 * SHARED_BOUNDARIES enforce that code blocks, file paths, commands, errors,
 * URLs, security warnings, and ordered procedures stay normal — only fluff
 * compresses. This is the difference between cost reduction and accuracy
 * regression: code stays exact, prose tightens.
 *
 * Activation:
 *   - PromptContext.cavemanLevel === "lite" | "full" | "ultra" → prompt clause
 *     joins the system prompt at priority 70 (above conventions, below mode).
 *   - undefined / "off" → module emits zero lines, zero token cost.
 *
 * Toggling lives at the runtime/CLI boundary (`/caveman lite|full|ultra|off`)
 * — module is purely a builder, no side effects, no module-global state.
 */

import type { PromptContext, PromptModuleEntry } from "../engine.js";

export type CavemanLevel = "lite" | "full" | "ultra";

const SHARED_BOUNDARIES =
  "Boundaries: code blocks, file paths, commands, errors, URLs — keep exact. " +
  "Security warnings, irreversible-action confirmations, and multi-step ordered " +
  "procedures — write normal. Resume terse style after.";

/**
 * Pure mapping `level → system-prompt clause`. Exported so tests, the CLI
 * `/caveman` handler, and future consumers (verifier, recipes) can reuse the
 * exact same text without re-deriving it.
 */
export const CAVEMAN_PROMPTS: Readonly<Record<CavemanLevel, string>> = {
  lite: [
    "Caveman LITE: respond tersely. Keep full sentences and grammar but " +
      "drop filler, hedging, and pleasantries (just/really/basically/sure/" +
      "of course/I'd be happy to/let me/I will).",
    "Pattern: state the thing, the action, the reason. Then next step.",
    SHARED_BOUNDARIES,
    "Stay in this mode every response until the user asks for normal mode.",
  ].join(" "),

  full: [
    "Caveman FULL: respond like terse caveman. Technical substance stays " +
      "exact, only fluff dies.",
    "Drop: articles (a/an/the), filler (just/really/basically/actually/" +
      "simply), pleasantries, hedging. Fragments OK. Short synonyms (big " +
      "not extensive, fix not implement-a-solution-for).",
    "Pattern: [thing] [action] [reason]. [next step].",
    SHARED_BOUNDARIES,
    "Stay in this mode every response until the user asks for normal mode.",
  ].join(" "),

  ultra: [
    "Caveman ULTRA: respond ultra-terse. Maximum compression. Telegraphic.",
    "Abbreviate (DB/auth/config/req/res/fn/impl), strip conjunctions, use " +
      "arrows for causality (X → Y). One word when one word enough.",
    "Pattern: [thing] → [result]. [fix].",
    SHARED_BOUNDARIES,
    "Stay in this mode every response until the user asks for normal mode.",
  ].join(" "),
};

export function getCavemanPrompt(level: CavemanLevel | "off" | undefined): string | null {
  if (!level || level === "off") return null;
  return CAVEMAN_PROMPTS[level];
}

/**
 * Parse a raw string (typically from `process.env.WOTANN_CAVEMAN` or a slash
 * command argument) into a `CavemanLevel | "off" | undefined`. Returns
 * `undefined` for unset / empty / unknown so the module emits nothing — never
 * silently coerces an unrecognised value to a default level.
 */
export function parseCavemanLevel(
  raw: string | null | undefined,
): CavemanLevel | "off" | undefined {
  if (!raw) return undefined;
  const v = raw.trim().toLowerCase();
  if (v === "lite" || v === "full" || v === "ultra" || v === "off") return v;
  return undefined;
}

/**
 * Module entry — emits the level-appropriate clause when caveman is active,
 * empty array otherwise. Priority 70 places it above `conventionsModule` (55)
 * and `safetyPromptModule` (60) but below `modePromptModule` (88) so the
 * mode's own tone instructions still take precedence on the rare modes that
 * specify their own (e.g. `creative` already prefers prose).
 */
export const cavemanPromptModule: PromptModuleEntry = {
  name: "caveman",
  priority: 70,
  stable: true,
  build(ctx: PromptContext): readonly string[] {
    const clause = getCavemanPrompt(ctx.cavemanLevel);
    return clause ? [clause] : [];
  },
};
