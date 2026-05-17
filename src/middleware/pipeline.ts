/**
 * Middleware pipeline: executes all 26 layers in order.
 * Before hooks run in forward order (1→26), after hooks in reverse (26→1).
 *
 * Layers 1-18: Original pipeline (intent, thread, uploads, file-type-gate, sandbox, etc.)
 * Layers 19-24: TerminalBench accuracy optimizations (Sprint A + B)
 * Layer 25: Self-reflection (post-response quality validation)
 * Note: FileTypeGate (Magika classifier) sits at logical layer 3.5 between Uploads and Sandbox.
 */

import type { Middleware, MiddlewareContext, AgentResult } from "./types.js";
import { createSecretRedactorMiddleware } from "./secret-redactor.js";
import { intentGateMiddleware } from "./intent-gate.js";
import {
  threadDataMiddleware,
  uploadsMiddleware,
  sandboxMiddleware,
  guardrailMiddleware,
  toolErrorMiddleware,
  summarizationMiddleware,
  memoryMiddleware,
  clarificationMiddleware,
  cacheMiddleware,
  autonomyMiddleware,
  fileTrackMiddleware,
  forcedVerificationMiddleware,
  frustrationMiddleware,
  selfReflectionMiddleware,
} from "./layers.js";
import {
  PreCompletionChecklistMiddleware,
  createPreCompletionMiddleware,
} from "./pre-completion-checklist.js";
import {
  SystemNotificationTracker,
  createSystemNotificationsMiddleware,
} from "./system-notifications.js";
import { NonInteractiveMiddleware, createNonInteractiveMiddleware } from "./non-interactive.js";
import { PlanEnforcementMiddleware, createPlanEnforcementMiddleware } from "./plan-enforcement.js";
import {
  VerificationEnforcementMiddleware,
  createVerificationEnforcementMiddleware,
} from "./verification-enforcement.js";
import { AutoInstallMiddleware, createAutoInstallMiddleware } from "./auto-install.js";
import { StaleDetectionMiddleware, createStaleDetectionMiddleware } from "./stale-detection.js";
import { DoomLoopMiddleware, createDoomLoopMiddleware } from "./doom-loop.js";
import {
  LoopDetector,
  MultisetLoopDetector,
  createLoopDetectionMiddleware,
} from "./loop-detection.js";
import type { ToolCall as MultisetToolCall, MultisetObserveResult } from "./loop-detection.js";
import { createToolFlowGateMiddleware } from "./tool-flow-gate.js";
import { SkillRulesProvider } from "../orchestration/skill-rules-provider.js";
import {
  OutputTruncationMiddleware,
  createOutputTruncationMiddleware,
} from "./output-truncation.js";
import {
  ToolPairValidatorMiddleware,
  createToolPairValidatorMiddleware,
} from "./tool-pair-validator.js";
import { fileTypeGateMiddleware } from "./file-type-gate.js";
import {
  GuardrailProviderMiddleware,
  AllowlistProvider,
  createGuardrailProviderMiddleware,
} from "./guardrail-provider.js";
import {
  DanglingToolCallMiddleware,
  createDanglingToolCallMiddleware,
} from "./dangling-tool-call.js";
import {
  LLMErrorHandlingMiddleware,
  createLLMErrorHandlingMiddleware,
} from "./llm-error-handling.js";
import { SandboxAuditMiddleware, createSandboxAuditMiddleware } from "./sandbox-audit.js";
import {
  SanitizeToolInputsMiddleware,
  createSanitizeToolInputsMiddleware,
} from "./sanitize-tool-inputs.js";
import { ModelCallLimitMiddleware, createModelCallLimitMiddleware } from "./model-call-limit.js";
import { createToolResultSummarizerMiddleware } from "./tool-result-summarizer.js";
import { AuditTrail } from "../telemetry/audit-trail.js";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { resolveWotannHome } from "../utils/wotann-home.js";
import { TitleMiddleware, createTitleMiddleware } from "./title.js";
import {
  DeferredToolFilterMiddleware,
  createDeferredToolFilterMiddleware,
  buildDefaultDeferredToolEntries,
} from "./deferred-tool-filter.js";
import { createTrifectaGuardMiddleware } from "./layers.js";
import type { TrifectaContext } from "./trifecta-guard.js";
import { createVerifierMiddleware } from "./verifier.js";
import type {
  AggregateVerdict,
  VerificationArtifact,
  VerifierAction,
  VerifierEngine,
} from "../verification/types.js";

// ── Shared instances for new middleware ────────────────────────

const defaultChecklistInstance = new PreCompletionChecklistMiddleware();
const defaultNotificationTracker = new SystemNotificationTracker();
const defaultNonInteractiveInstance = new NonInteractiveMiddleware();
const defaultPlanEnforcementInstance = new PlanEnforcementMiddleware();
const defaultVerificationInstance = new VerificationEnforcementMiddleware(defaultChecklistInstance);
const defaultAutoInstallInstance = new AutoInstallMiddleware();
const defaultStaleDetectionInstance = new StaleDetectionMiddleware();
const defaultDoomLoopInstance = new DoomLoopMiddleware();
const defaultLoopDetectorInstance = new LoopDetector();
// Audit finding #4 wire — MultisetLoopDetector chains AFTER the legacy
// LoopDetector to catch loop classes the legacy hash-window misses:
//   1. Order-independent multiset (catches ABC / BCA reordering)
//   2. Per-tool frequency cap (catches `read_file × 50` on distinct paths)
//   3. read_file line-range bucketing (catches re-reads of overlapping ranges)
// Defaults match deer-flow (window=10, warn@30, hard-stop@50, hashRepeatWarn@3,
// hashRepeatHardStop@5). The legacy detector keeps its existing nudge
// untouched; multiset appends a SEPARATE nudge ONLY on warn / hard-stop so
// backward-compatible consumers that grep for the legacy message still match.
const defaultMultisetLoopDetectorInstance = new MultisetLoopDetector();
const defaultOutputTruncationInstance = new OutputTruncationMiddleware();
const defaultToolPairValidatorInstance = new ToolPairValidatorMiddleware();
// Lane 2 deer-flow ports (6 new middleware — closes Lane 2 parity gap).
const defaultGuardrailProviderInstance = new GuardrailProviderMiddleware(new AllowlistProvider({}));
const defaultDanglingToolCallInstance = new DanglingToolCallMiddleware();
const defaultLLMErrorHandlingInstance = new LLMErrorHandlingMiddleware();
const defaultSandboxAuditInstance = new SandboxAuditMiddleware();
// Round 30 — open-swe ports (SanitizeToolInputs + ModelCallLimit).
const defaultSanitizeToolInputsInstance = new SanitizeToolInputsMiddleware();
const defaultModelCallLimitInstance = new ModelCallLimitMiddleware();

// GA-05 (V9_UNIFIED_GAP_MATRIX_2026-04-25) — lazy AuditTrail singleton.
// Constructed on first read (not at module load) so test runs that never
// touch sandbox-audit don't open a SQLite handle on the user's home
// directory. Uses the same `~/.wotann/audit.db` path as kairos-rpc
// (audit.query handler) so daemon-side queries see the writes the
// SandboxAuditMiddleware mirrors here. Failures during construction
// (read-only home, corrupt DB) collapse to `null` so the middleware
// option stays falsy and the pipeline degrades to in-memory-only audit
// rather than crashing on every turn.
let cachedAuditTrail: AuditTrail | null | undefined = undefined;
function getDefaultAuditTrail(): AuditTrail | undefined {
  if (cachedAuditTrail !== undefined) {
    return cachedAuditTrail ?? undefined;
  }
  try {
    const wotannDir = resolveWotannHome();
    if (!existsSync(wotannDir)) {
      mkdirSync(wotannDir, { recursive: true });
    }
    const dbPath = join(wotannDir, "audit.db");
    cachedAuditTrail = new AuditTrail(dbPath);
    return cachedAuditTrail;
  } catch (err) {
    // Honest fallback (QB#6): if the audit DB can't be opened, log once
    // and fall back to in-memory-only audit. Never crash the pipeline.
    console.warn(
      `[Pipeline] AuditTrail singleton init failed: ${(err as Error).message}; sandbox audit will be in-memory only`,
    );
    cachedAuditTrail = null;
    return undefined;
  }
}
const defaultTitleInstance = new TitleMiddleware();
// Seed the deferred-tool registry with the WOTANN default surface (CORE
// always-active + evolution.* / benchmark.* / training.* / mcp.* deferred
// families with keyword triggers). Callers can swap registries per-session
// via `setRegistry()` without touching the module-default.
const defaultDeferredToolFilterInstance = new DeferredToolFilterMiddleware({
  initialEntries: buildDefaultDeferredToolEntries(),
});
// Wave A3.2 — resurrect tool-rules end-to-end. The default
// SkillRulesProvider is a fresh per-pipeline instance; callers
// register rules per-session via `addRulesFromSkill`. With no
// registrations the middleware stays a no-op (same observable
// behaviour as the old NO_RULES_PROVIDER), so the wiring is
// backward-compatible.
const defaultSkillRulesProviderInstance = new SkillRulesProvider();

// V9 T10.P0.4 — Trifecta Guard middleware. Closure of the agentic-browser
// P0 security gate: ANY tool call simultaneously satisfying Willison's
// lethal trifecta (untrusted page input + private data access + external
// communication capability) requires human approval. Default approval
// handler conservatively DENIES until the runtime injects a real
// ApprovalQueue handler — this fail-closed default matches QB #6.
const defaultTrifectaContextProvider = (
  ctx: import("./types.js").MiddlewareContext,
): TrifectaContext | null => {
  const tool = (ctx as unknown as { toolName?: unknown }).toolName;
  if (typeof tool !== "string" || tool.length === 0) return null;
  const args = (ctx as unknown as { toolArgs?: Readonly<Record<string, unknown>> }).toolArgs;
  return {
    toolName: tool,
    ...(args ? { args } : {}),
    initiatedFromUntrustedSource:
      (ctx as unknown as { initiatedFromUntrustedSource?: boolean })
        .initiatedFromUntrustedSource === true,
    sessionHasPrivateData:
      (ctx as unknown as { sessionHasPrivateData?: boolean }).sessionHasPrivateData === true,
  };
};
const defaultDenyApprovalHandler = async (): Promise<"approve" | "deny"> => "deny";

// ── Verifier engine (zombie-wire for src/middleware/verifier.ts) ──
//
// Round 63 designed `createVerifierMiddleware` as a thin wrapper around a
// `VerifierEngine` singleton constructed elsewhere. Until this wire the
// middleware had ZERO production registrations — every call to
// `pipeline.processAfter` skipped the post-response verifier path entirely.
//
// Default engine = ALWAYS-BYPASSED. The middleware's after() hook checks
// `verdict.bypassed` first; when true it returns the result unchanged
// (no annotation, no metadata, no success mutation). This matches QB#3:
// no silent success — the engine is honest that it did nothing, and a
// real engine can be slotted in via `createPipelineWithInstances({
// verifierEngine: realEngine })` without re-registering the layer.
//
// The bypassed default also means:
//   - Tests that don't care about verification see the pre-wire behavior
//     verbatim (no annotation creeping in).
//   - Pipeline observability sees the layer exist (`getLayer("verifier")`
//     returns it) so monitoring can confirm the wire is live even when
//     no engine has been installed yet.
//   - When the runtime constructs a real VerifierEngine (via
//     `createVerifierEngine` in src/verification/verifier-engine.ts), the
//     caller swaps in a real instance using the `createPipelineWithInstances`
//     overload below.
const NOOP_VERIFIER_VERDICT: AggregateVerdict = Object.freeze({
  verdict: "pass" as const,
  score: 1,
  perStrategy: [],
  bypassed: true,
  totalDurationMs: 0,
});
const NOOP_VERIFIER_ACTION: VerifierAction = Object.freeze({ kind: "noop" as const });

class BypassedVerifierEngine implements VerifierEngine {
  shouldVerify(_artifact: VerificationArtifact): boolean {
    return false;
  }
  async judge(_artifact: VerificationArtifact): Promise<AggregateVerdict> {
    return NOOP_VERIFIER_VERDICT;
  }
  decide(_verdict: AggregateVerdict): VerifierAction {
    return NOOP_VERIFIER_ACTION;
  }
}

const defaultVerifierEngine: VerifierEngine = new BypassedVerifierEngine();

// ── Multiset Loop Detection Adapter ──────────────────────────
//
// Audit finding #4 — zombie module wire. MultisetLoopDetector ports
// deer-flow's three-axis detector and lives at src/middleware/loop-detection.ts
// alongside the legacy LoopDetector. Until this adapter, it had ZERO
// production callers.
//
// Decision: AUGMENT (chain), not REPLACE.
//   - The legacy LoopDetector ("LoopDetection" layer at order 24.5) keeps
//     its existing surface untouched (backward-compatibility for anything
//     watching for its specific nudge text).
//   - This adapter wires the multiset detector immediately AFTER at order
//     24.55. It fires ONLY when status is "warn" or "hard-stop", appending
//     a distinct, clearly-labeled nudge to `result.followUp`.
//   - APIs differ ({record + buildNudge} vs {observe}). The adapter
//     translates the AgentResult into a `ToolCall` shape, calls observe,
//     and converts non-"ok" statuses into a system_reminder block.
//
// Conservatism (per task constraint — DO NOT make the pipeline more
// aggressive about looping):
//   - Multiset defaults (warn@30, hard-stop@50, hashRepeatWarn@3,
//     hashRepeatHardStop@5) come straight from deer-flow's published
//     thresholds — a generous bar that catches genuine loops, not
//     short-term repeats the legacy detector already handles.
//   - Status "ok" → adapter is a no-op (returns result unchanged).
//   - Status "warn" / "hard-stop" → APPEND to existing followUp (preserving
//     any prior legacy or DoomLoop message), never replace.
//   - Per-hash and per-tool warns fire AT MOST ONCE per session (the
//     detector itself tracks `warnedHashes` / `warnedTools` to silence
//     spam).
function buildMultisetArgs(result: AgentResult): Record<string, unknown> {
  // Mirror the shape used by the legacy adapter so the args surface is
  // consistent across both detectors. AgentResult is a coarse view —
  // pendingToolInput is not yet threaded through, so we use what's
  // available without inventing fields.
  const args: Record<string, unknown> = {};
  if (result.filePath) args["path"] = result.filePath;
  if (result.content) args["content"] = result.content.slice(0, 500);
  return args;
}

function buildMultisetNudge(observe: MultisetObserveResult, toolName: string): string | null {
  if (observe.status === "ok") return null;
  const severity = observe.status === "hard-stop" ? "STOP" : "warning";
  return [
    "<system_reminder>",
    `Loop detector (multiset) raised a ${severity}: ${observe.reason ?? "repetition threshold crossed"}.`,
    `Tool: ${toolName}. The current trajectory is not making progress —`,
    "step back, reconsider, and try a fundamentally different strategy.",
    "</system_reminder>",
  ].join("\n");
}

/**
 * Wire a {@link MultisetLoopDetector} into the middleware pipeline. Sits
 * at order 24.55 — immediately after the legacy LoopDetection (24.5) so
 * its append-only nudge concatenates onto any legacy / DoomLoop message
 * rather than replacing it.
 *
 * The adapter is intentionally side-effect-only: it mutates nothing on
 * `result` other than `followUp` (and only on detection). For "ok"
 * outcomes — by far the common case — it returns the input result
 * unchanged.
 *
 * Local to pipeline.ts (constraint: DO NOT modify loop-detection.ts).
 */
function createMultisetLoopDetectionMiddleware(instance: MultisetLoopDetector): Middleware {
  return {
    name: "MultisetLoopDetection",
    order: 24.55,
    after(ctx: MiddlewareContext, result: AgentResult): AgentResult {
      if (!result.toolName) return result;

      const call: MultisetToolCall = {
        name: result.toolName,
        args: buildMultisetArgs(result),
      };
      const observe = instance.observe(call, ctx.sessionId);
      const nudge = buildMultisetNudge(observe, result.toolName);
      if (!nudge) return result;

      // APPEND, never replace — preserves legacy LoopDetection / DoomLoop
      // follow-ups (backward-compatibility for any consumer watching for
      // those specific texts).
      return {
        ...result,
        followUp: result.followUp ? `${result.followUp}\n\n${nudge}` : nudge,
      };
    },
  };
}

// ── Pipeline Definition (31 layers in order, 6 Lane 2 additions) ─

const PIPELINE: readonly Middleware[] = [
  createSecretRedactorMiddleware(), // 0.5. Secret redaction (Warp-parity). Before: opt-in user-input scrub (WOTANN_REDACT_USER_INPUT=1). After: ALWAYS scrubs result.content so persisted memory + channel sinks never carry raw bearer / sk- / ghp_ tokens.
  createToolPairValidatorMiddleware(defaultToolPairValidatorInstance), // 0. Tool use/result pair validation
  intentGateMiddleware, // 1. Intent analysis
  threadDataMiddleware, // 2. Thread isolation
  uploadsMiddleware, // 3. File uploads
  fileTypeGateMiddleware, // 3.5. Magika file-type classifier + trust boundary
  createDanglingToolCallMiddleware(defaultDanglingToolCallInstance), // 3.7. Lane 2: repair dangling tool_use
  sandboxMiddleware, // 4. Sandbox env
  createSandboxAuditMiddleware(defaultSandboxAuditInstance, {
    ...(getDefaultAuditTrail() ? { auditTrail: getDefaultAuditTrail()! } : {}),
  }), // 4.7. Lane 2: sandbox command audit + GA-05 mirror to SQLite trail
  guardrailMiddleware, // 5. Pre-execution auth (keyword heuristic — existing)
  createGuardrailProviderMiddleware(defaultGuardrailProviderInstance), // 5.5. Lane 2: pluggable provider
  createTrifectaGuardMiddleware({
    approvalHandler: defaultDenyApprovalHandler,
    contextProvider: defaultTrifectaContextProvider,
    strictMode: false,
  }), // 5.7. V9 T10.P0.4: Trifecta Guard (untrusted-input + private-data + external-comm = approval-required)
  toolErrorMiddleware, // 6. Error standardization
  createOutputTruncationMiddleware(defaultOutputTruncationInstance), // 6.5. Output truncation
  createToolResultSummarizerMiddleware(), // 6.6. Tool Result Summarizer (no-op without activeModelResolver — runtime injects via createPipelineWithInstances)
  createLLMErrorHandlingMiddleware(defaultLLMErrorHandlingInstance), // 6.7. Lane 2: canonical provider errors
  summarizationMiddleware, // 7. Token management
  memoryMiddleware, // 8. Memory extraction
  clarificationMiddleware, // 10. User clarification (S5-4: 9 SubagentLimit deleted as dead code)
  cacheMiddleware, // 11. Cache tracking
  autonomyMiddleware, // 12. Risk classification
  fileTrackMiddleware, // 14. File tracking (S5-4: 13 LSP deleted as dead code)
  createDeferredToolFilterMiddleware(defaultDeferredToolFilterInstance), // 14.5. Lane 2: hide deferred tool schemas
  forcedVerificationMiddleware, // 15. Auto-verify writes
  frustrationMiddleware, // 16. Frustration detection
  createPreCompletionMiddleware(defaultChecklistInstance), // 17. Pre-completion gate
  createTitleMiddleware(defaultTitleInstance), // 17.5. Lane 2: auto-title after first exchange
  createSystemNotificationsMiddleware(defaultNotificationTracker), // 18. System notifications
  // ── TerminalBench Accuracy Optimizations ──────────────────
  createNonInteractiveMiddleware(defaultNonInteractiveInstance), // 19. Non-interactive mode
  createPlanEnforcementMiddleware(defaultPlanEnforcementInstance), // 20. Mandatory planning gate
  createVerificationEnforcementMiddleware(defaultVerificationInstance), // 21. Verification enforcement
  createAutoInstallMiddleware(defaultAutoInstallInstance), // 22. Auto-install missing deps
  createStaleDetectionMiddleware(defaultStaleDetectionInstance), // 23. Stale-read detection
  createDoomLoopMiddleware(defaultDoomLoopInstance), // 24. Doom loop detection
  createLoopDetectionMiddleware(defaultLoopDetectorInstance), // 24.5. Loop detection (Crush port, per-session)
  createMultisetLoopDetectionMiddleware(defaultMultisetLoopDetectorInstance), // 24.55. Loop detection (deer-flow multiset port — augments 24.5, append-only nudge)
  // Round 29 + Wave A3.2 — tool-flow-gate wired to a real
  // SkillRulesProvider. Until callers register rules per-session
  // via `addRulesFromSkill`, the provider returns [] for every
  // session and the layer behaves as a no-op. Once a skill or
  // recipe with `tool_rules` is loaded, the runtime threads its
  // rules into the provider for the active session and the gate
  // surfaces violation diagnostics in `result.followUp`.
  createToolFlowGateMiddleware({
    rulesProvider: defaultSkillRulesProviderInstance.asProvider(),
  }), // 24.7. Tool-flow rule gate
  // ── Round 30 — open-swe ports (inserted just before SelfReflection
  // so the existing "SelfReflection remains last" invariant holds).
  // SanitizeToolInputs (order 5.8) is a no-op unless the ctx carries
  // pendingToolName / pendingToolInput. ModelCallLimit (order 24.8)
  // sits after every loop / doom detector. Both before-hooks run in
  // array order; the declared `order` constants remain accurate
  // documentation of intended logical position. ──
  createSanitizeToolInputsMiddleware(defaultSanitizeToolInputsInstance), // 5.8 Sanitize tool inputs
  createModelCallLimitMiddleware(defaultModelCallLimitInstance), // 24.8 Model call limit
  selfReflectionMiddleware, // 25. Self-reflection (post-response validation)
  // 26.5 Verifier engine wire (zombie-wire — src/middleware/verifier.ts).
  // Sits AFTER SelfReflection (25) so the cheap regex pre-pass runs first.
  // The `after()` hook is no-op when the engine returns `bypassed:true`,
  // which the default BypassedVerifierEngine always does. Callers swap in
  // a real VerifierEngine via createPipelineWithInstances.
  createVerifierMiddleware({ engine: defaultVerifierEngine }),
];

// ── Pipeline Executor ───────────────────────────────────────

export class MiddlewarePipeline {
  private readonly layers: readonly Middleware[];

  constructor(layers?: readonly Middleware[]) {
    this.layers = layers ?? PIPELINE;
  }

  /** Number of middleware layers in this pipeline. */
  getLayerCount(): number {
    return this.layers.length;
  }

  /**
   * Run all before hooks in forward order (1→24).
   */
  async processBefore(ctx: MiddlewareContext): Promise<MiddlewareContext> {
    let current = ctx;
    for (const layer of this.layers) {
      if (layer.before) {
        current = await layer.before(current);
      }
    }
    return current;
  }

  /**
   * Run all after hooks in reverse order (24→1).
   */
  async processAfter(ctx: MiddlewareContext, result: AgentResult): Promise<AgentResult> {
    let current = result;
    for (let i = this.layers.length - 1; i >= 0; i--) {
      const layer = this.layers[i]!;
      if (layer.after) {
        current = await layer.after(ctx, current);
      }
    }
    return current;
  }

  /**
   * Get the ordered list of middleware names.
   */
  getLayerNames(): readonly string[] {
    return this.layers.map((l) => l.name);
  }

  /**
   * Get a specific layer by name.
   */
  getLayer(name: string): Middleware | undefined {
    return this.layers.find((l) => l.name === name);
  }
}

/**
 * Create the default 24-layer pipeline.
 *
 * `opts.activeModelResolver` (optional): when provided, the default
 * pipeline is rebuilt with a fresh verifier middleware that threads
 * the modelId onto every artifact. Closes the small-model amplifier
 * sampling-bump wire end-to-end. When omitted (current behaviour),
 * the static PIPELINE constant is reused — zero allocation, zero
 * behaviour change.
 */
export function createDefaultPipeline(opts?: {
  readonly activeModelResolver?: (
    ctx: MiddlewareContext,
    result: AgentResult,
  ) => string | undefined;
}): MiddlewarePipeline {
  if (opts?.activeModelResolver === undefined) {
    return new MiddlewarePipeline();
  }
  // Rebuild the layer array with a fresh verifier middleware carrying
  // the resolver. Every OTHER layer reuses its singleton — only the
  // verifier needs a per-resolver instance because the engine.judge
  // call reads modelId off the artifact.
  const resolver = opts.activeModelResolver;
  const layers: readonly Middleware[] = PIPELINE.map((m) => {
    if (m.name === "verifier") {
      return createVerifierMiddleware({
        engine: defaultVerifierEngine,
        activeModelResolver: resolver,
      });
    }
    if (m.name === "tool-result-summarizer") {
      // Rebuild with the resolver so the small-model amplifier fires.
      // The default constructor passes a no-op (no resolver = passthrough).
      return createToolResultSummarizerMiddleware(undefined, { activeModelResolver: resolver });
    }
    return m;
  });
  return new MiddlewarePipeline(layers);
}

/**
 * Create a pipeline with custom checklist and notification tracker instances.
 * Useful for testing or when the runtime needs direct access to the instances.
 *
 * `opts.verifierEngine` (optional) — inject a real VerifierEngine to make
 * the verifier layer fire. When omitted, the layer registers with the
 * bypassed default and is a no-op (matches the module-default pipeline).
 */
export function createPipelineWithInstances(
  checklist: PreCompletionChecklistMiddleware,
  notificationTracker: SystemNotificationTracker,
  opts?: {
    readonly verifierEngine?: VerifierEngine;
    /**
     * Resolver for the active model id on each turn. Plumbed into the
     * verifier middleware so the small-model amplifier sampling bump
     * (verifier-engine 2dc4dae) fires in the live runtime. When omitted,
     * the verifier still works but treats every turn as "unknown model"
     * for sampling purposes.
     */
    readonly activeModelResolver?: (
      ctx: MiddlewareContext,
      result: AgentResult,
    ) => string | undefined;
  },
): {
  readonly pipeline: MiddlewarePipeline;
  readonly checklist: PreCompletionChecklistMiddleware;
  readonly notificationTracker: SystemNotificationTracker;
  readonly nonInteractive: NonInteractiveMiddleware;
  readonly planEnforcement: PlanEnforcementMiddleware;
  readonly verificationEnforcement: VerificationEnforcementMiddleware;
  readonly autoInstall: AutoInstallMiddleware;
  readonly staleDetection: StaleDetectionMiddleware;
  readonly doomLoop: DoomLoopMiddleware;
  readonly loopDetector: LoopDetector;
  readonly multisetLoopDetector: MultisetLoopDetector;
  readonly outputTruncation: OutputTruncationMiddleware;
  readonly toolPairValidator: ToolPairValidatorMiddleware;
  readonly guardrailProvider: GuardrailProviderMiddleware;
  readonly danglingToolCall: DanglingToolCallMiddleware;
  readonly llmErrorHandling: LLMErrorHandlingMiddleware;
  readonly sandboxAudit: SandboxAuditMiddleware;
  readonly title: TitleMiddleware;
  readonly deferredToolFilter: DeferredToolFilterMiddleware;
  readonly skillRulesProvider: SkillRulesProvider;
  readonly verifierEngine: VerifierEngine;
} {
  const nonInteractive = new NonInteractiveMiddleware();
  const planEnforcement = new PlanEnforcementMiddleware();
  const verificationEnforcement = new VerificationEnforcementMiddleware(checklist);
  const autoInstall = new AutoInstallMiddleware();
  const staleDetection = new StaleDetectionMiddleware();
  const doomLoop = new DoomLoopMiddleware();
  const loopDetector = new LoopDetector();
  const multisetLoopDetector = new MultisetLoopDetector();
  const outputTruncation = new OutputTruncationMiddleware();
  const toolPairValidator = new ToolPairValidatorMiddleware();
  const guardrailProvider = new GuardrailProviderMiddleware(new AllowlistProvider({}));
  const danglingToolCall = new DanglingToolCallMiddleware();
  const llmErrorHandling = new LLMErrorHandlingMiddleware();
  const sandboxAudit = new SandboxAuditMiddleware();
  const title = new TitleMiddleware();
  const deferredToolFilter = new DeferredToolFilterMiddleware({
    initialEntries: buildDefaultDeferredToolEntries(),
  });
  const skillRulesProvider = new SkillRulesProvider();
  // Use the caller-supplied engine when present; otherwise fall back to
  // the always-bypassed default. This lets tests inject a real engine
  // (or a mock that returns concrete verdicts) without re-registering
  // the layer.
  const verifierEngine: VerifierEngine = opts?.verifierEngine ?? new BypassedVerifierEngine();

  const layers: readonly Middleware[] = [
    createSecretRedactorMiddleware(),
    createToolPairValidatorMiddleware(toolPairValidator),
    intentGateMiddleware,
    threadDataMiddleware,
    uploadsMiddleware,
    fileTypeGateMiddleware,
    createDanglingToolCallMiddleware(danglingToolCall),
    sandboxMiddleware,
    createSandboxAuditMiddleware(sandboxAudit, {
      ...(getDefaultAuditTrail() ? { auditTrail: getDefaultAuditTrail()! } : {}),
    }),
    guardrailMiddleware,
    createGuardrailProviderMiddleware(guardrailProvider),
    toolErrorMiddleware,
    createOutputTruncationMiddleware(outputTruncation),
    createToolResultSummarizerMiddleware(
      undefined,
      opts?.activeModelResolver ? { activeModelResolver: opts.activeModelResolver } : undefined,
    ),
    createLLMErrorHandlingMiddleware(llmErrorHandling),
    summarizationMiddleware,
    memoryMiddleware,
    clarificationMiddleware,
    cacheMiddleware,
    autonomyMiddleware,
    fileTrackMiddleware,
    createDeferredToolFilterMiddleware(deferredToolFilter),
    forcedVerificationMiddleware,
    frustrationMiddleware,
    createPreCompletionMiddleware(checklist),
    createTitleMiddleware(title),
    createSystemNotificationsMiddleware(notificationTracker),
    createNonInteractiveMiddleware(nonInteractive),
    createPlanEnforcementMiddleware(planEnforcement),
    createVerificationEnforcementMiddleware(verificationEnforcement),
    createAutoInstallMiddleware(autoInstall),
    createStaleDetectionMiddleware(staleDetection),
    createDoomLoopMiddleware(doomLoop),
    createLoopDetectionMiddleware(loopDetector),
    createMultisetLoopDetectionMiddleware(multisetLoopDetector),
    createToolFlowGateMiddleware({
      rulesProvider: skillRulesProvider.asProvider(),
    }),
    selfReflectionMiddleware,
    // Verifier wire (mirror of the module-default pipeline order).
    // Threading activeModelResolver enables the small-model amplifier
    // sampling bump (verifier-engine 2dc4dae) — a 4B local Gemma gets
    // verified on every turn at the same config rate that gives
    // claude-opus 30% sampling.
    createVerifierMiddleware({
      engine: verifierEngine,
      ...(opts?.activeModelResolver ? { activeModelResolver: opts.activeModelResolver } : {}),
    }),
  ];
  return {
    pipeline: new MiddlewarePipeline(layers),
    checklist,
    notificationTracker,
    nonInteractive,
    planEnforcement,
    verificationEnforcement,
    autoInstall,
    staleDetection,
    doomLoop,
    loopDetector,
    multisetLoopDetector,
    outputTruncation,
    toolPairValidator,
    guardrailProvider,
    danglingToolCall,
    llmErrorHandling,
    sandboxAudit,
    title,
    deferredToolFilter,
    skillRulesProvider,
    verifierEngine,
  };
}

/**
 * Get the default shared PreCompletionChecklistMiddleware instance.
 */
export function getDefaultChecklist(): PreCompletionChecklistMiddleware {
  return defaultChecklistInstance;
}

/**
 * Get the default shared SystemNotificationTracker instance.
 */
export function getDefaultNotificationTracker(): SystemNotificationTracker {
  return defaultNotificationTracker;
}

/**
 * Get the default shared NonInteractiveMiddleware instance.
 */
export function getDefaultNonInteractive(): NonInteractiveMiddleware {
  return defaultNonInteractiveInstance;
}

/**
 * Get the default shared PlanEnforcementMiddleware instance.
 */
export function getDefaultPlanEnforcement(): PlanEnforcementMiddleware {
  return defaultPlanEnforcementInstance;
}

/**
 * Get the default shared VerificationEnforcementMiddleware instance.
 */
export function getDefaultVerificationEnforcement(): VerificationEnforcementMiddleware {
  return defaultVerificationInstance;
}

/**
 * Get the default shared AutoInstallMiddleware instance.
 */
export function getDefaultAutoInstall(): AutoInstallMiddleware {
  return defaultAutoInstallInstance;
}

/**
 * Get the default shared StaleDetectionMiddleware instance.
 */
export function getDefaultStaleDetection(): StaleDetectionMiddleware {
  return defaultStaleDetectionInstance;
}

/**
 * Get the default shared DoomLoopMiddleware instance.
 */
export function getDefaultDoomLoop(): DoomLoopMiddleware {
  return defaultDoomLoopInstance;
}

/**
 * Get the default shared LoopDetector instance (Crush port, per-session).
 */
export function getDefaultLoopDetector(): LoopDetector {
  return defaultLoopDetectorInstance;
}

/**
 * Get the default shared MultisetLoopDetector instance (deer-flow port —
 * order-independent multiset + per-tool frequency cap + read_file
 * bucketing). Wired at pipeline order 24.55, immediately after the legacy
 * LoopDetector at 24.5. Audit finding #4 — zombie module resurrection.
 */
export function getDefaultMultisetLoopDetector(): MultisetLoopDetector {
  return defaultMultisetLoopDetectorInstance;
}

/**
 * Get the default shared OutputTruncationMiddleware instance.
 */
export function getDefaultOutputTruncation(): OutputTruncationMiddleware {
  return defaultOutputTruncationInstance;
}

/**
 * Get the default shared ToolPairValidatorMiddleware instance.
 */
export function getDefaultToolPairValidator(): ToolPairValidatorMiddleware {
  return defaultToolPairValidatorInstance;
}

// ── Lane 2 deer-flow port accessors ──────────────────────────

/** Get the default shared GuardrailProviderMiddleware instance (Lane 2). */
export function getDefaultGuardrailProvider(): GuardrailProviderMiddleware {
  return defaultGuardrailProviderInstance;
}

/** Get the default shared DanglingToolCallMiddleware instance (Lane 2). */
export function getDefaultDanglingToolCall(): DanglingToolCallMiddleware {
  return defaultDanglingToolCallInstance;
}

/** Get the default shared LLMErrorHandlingMiddleware instance (Lane 2). */
export function getDefaultLLMErrorHandling(): LLMErrorHandlingMiddleware {
  return defaultLLMErrorHandlingInstance;
}

/** Get the default shared SandboxAuditMiddleware instance (Lane 2). */
export function getDefaultSandboxAudit(): SandboxAuditMiddleware {
  return defaultSandboxAuditInstance;
}

/** Get the default shared TitleMiddleware instance (Lane 2). */
export function getDefaultTitle(): TitleMiddleware {
  return defaultTitleInstance;
}

/** Get the default shared DeferredToolFilterMiddleware instance (Lane 2). */
export function getDefaultDeferredToolFilter(): DeferredToolFilterMiddleware {
  return defaultDeferredToolFilterInstance;
}

/**
 * Get the default shared SkillRulesProvider instance (Wave A3.2).
 * Use this to register tool rules from skills, recipes, or any other
 * source so the tool-flow-gate middleware can enforce them.
 */
export function getDefaultSkillRulesProvider(): SkillRulesProvider {
  return defaultSkillRulesProviderInstance;
}

/**
 * Get the default shared (bypassed) VerifierEngine instance — the zombie-
 * wire backing for the verifier middleware (order 26.5). The default
 * engine returns `bypassed:true` on every artifact so the layer is a
 * no-op until a real engine is installed via
 * `createPipelineWithInstances({ verifierEngine })`.
 */
export function getDefaultVerifierEngine(): VerifierEngine {
  return defaultVerifierEngine;
}
