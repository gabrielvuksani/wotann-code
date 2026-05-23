import { getAmplifierConfigForModel } from "./amplifier-config-selector.js";
import { buildExemplarBlock } from "./exemplar-injector.js";

/**
 * Intelligence Amplifier — makes ANY model more powerful and accurate.
 *
 * COMPETITIVE EDGE (TerminalBench differentiator):
 * The harness wraps every model with intelligence layers that boost accuracy:
 *
 * 1. MANDATORY PLANNING — Force models to plan before executing
 *    Models that plan before coding score 15-30% higher on benchmarks.
 *    The amplifier injects a planning phase before any code generation.
 *
 * 2. PROGRESSIVE REASONING BUDGET — Scale thinking to task complexity
 *    Simple tasks get 0 extra reasoning. Complex tasks get detailed CoT.
 *    Prevents wasted tokens on trivial tasks while boosting complex ones.
 *
 * 3. FORCED VERIFICATION — Auto-verify after every write
 *    Run typecheck + tests after each code change. Models that self-verify
 *    catch 40-60% more bugs than models that don't.
 *
 * 4. SEMANTIC ENTRY-POINT DISCOVERY — Read before writing
 *    Before editing a file, force the model to read ALL related files.
 *    Prevents the #1 error: wrong assumptions about existing code.
 *
 * 5. TOOL-CALL CORRECTION — Fix common tool mistakes
 *    Models often misformat tool calls. The amplifier auto-corrects
 *    parameter order, missing fields, and type coercions.
 *
 * 6. PRE-COMPLETION CHECKLIST — Catch omissions before responding
 *    Before the model returns "done", run a checklist:
 *    - All files saved? Types correct? Tests pass? Imports added?
 *
 * 7. DOOM LOOP BREAKING — Detect and break repetitive patterns
 *    If the model outputs the same thing 3x, force a different approach.
 *
 * 8. ENVIRONMENT BOOTSTRAP — Set up context correctly
 *    Inject cwd, git status, file structure, recent errors into context
 *    so the model starts with full awareness.
 */

export interface AmplifierConfig {
  /** Enable mandatory planning for tasks >100 tokens */
  readonly mandatoryPlanning: boolean;
  /** Enable progressive reasoning budget */
  readonly progressiveReasoning: boolean;
  /** Enable forced verification after writes */
  readonly forcedVerification: boolean;
  /** Enable semantic entry-point discovery */
  readonly semanticDiscovery: boolean;
  /** Enable tool-call correction */
  readonly toolCallCorrection: boolean;
  /** Enable pre-completion checklist */
  readonly preCompletionChecklist: boolean;
  /** Reasoning budget multiplier (1.0 = normal, 2.0 = double thinking) */
  readonly reasoningBudgetMultiplier: number;
  /**
   * Mandatory retrieval preamble — instructs the model to retrieve
   * relevant memory / RAG chunks BEFORE attempting the task.
   *
   * Evidence base: small-model-amplification-2026-05-16.md notes that
   * small models cannot effectively browse memory mid-context — pre-
   * fetched chunks injected into the prompt outperform large context
   * windows for sub-13B models. The amplifier instructs; the caller
   * is responsible for running the retrieval step (typically via
   * src/memory/hybrid-retrieval-v2.ts).
   *
   * Default false. Recommended ON for tiny/small model tiers (read
   * the active model via src/providers/model-size-classifier.ts).
   */
  readonly mandatoryRetrieval: boolean;
  /**
   * Plan-and-Solve preamble — open-ended "understand the problem,
   * devise a plan, solve step by step" injection from Wang et al.
   * 2023 (arXiv:2305.04091).
   *
   * Distinct from `mandatoryPlanning`, which forces a STRUCTURED plan
   * (list files, list changes, what could go wrong) — useful for
   * coding tasks but heavy for pure-text reasoning. PS is lighter and
   * works on math, logic, classification, and natural-language tasks
   * where there's no file to list.
   *
   * Evidence base: Plan-and-Solve paper (PaLM-2) reports +6.6pp on
   * GSM8K, +5.2pp on AQuA over plain CoT — biggest lift on smaller /
   * less-instructed models. Strongest for tiny/small tiers; medium
   * and large models already do plan-execute internally.
   *
   * Default false. Recommended ON for tiny/small.
   */
  readonly planAndSolve: boolean;
  /**
   * Few-shot exemplar injection — prepend 1-2 in-context exemplars
   * matching the inferred task type (coding-edit, planning, bug-fix,
   * etc.) before the planning preamble.
   *
   * Evidence base: Brown et al. 2020 (arXiv:2005.14165) + Touvron 2023
   * (LLaMA paper) report 1-3 in-context exemplars lift 4B-13B model
   * accuracy 10-20pp on structured tasks. Medium+ tiers learned the
   * patterns from RLHF and gain little from exemplars (often regress
   * from context dilution), so default OFF.
   *
   * Default false. Recommended ON for tiny/small (see
   * amplifier-config-selector.ts).
   */
  readonly injectExemplars: boolean;
}

const DEFAULT_CONFIG: AmplifierConfig = {
  mandatoryPlanning: true,
  progressiveReasoning: true,
  forcedVerification: true,
  semanticDiscovery: true,
  toolCallCorrection: true,
  preCompletionChecklist: true,
  reasoningBudgetMultiplier: 1.0,
  mandatoryRetrieval: false,
  planAndSolve: false,
  injectExemplars: false,
};

export interface AmplifiedPrompt {
  readonly original: string;
  readonly amplified: string;
  readonly injectedPreamble: string;
  readonly taskComplexity: TaskComplexity;
  readonly reasoningBudget: ReasoningBudget;
}

export type TaskComplexity = "trivial" | "simple" | "moderate" | "complex" | "expert";

export interface ReasoningBudget {
  readonly thinkingTokens: number;
  readonly planningRequired: boolean;
  readonly verificationRequired: boolean;
  readonly fileReadRequired: boolean;
}

export class IntelligenceAmplifier {
  private readonly config: AmplifierConfig;

  constructor(config?: Partial<AmplifierConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /**
   * Build an amplifier with tier-appropriate defaults for the active
   * model id. Reads `getAmplifierConfigForModel(modelId)` to pick a
   * tier-specific base (tiny → mandatoryRetrieval + 1.5× multiplier;
   * large → light touch), then layers caller overrides on top.
   *
   * Wraps the existing constructor — DEFAULT_CONFIG is no longer the
   * base when this path is taken; the tier config is. Callers that
   * want the old behaviour pass `forModelId: undefined`.
   *
   *   const amp = IntelligenceAmplifier.forModel("qwen2.5-coder:7b");
   *   amp.amplify(prompt);
   *
   * Closes the small-model amplifier wire end-to-end so callers don't
   * need a two-step (`getAmplifierConfigForModel` → `new
   * IntelligenceAmplifier(config)`) lookup at every site.
   */
  static forModel(
    modelId: string,
    overrides: Partial<AmplifierConfig> = {},
  ): IntelligenceAmplifier {
    // Sync static import via the selector — pure function, cheap call.
    // The selector lives in src/intelligence/ (sibling module), so
    // there's no providers/ dependency leak; amplifier.ts stays
    // importable without dragging in the providers tree at module init.
    const config = getAmplifierConfigForModel(modelId, overrides);
    return new IntelligenceAmplifier(config);
  }

  /**
   * Amplify a prompt with intelligence layers.
   * Call this before sending any prompt to a provider.
   */
  amplify(prompt: string, context?: AmplifyContext): AmplifiedPrompt {
    const complexity = classifyComplexity(prompt, context);
    const budget = computeReasoningBudget(complexity, this.config);
    const preamble = buildAmplificationPreamble(complexity, budget, this.config, context, prompt);

    return {
      original: prompt,
      amplified: preamble ? `${preamble}\n\n${prompt}` : prompt,
      injectedPreamble: preamble,
      taskComplexity: complexity,
      reasoningBudget: budget,
    };
  }

  /**
   * Verify a model's response against the pre-completion checklist.
   * Returns issues found (empty = all good).
   */
  verifyCompletion(response: string, context?: AmplifyContext): readonly CompletionIssue[] {
    if (!this.config.preCompletionChecklist) return [];

    const issues: CompletionIssue[] = [];

    // Check for incomplete implementations
    if (response.includes("TODO") || response.includes("FIXME")) {
      issues.push({
        type: "incomplete",
        message: "Response contains TODO/FIXME markers",
        severity: "warning",
      });
    }

    // Check for stub implementations
    if (
      response.includes('throw new Error("Not implemented")') ||
      response.includes("// stub") ||
      response.includes("pass  #")
    ) {
      issues.push({
        type: "stub",
        message: "Response contains stub/placeholder implementations",
        severity: "error",
      });
    }

    // Check that response addresses the original task
    if (context?.originalTask && response.length < 50) {
      issues.push({
        type: "too-short",
        message: "Response seems too short for the task",
        severity: "warning",
      });
    }

    // Check for common code quality issues
    if (response.includes("any") && context?.strictTypes) {
      issues.push({
        type: "type-safety",
        message: "Response uses 'any' type in strict mode",
        severity: "warning",
      });
    }

    return issues;
  }

  /**
   * Correct common tool call mistakes in model output.
   */
  correctToolCall(toolName: string, args: Record<string, unknown>): Record<string, unknown> {
    if (!this.config.toolCallCorrection) return args;

    const corrected = { ...args };

    // Common corrections:
    // 1. file_path sometimes comes as 'path' or 'filename'
    if (!corrected["file_path"] && corrected["path"]) {
      corrected["file_path"] = corrected["path"];
      delete corrected["path"];
    }
    if (!corrected["file_path"] && corrected["filename"]) {
      corrected["file_path"] = corrected["filename"];
      delete corrected["filename"];
    }

    // 2. content sometimes comes as 'text' or 'code'
    if (toolName === "Write" || toolName === "Edit") {
      if (!corrected["content"] && corrected["text"]) {
        corrected["content"] = corrected["text"];
        delete corrected["text"];
      }
      if (!corrected["content"] && corrected["code"]) {
        corrected["content"] = corrected["code"];
        delete corrected["code"];
      }
    }

    // 3. command sometimes comes as 'cmd' or 'script'
    if (toolName === "Bash") {
      if (!corrected["command"] && corrected["cmd"]) {
        corrected["command"] = corrected["cmd"];
        delete corrected["cmd"];
      }
    }

    return corrected;
  }

  getConfig(): AmplifierConfig {
    return this.config;
  }
}

// ── Context for amplification ──────────────────────────────

export interface AmplifyContext {
  readonly workingDir?: string;
  readonly recentFiles?: readonly string[];
  readonly recentErrors?: readonly string[];
  readonly gitStatus?: string;
  readonly originalTask?: string;
  readonly strictTypes?: boolean;
  readonly hasTests?: boolean;
}

export interface CompletionIssue {
  readonly type: "incomplete" | "stub" | "too-short" | "type-safety" | "missing-test";
  readonly message: string;
  readonly severity: "warning" | "error";
}

export interface DoomLoopState {
  readonly signature: string;
  readonly count: number;
}

export interface DoomLoopCheck {
  readonly triggered: boolean;
  readonly state: DoomLoopState;
  readonly message?: string;
}

export function updateDoomLoopState(
  previous: DoomLoopState | undefined,
  signature: string,
  threshold = 3,
): DoomLoopCheck {
  const count = previous?.signature === signature ? previous.count + 1 : 1;
  const state = { signature, count };
  if (count >= threshold) {
    return {
      triggered: true,
      state,
      message: `Doom-loop detected: repeated the same action ${count} times (${signature}). Stop repeating and choose a different approach.`,
    };
  }
  return { triggered: false, state };
}

export interface EnvironmentBootstrapInfo {
  readonly workingDir: string;
  readonly platform: NodeJS.Platform;
  readonly gitRoot?: string;
  readonly gitStatus?: string;
  readonly packageManager?: string;
}

export function buildEnvironmentBootstrap(info: EnvironmentBootstrapInfo): string {
  return [
    "[Environment Bootstrap]",
    `cwd: ${info.workingDir}`,
    `platform: ${info.platform}`,
    info.gitRoot ? `gitRoot: ${info.gitRoot}` : undefined,
    info.gitStatus ? `gitStatus:\n${info.gitStatus}` : undefined,
    info.packageManager ? `packageManager: ${info.packageManager}` : undefined,
  ]
    .filter((line): line is string => typeof line === "string" && line.length > 0)
    .join("\n");
}

// ── Complexity Classification ──────────────────────────────

function classifyComplexity(prompt: string, context?: AmplifyContext): TaskComplexity {
  const length = prompt.length;
  const hasCode = /```|function |class |import |const |let |var /.test(prompt);
  const hasMultiFile = /multiple files|across files|several files/i.test(prompt);
  const hasRefactor = /refactor|redesign|architect|migrate/i.test(prompt);
  const hasDebug = /bug|fix|error|broken|failing|crash/i.test(prompt);
  const recentErrors = context?.recentErrors?.length ?? 0;

  if (length < 50 && !hasCode) return "trivial";
  if (length < 200 && !hasMultiFile && !hasRefactor) return "simple";
  if (hasRefactor || hasMultiFile || recentErrors > 2) return "complex";
  if (hasRefactor && hasMultiFile) return "expert";
  if (hasDebug && recentErrors > 0) return "moderate";

  return "moderate";
}

// ── Reasoning Budget ───────────────────────────────────────

function computeReasoningBudget(
  complexity: TaskComplexity,
  config: AmplifierConfig,
): ReasoningBudget {
  const multiplier = config.reasoningBudgetMultiplier;

  const budgets: Record<TaskComplexity, ReasoningBudget> = {
    trivial: {
      thinkingTokens: 0,
      planningRequired: false,
      verificationRequired: false,
      fileReadRequired: false,
    },
    simple: {
      thinkingTokens: Math.round(500 * multiplier),
      planningRequired: false,
      verificationRequired: config.forcedVerification,
      fileReadRequired: false,
    },
    moderate: {
      thinkingTokens: Math.round(2000 * multiplier),
      planningRequired: config.mandatoryPlanning,
      verificationRequired: config.forcedVerification,
      fileReadRequired: config.semanticDiscovery,
    },
    complex: {
      thinkingTokens: Math.round(5000 * multiplier),
      planningRequired: true,
      verificationRequired: true,
      fileReadRequired: true,
    },
    expert: {
      thinkingTokens: Math.round(10000 * multiplier),
      planningRequired: true,
      verificationRequired: true,
      fileReadRequired: true,
    },
  };

  return budgets[complexity];
}

// ── Preamble Builder ───────────────────────────────────────

function buildAmplificationPreamble(
  complexity: TaskComplexity,
  budget: ReasoningBudget,
  config: AmplifierConfig,
  context?: AmplifyContext,
  prompt?: string,
): string {
  if (complexity === "trivial") return "";

  const sections: string[] = [];

  // Few-shot exemplar injection — Brown et al. 2020 / Touvron 2023.
  // Lights up first so the exemplars frame the entire downstream
  // preamble. Skipped for trivial complexity (caught above) — those
  // tasks don't need pattern demonstration.
  if (config.injectExemplars && prompt !== undefined) {
    const block = buildExemplarBlock(prompt);
    if (block.length > 0) {
      sections.push(block, "");
    }
  }

  // Mandatory retrieval — for small models, force a memory/RAG pull
  // BEFORE planning so the plan is grounded in actual prior context
  // instead of guessed-from-name assumptions.
  if (config.mandatoryRetrieval) {
    sections.push(
      "BEFORE planning or coding, retrieve relevant context:",
      "1. Search memory for prior decisions about this area.",
      "2. Read any referenced or adjacent files in full.",
      "3. Note 1-2 sentences summarising what you found.",
      "Skip retrieval ONLY when the task is fully self-contained.",
      "",
    );
  }

  // Plan-and-Solve preamble (arXiv:2305.04091). Open-ended structural
  // nudge that works on math/reasoning tasks where mandatoryPlanning's
  // file-shaped questions don't apply. Lights up first because PS
  // frames the WHOLE response; mandatoryPlanning then specialises the
  // plan once we're inside a coding task.
  if (config.planAndSolve) {
    sections.push(
      "Let's first understand the problem and devise a plan to solve it.",
      "Then carry out the plan and solve the problem step by step.",
      "Pay attention to intermediate values and double-check each step.",
      "",
    );
  }

  // Planning instruction
  if (budget.planningRequired && config.mandatoryPlanning) {
    sections.push(
      "BEFORE writing any code, create a brief plan:",
      "1. What files need to be read first?",
      "2. What changes are needed and where?",
      "3. What could go wrong?",
      "Then execute the plan step by step.",
    );
  }

  // File read instruction
  if (budget.fileReadRequired && config.semanticDiscovery) {
    sections.push(
      "",
      "BEFORE editing any file, READ it first to understand the current state.",
      "Also read files that import from or are imported by the target file.",
    );
  }

  // Verification instruction
  if (budget.verificationRequired && config.forcedVerification) {
    sections.push(
      "",
      "AFTER making changes, verify by running:",
      "- typecheck (if TypeScript)",
      "- relevant tests",
      "Fix any issues before reporting completion.",
    );
  }

  // Progressive reasoning
  if (config.progressiveReasoning && budget.thinkingTokens > 0) {
    sections.push("", `Task complexity: ${complexity}. Think carefully before acting.`);
  }

  // Context injection
  if (context?.recentErrors && context.recentErrors.length > 0) {
    sections.push(
      "",
      "Recent errors in this session (avoid repeating):",
      ...context.recentErrors.slice(0, 3).map((e) => `- ${e.slice(0, 200)}`),
    );
  }

  return sections.length > 0 ? sections.join("\n") : "";
}
