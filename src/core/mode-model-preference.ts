/**
 * mode-model-preference — Per-mode model-tier preferences.
 *
 * Port of the Plan/Act-mode model swap pattern documented by Cline:
 *   https://cline.bot/blog/plan-smarter-code-faster-clines-plan-act-is-the-paradigm-for-agentic-coding
 *
 * The motivation:
 *   PLAN mode does reasoning over a problem — high cognitive demand,
 *   low token volume. Best served by a strong reasoning model
 *   (Claude Opus, GPT-5-thinking, etc.).
 *   ACT mode executes the plan — high token volume, low per-step
 *   cognitive demand. Best served by a fast/cheap model (Claude
 *   Haiku, GPT-5-fast, GPT-OSS, Gemma 3).
 *
 * Cost impact (per Cline's published numbers):
 *   Always-on Opus: ~$15/M-input + ~$75/M-output
 *   Plan-Opus + Act-Haiku: roughly 60% reduction in spend on
 *     long agentic loops with no measurable quality loss
 *
 * This module is PURE function — it returns a tier preference
 * (`reasoning` / `fast` / `balanced`) per mode. The actual model
 * resolution is delegated to provider-ladder + capability-augmenter
 * so this stays vendor-agnostic.
 *
 * Wired via: `src/core/mode-cycling.ts` (returns the preference for
 * the current mode) → `src/providers/model-router.ts` (resolves the
 * tier preference into a concrete provider:model).
 *
 * Quality bars:
 *   - QB#1 immutable: PREFERENCES is frozen
 *   - QB#3 honest stub: returns "balanced" for unknown modes; never
 *     throws on unknown WotannMode (the union may grow)
 *   - QB#7 stateless: pure function
 *   - QB#11 sibling-site: uses WotannMode from mode-cycling.ts;
 *     does NOT redefine the mode union
 */

import type { WotannMode } from "./mode-cycling.js";

// ── Public types ─────────────────────────────────────────────────────

/**
 * Coarse model tier — independent of any specific provider. The
 * provider-ladder is responsible for translating these into concrete
 * provider:model pairs based on the user's available credentials and
 * the capability-fingerprint of each model.
 *
 * - "reasoning"  — strongest, slowest, most expensive (Opus, GPT-5-thinking,
 *                   Gemini 2.5-pro-thinking)
 * - "balanced"   — default tier (Sonnet, GPT-5, Gemini 2.5-pro)
 * - "fast"       — fastest, cheapest (Haiku, GPT-5-mini/fast, Gemma 3,
 *                   GPT-OSS, Pollinations free)
 * - "vision"     — multimodal-capable; takes precedence over speed when
 *                   the task involves images/screenshots
 */
export type ModelTierPreference = "reasoning" | "balanced" | "fast" | "vision";

export interface ModelPreference {
  readonly mode: WotannMode;
  readonly tier: ModelTierPreference;
  readonly rationale: string;
}

// ── Per-mode preferences ─────────────────────────────────────────────

/**
 * Default preferences — vendor-agnostic, conservative.
 * - PLAN modes get reasoning (this is where the 60% cost savings lives)
 * - ACT modes (autonomous, default) get balanced — strong enough to
 *   execute without re-planning, cheap enough to run for hours
 * - REVIEW/CRITIC get reasoning (deep analysis)
 * - INTERVIEW/TEACH get balanced (conversational)
 * - EXPLOIT gets reasoning (security work needs deep analysis)
 *
 * Override per-deployment via `customizePreferences()`.
 */
export const DEFAULT_PREFERENCES: Readonly<Record<WotannMode, ModelPreference>> = Object.freeze({
  default: Object.freeze({
    mode: "default",
    tier: "balanced",
    rationale: "general-purpose default — balanced cost/capability",
  }),
  plan: Object.freeze({
    mode: "plan",
    tier: "reasoning",
    rationale: "planning is high-cognitive-demand, low-token-volume — strongest model wins",
  }),
  acceptEdits: Object.freeze({
    mode: "acceptEdits",
    tier: "balanced",
    rationale: "edit execution after user accepts plan — speed > depth",
  }),
  auto: Object.freeze({
    mode: "auto",
    tier: "balanced",
    rationale: "auto-detected mode falls back to balanced",
  }),
  bypass: Object.freeze({
    mode: "bypass",
    tier: "balanced",
    rationale: "bypass mode keeps default tier — user controls cost",
  }),
  autonomous: Object.freeze({
    mode: "autonomous",
    tier: "fast",
    rationale: "long autonomous loops favor cheap models — depth from iteration count",
  }),
  "guardrails-off": Object.freeze({
    mode: "guardrails-off",
    tier: "balanced",
    rationale: "guardrails-off keeps default tier — user controls cost",
  }),
  focus: Object.freeze({
    mode: "focus",
    tier: "balanced",
    rationale: "focused work session — balanced is the right default",
  }),
  interview: Object.freeze({
    mode: "interview",
    tier: "balanced",
    rationale: "interview is conversational — balanced is the right default",
  }),
  teach: Object.freeze({
    mode: "teach",
    tier: "balanced",
    rationale: "teaching is conversational + explanation-heavy — balanced fits",
  }),
  review: Object.freeze({
    mode: "review",
    tier: "reasoning",
    rationale: "code review needs deep analysis — strongest model wins",
  }),
  exploit: Object.freeze({
    mode: "exploit",
    tier: "reasoning",
    rationale: "security work demands depth + careful reasoning",
  }),
});

// ── Public API ───────────────────────────────────────────────────────

/**
 * Pure function: return the preferred model tier for a given mode.
 * Returns "balanced" for unknown modes (the WotannMode union may grow
 * — be tolerant).
 */
export function getModelPreference(
  mode: WotannMode,
  preferences: Readonly<Record<WotannMode, ModelPreference>> = DEFAULT_PREFERENCES,
): ModelPreference {
  const p = preferences[mode];
  if (p) return p;
  return Object.freeze({
    mode,
    tier: "balanced",
    rationale: `unknown mode "${mode}" — defaulting to balanced`,
  });
}

/**
 * Build a custom preference set by merging overrides on top of
 * defaults. Pure: returns a new frozen record; never mutates inputs.
 */
export function customizePreferences(
  overrides: Partial<Record<WotannMode, ModelPreference>>,
): Readonly<Record<WotannMode, ModelPreference>> {
  const merged: Record<WotannMode, ModelPreference> = { ...DEFAULT_PREFERENCES };
  for (const [k, v] of Object.entries(overrides)) {
    if (v) merged[k as WotannMode] = Object.freeze(v);
  }
  return Object.freeze(merged);
}

/**
 * Suggest a vision-tier override for the current mode when the task
 * payload contains visual content (screenshots, images, video frames).
 * Used by callers like the computer-use loop where ANY mode that
 * receives a visual perception should temporarily upgrade to vision
 * regardless of the user's mode choice.
 */
export function elevateForVision(current: ModelPreference): ModelPreference {
  if (current.tier === "vision") return current;
  return Object.freeze({
    mode: current.mode,
    tier: "vision",
    rationale: `vision input present — overriding ${current.tier} tier with vision`,
  });
}

/**
 * Plan/Act adapter: when a turn transitions from plan-output → act-execute,
 * callers can request the act-tier preference for the same mode.
 * Defaults to "fast" (Cline's pattern) but can be customized.
 */
export function actTierFor(mode: WotannMode): ModelPreference {
  if (mode === "plan") {
    return Object.freeze({
      mode,
      tier: "fast",
      rationale: "ACT phase after PLAN — switch to fast/cheap model for execution",
    });
  }
  return getModelPreference(mode);
}
