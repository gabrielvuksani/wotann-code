/**
 * Architect/Editor Dual-Model Pipeline.
 *
 * INSPIRED BY: Aider's Architect Mode — separate thinking from editing.
 *
 * FLOW:
 * 1. Architect model (strong reasoning: Opus, GPT-5.4) analyzes the task
 *    and produces a structured plan with specific file changes
 * 2. Editor model (fast/cheap: Sonnet, GPT-4.1, Gemini Flash) translates
 *    the architect's plan into precise code edits
 *
 * WOTANN ADVANTAGE: Auto-selects the pair based on task complexity and cost budget.
 * Aider requires manual model selection.
 */

import type { ProviderName } from "../core/types.js";
import { firstProviderKey, PROVIDER_DEFAULTS } from "../providers/model-defaults.js";
import { LLMFlow, type LLMFlowName } from "../intelligence/llm-flows.js";

// ── Types ──────────────────────────────────────────────────

export interface ArchitectPlan {
  readonly analysis: string;
  readonly filesToModify: readonly string[];
  readonly steps: readonly string[];
  readonly risks: readonly string[];
  readonly estimatedComplexity: "low" | "medium" | "high";
}

export interface ArchitectEditorConfig {
  readonly architectProvider?: ProviderName;
  readonly architectModel?: string;
  readonly editorProvider?: ProviderName;
  readonly editorModel?: string;
  readonly maxArchitectTokens?: number;
  readonly maxEditorTokens?: number;
}

export interface ArchitectEditorResult {
  readonly architectOutput: string;
  readonly editorOutput: string;
  readonly totalTokens: number;
  readonly totalDurationMs: number;
  // Round 9 — `architectProvider`/`editorProvider` are now optional.
  // Previously the type was non-optional `ProviderName` which forced
  // callers to fabricate "ollama" when the executor didn't echo a
  // provider; that lied to downstream consumers (cost ledger, audit
  // trail) about what model actually ran. Optional surfaces the
  // unknown state honestly so result-tagging code can omit the
  // attribution rather than tag with a phantom provider.
  readonly architectProvider?: ProviderName;
  readonly editorProvider?: ProviderName;
}

export interface ArchitectEditorExecutorResult {
  readonly output: string;
  readonly tokensUsed: number;
  readonly provider?: ProviderName;
}

export type ArchitectEditorExecutor = (options: {
  readonly prompt: string;
  readonly provider?: ProviderName;
  readonly model?: string;
  readonly maxTokens?: number;
  /**
   * Wave A3.1 — LLMFlow tag the executor must thread through to its
   * underlying provider.query() so the cost-tracker can index this
   * span as ARCHITECT_PLAN vs EDITOR_APPLY rather than the generic
   * CHAT_RESPONSE bucket. The executor is free to ignore the field
   * (test stubs typically do), but production wiring (index.ts ->
   * runtime.query) MUST forward it onto WotannQueryOptions.flow.
   */
  readonly flow?: LLMFlowName;
}) => Promise<ArchitectEditorExecutorResult>;

// ── Default Model Pairs ────────────────────────────────────

// Round 64 (2026-05-16) vendor-agnostic audit closure: every pair
// now derives from PROVIDER_DEFAULTS instead of literal model strings.
// Adding a new flagship model to the registry automatically updates
// these pairings — no second-source-of-truth maintenance. The labels
// stay literal because they're user-facing UI text.
const PREFERRED_ORACLE_PROVIDER = firstProviderKey() as ProviderName;
const PREFERRED_ORACLE_DEFAULTS = PROVIDER_DEFAULTS[PREFERRED_ORACLE_PROVIDER]!;

const MODEL_PAIRS: ReadonlyArray<{
  architect: { provider: ProviderName; model: string };
  editor: { provider: ProviderName; model: string };
  label: string;
}> = [
  {
    // Anthropic Opus → Sonnet: oracle = strongest, worker = cheap-but-capable.
    architect: { provider: "anthropic", model: PROVIDER_DEFAULTS["anthropic"]!.oracleModel },
    editor: { provider: "anthropic", model: PROVIDER_DEFAULTS["anthropic"]!.workerModel },
    label: "Claude Opus→Sonnet (highest quality)",
  },
  {
    // OpenAI-only fallback (2026-05-23): GPT oracle → GPT worker. Covers
    // users who only have an OpenAI API key — without this pair they fall
    // through to copilot→ollama which requires both subscription + local.
    architect: { provider: "openai", model: PROVIDER_DEFAULTS["openai"]!.oracleModel },
    editor: { provider: "openai", model: PROVIDER_DEFAULTS["openai"]!.workerModel },
    label: "GPT oracle→GPT worker (OpenAI-only)",
  },
  {
    // Cross-vendor hybrid: Anthropic worker as planner, Gemini Flash as
    // editor. Cost-optimised — Gemini Flash is currently the cheapest
    // 1M-context tool-capable editor.
    architect: { provider: "anthropic", model: PROVIDER_DEFAULTS["anthropic"]!.workerModel },
    editor: { provider: "gemini", model: PROVIDER_DEFAULTS["gemini"]!.workerModel },
    label: "Claude Sonnet→Gemini Flash (cost-effective)",
  },
  {
    // Canonical native pair: oracle for planning, default for editing.
    // The provider is registry-order-derived so this slot tracks the
    // configured canonical provider instead of hardcoding a vendor.
    architect: {
      provider: PREFERRED_ORACLE_PROVIDER,
      model: PREFERRED_ORACLE_DEFAULTS.oracleModel,
    },
    editor: {
      provider: PREFERRED_ORACLE_PROVIDER,
      model: PREFERRED_ORACLE_DEFAULTS.defaultModel,
    },
    label: "Canonical oracle→default (native)",
  },
  {
    // Subscription-Copilot architect → local Ollama editor. The Ollama
    // entry is intentionally the *defaultModel* (whatever the user
    // installed locally), not a hardcoded model — workshop policy is
    // "user installs whatever model they want" (Ollama default ships
    // as gemma4:e4b but the override is the right contract).
    architect: { provider: "copilot", model: PROVIDER_DEFAULTS["copilot"]!.defaultModel },
    editor: { provider: "ollama", model: PROVIDER_DEFAULTS["ollama"]!.defaultModel },
    label: "Copilot→Ollama (hybrid, low cost)",
  },
];

// ── Pipeline ───────────────────────────────────────────────

/**
 * Run the architect/editor pipeline.
 *
 * The architect gets the full task description and produces a plan.
 * The editor gets the plan and produces the actual code changes.
 */
export async function runArchitectEditor(
  executor: ArchitectEditorExecutor,
  task: string,
  config?: ArchitectEditorConfig,
): Promise<ArchitectEditorResult> {
  const startTime = Date.now();

  // ── Phase 1: Architect ──
  const architectPrompt = [
    "You are the ARCHITECT. Your job is to ANALYZE and PLAN, not write code.",
    "",
    "Analyze this task and produce a structured plan:",
    "1. What files need to be modified?",
    "2. What is the step-by-step approach?",
    "3. What are the risks or edge cases?",
    "4. What is the estimated complexity?",
    "",
    "TASK:",
    task,
    "",
    "Output ONLY the analysis and plan. Do NOT write any code.",
  ].join("\n");

  const architectResult = await executor({
    prompt: architectPrompt,
    provider: config?.architectProvider,
    model: config?.architectModel,
    maxTokens: config?.maxArchitectTokens ?? 4096,
    flow: LLMFlow.ARCHITECT_PLAN,
  });
  const architectOutput = architectResult.output;
  const architectTokens = architectResult.tokensUsed;
  // Round 9 un-bias: trust the executor's echoed provider, then the
  // user-supplied config. If neither is set the field stays undefined
  // — never silently tag results as "ollama" when the call might
  // have hit Anthropic / Gemini / OpenAI. The result-tagger downstream
  // knows to omit attribution for an undefined provider rather than
  // fabricate one.
  const architectProvider: ProviderName | undefined =
    architectResult.provider ?? config?.architectProvider;

  // ── Phase 2: Editor ──
  const editorPrompt = [
    "You are the EDITOR. An architect has analyzed a task and produced a plan.",
    "Your job is to IMPLEMENT the plan with precise code changes.",
    "",
    "ARCHITECT'S PLAN:",
    architectOutput,
    "",
    "ORIGINAL TASK:",
    task,
    "",
    "Implement ALL the steps from the plan. Write the actual code.",
  ].join("\n");

  const editorResult = await executor({
    prompt: editorPrompt,
    provider: config?.editorProvider,
    model: config?.editorModel,
    maxTokens: config?.maxEditorTokens ?? 8192,
    flow: LLMFlow.EDITOR_APPLY,
  });
  const editorOutput = editorResult.output;
  const editorTokens = editorResult.tokensUsed;
  // Same un-bias as architectProvider above (Round 9). Optional so
  // unknown-provider state is surfaced honestly.
  const editorProvider: ProviderName | undefined = editorResult.provider ?? config?.editorProvider;

  return {
    architectOutput,
    editorOutput,
    totalTokens: architectTokens + editorTokens,
    totalDurationMs: Date.now() - startTime,
    architectProvider,
    editorProvider,
  };
}

/**
 * Auto-select the best model pair based on available providers.
 */
export function selectModelPair(availableProviders: ReadonlySet<ProviderName>): {
  architect: { provider: ProviderName; model: string };
  editor: { provider: ProviderName; model: string };
} | null {
  for (const pair of MODEL_PAIRS) {
    if (
      availableProviders.has(pair.architect.provider) &&
      availableProviders.has(pair.editor.provider)
    ) {
      return { architect: pair.architect, editor: pair.editor };
    }
  }
  return null;
}
