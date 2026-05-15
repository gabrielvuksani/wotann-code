/**
 * Dynamic Prompt Module System — 16 independent modules assembled at runtime.
 * OpenClaw + Claude Code pattern: each module checks context, returns empty when unused.
 *
 * Total budget: ~1,540 tokens for the entire self-awareness context.
 * Modules sorted by priority (highest first), empty modules excluded at zero cost.
 */

import type { PromptContext, PromptModuleEntry } from "../engine.js";

// ── Import all 16 modules ──────────────────────────────────

import { identityPromptModule } from "./identity.js";
import { toolsPromptModule } from "./tools.js";
import { skillsPromptModule } from "./skills.js";
import { capabilitiesPromptModule } from "./capabilities.js";
import { memoryPromptModule } from "./memory.js";
import { projectPromptModule } from "./project.js";
import { userPromptModule } from "./user.js";
import { surfacesPromptModule } from "./surfaces.js";
import { phonePromptModule } from "./phone.js";
import { costPromptModule } from "./cost.js";
import { modePromptModule } from "./mode.js";
import { channelsPromptModule } from "./channels.js";
import { safetyPromptModule } from "./safety.js";
import { conventionsModule } from "./conventions.js";
import { historyPromptModule } from "./history.js";
import { securityPromptModule } from "./security.js";
import { llmsTxtPromptModule } from "./llms-txt.js";
import { cavemanPromptModule } from "./caveman.js";

// ── Re-export types for convenience ────────────────────────

export type { PromptContext, PromptModuleEntry };

/** Backward-compatible alias for PromptModuleEntry */
export type PromptModule = PromptModuleEntry;

// ── Module Registry ────────────────────────────────────────

const ALL_MODULES: readonly PromptModuleEntry[] = [
  identityPromptModule, // 100 - "You are WOTANN..."
  capabilitiesPromptModule, //  95 - native vs emulated capabilities
  toolsPromptModule, //  92 - available tools
  projectPromptModule, //  90 - working dir, git branch
  modePromptModule, //  88 - current mode description
  surfacesPromptModule, //  85 - connected devices (CLI/Desktop/iOS)
  phonePromptModule, //  82 - iOS phone capabilities
  costPromptModule, //  80 - session cost, budget
  userPromptModule, //  75 - user preferences
  llmsTxtPromptModule, //  72 - llms.txt AI-readable project docs
  memoryPromptModule, //  70 - relevant memories
  cavemanPromptModule, //  70 - caveman output compression (opt-in)
  skillsPromptModule, //  65 - available skills
  safetyPromptModule, //  60 - guardrails
  securityPromptModule, //  58 - exploit mode (MITRE ATT&CK, tools)
  conventionsModule, //  55 - project coding conventions
  channelsPromptModule, //  50 - active messaging channels
  historyPromptModule, //  45 - session history summary
];

// ── Module Context (simplified adapter) ────────────────────

export interface ModuleContext {
  readonly isMinimal: boolean;
  readonly cavemanLevel?: "lite" | "full" | "ultra" | "off";
  readonly provider: string;
  readonly model: string;
  readonly contextWindow: number;
  readonly workingDir: string;
  readonly sessionId: string;
  readonly mode: string;
  readonly connectedSurfaces: readonly string[];
  readonly phoneConnected: boolean;
  readonly sessionCost: number;
  readonly budgetRemaining: number;
  readonly activeChannels: readonly string[];
  readonly gitBranch?: string;
  readonly recentFiles?: readonly string[];
  readonly userContext?: string;
  readonly memoryContext?: string;
  readonly skillNames?: readonly string[];
  readonly activeAgents?: number;
}

/**
 * Convert a ModuleContext (used by AppShell) to PromptContext (used by modules).
 */
function toPromptContext(ctx: ModuleContext): PromptContext {
  return {
    provider: ctx.provider,
    model: ctx.model,
    contextWindow: ctx.contextWindow,
    workingDir: ctx.workingDir,
    sessionId: ctx.sessionId,
    mode: ctx.mode,
    sessionCost: ctx.sessionCost,
    budgetRemaining: ctx.budgetRemaining,
    connectedSurfaces: ctx.connectedSurfaces,
    phoneConnected: ctx.phoneConnected,
    activeChannels: ctx.activeChannels,
    gitBranch: ctx.gitBranch,
    recentFiles: ctx.recentFiles,
    userContext: ctx.userContext,
    memoryContext: ctx.memoryContext,
    skillNames: ctx.skillNames,
    activeAgents: ctx.activeAgents !== undefined ? [`${ctx.activeAgents} active`] : undefined,
    cavemanLevel: ctx.cavemanLevel,
  };
}

// ── Assembly Functions ─────────────────────────────────────

/**
 * Assemble the modules into two pools — `stable` (cacheable prefix
 * content) and `volatile` (per-query dynamic suffix content) — based on
 * each module's `stable` flag.
 *
 * Why this split exists: Anthropic's `buildSystemBlocks` splits the
 * system prompt on `\n{2,}` boundaries and applies `cache_control` to
 * the first 4 large (>=4096 char) blocks. Before this split, ALL
 * runtime modules landed in the dynamic suffix (after the `---`
 * divider), so they never picked up `cache_control` markers and the
 * prompt cache missed on every request. Now the stable pool joins
 * `cachedParts` upstream in the engine and rides the cache window;
 * the volatile pool stays in `dynamicParts` so per-query variability
 * (mode switches, memory updates, cost accumulation, channel state)
 * doesn't churn the cache prefix.
 *
 * Both pools preserve priority ordering (highest first) so each pool's
 * internal layout matches the previous single-pool ordering. Empty
 * modules are excluded at zero cost.
 */
export function assembleStableAndVolatile(context: ModuleContext): {
  stable: string;
  volatile: string;
} {
  const promptCtx = toPromptContext(context);
  const sorted = [...ALL_MODULES].sort((a, b) => b.priority - a.priority);

  const stableTexts: string[] = [];
  const volatileTexts: string[] = [];

  for (const m of sorted) {
    const lines = m.build(promptCtx);
    if (lines.length === 0) continue;
    const text = lines.join("\n");
    if (text.length === 0) continue;
    if (m.stable === true) {
      stableTexts.push(text);
    } else {
      volatileTexts.push(text);
    }
  }

  return {
    stable: stableTexts.join("\n\n"),
    volatile: volatileTexts.join("\n\n"),
  };
}

/**
 * Assemble all prompt modules into a single system prompt section.
 * Modules sorted by priority (highest first). Empty modules excluded.
 *
 * Backward-compat thin wrapper: concatenates both pools so callers that
 * predate the cache-aware split keep working. New callers should prefer
 * `assembleStableAndVolatile` and route the two pools to cached/dynamic
 * parts separately.
 */
export function assemblePromptModules(context: ModuleContext): string {
  const { stable, volatile } = assembleStableAndVolatile(context);
  return [stable, volatile].filter((s) => s.length > 0).join("\n\n");
}

/**
 * Get the list of all available module names.
 */
export function getModuleNames(): readonly string[] {
  return ALL_MODULES.map((m) => m.name);
}

/**
 * Estimate token count of assembled modules.
 */
export function estimateModuleTokens(context: ModuleContext): number {
  const text = assemblePromptModules(context);
  return Math.ceil(text.length / 4);
}
