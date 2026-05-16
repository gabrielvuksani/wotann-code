/**
 * Autonomous Mode — a true "fire and forget" execution engine.
 *
 * ARCHITECTURE:
 * - Heartbeat watchdog: detects stale/stuck agent (no output for N seconds)
 * - Error recovery: on failure, captures error context, revises prompt, retries
 * - Provider fallback: on rate limit, automatically switches providers via AgentBridge
 * - DoomLoop detection: catches identical outputs AND repeating pattern sequences
 * - Mode cycling: enters/exits like plan mode or bypass mode (Ctrl+A toggle)
 * - Budget controls: max cycles, max time, max cost — hard cutoffs
 * - Pre/post cycle hooks: integrates with the hook engine for extensibility
 * - Context management: detects context pressure, auto-compacts when needed
 * - Self-verification: runs tests/typecheck/lint after each code-changing cycle
 * - Strategy escalation: progressively changes approach after failures
 * - Screen awareness: can use computer-use to verify visual outcomes
 * - Checkpoint saves: saves progress to disk so work survives crashes
 * - Intelligent first-strategy: analyzes task to pick optimal starting strategy
 * - Multi-model verification: uses a different model to review autonomous work
 * - Enhanced doom-loop: detects error repetition, file edit cycling, circular imports
 * - Shadow git: commits after each passing cycle for safe revert
 *
 * EXIT CONDITIONS (in priority order):
 * 1. All tests + typecheck pass → SUCCESS
 * 2. DoomLoop detected 3x → FAIL (loop)
 * 3. Cost budget exceeded → FAIL (cost)
 * 4. Time budget exceeded → FAIL (time)
 * 5. Max cycles reached → FAIL (cycles)
 * 6. Heartbeat timeout 3x → FAIL (stale)
 * 7. Unrecoverable error → FAIL (error)
 * 8. User cancellation → FAIL (cancelled)
 */

import {
  OracleWorkerPolicy,
  DEFAULT_CONFIG as DEFAULT_ORACLE_CONFIG,
  resolveOracleWorkerModels,
  type EscalationReason,
  type OracleConsultation,
  type OracleResponse,
} from "../autopilot/oracle-worker.js";
import {
  crystallizeSuccessHook,
  type CrystallizationHookResult,
} from "../runtime-hooks/dead-code-hooks.js";
import { scorePatch, type PatchDescriptor, type PatchScore } from "../intelligence/patch-scorer.js";
import {
  runAdversarialTests,
  type AdversarialContext,
  type AdversarialTestGenerator,
  type AdversarialRunResult,
} from "../intelligence/adversarial-test-generator.js";
import {
  voteOnPatches,
  type VoteResult,
  type VotingOptions,
  type VotingStrategy,
} from "../intelligence/multi-patch-voter.js";
// Zombie-wire: src/recipes/sop-crystallizer.ts has no production caller.
// We invoke it on the success completion path so a passing autopilot
// run promotes its tool-call sequence into an invokable SKILL.md under
// `<skillsDir>/<task-slug>.md`. Gated behind config.sopCrystallization
// so backward-compat callers see no behavior change unless they opt in.
import {
  crystallizeSop,
  type CrystallizeResult,
  type TrajectoryStep,
} from "../recipes/sop-crystallizer.js";
import {
  TrajectoryRecorder,
  saveTrajectory,
  type FrameKind,
} from "../autopilot/trajectory-recorder.js";
import {
  saveCheckpoint,
  checkpointFilename,
  CHECKPOINT_VERSION,
  type AutopilotCheckpoint,
} from "../autopilot/checkpoint.js";
import { PhasedExecutor, type PhasedExecutorState } from "./phased-executor.js";
import { GoalDriftDetector, type AgentAction, type DriftAssessment } from "./goal-drift.js";
import type { TodoProvider } from "./todo-provider.js";
// V9 T1.8: wire the previously-orphan SelfHealingPipeline into the
// cycle-failure path. Runtime owns the singleton (src/core/runtime.ts);
// AutonomousExecutor accepts it via config so error history accumulates
// across executions and graduated-recovery strategies fire on failure.
import { SelfHealingPipeline, type RecoveryResult } from "./self-healing-pipeline.js";
// GenericAgent zombie-wires (commit 41a7016 ports). All five primitives
// ship with passing unit tests but had ZERO production callers until this
// wire. Each is gated behind an opt-in config flag so existing callers
// see EXACTLY the previous behavior unless they explicitly opt in.
//
// - TurnCounter (src/loop/tool-description-reset.ts): periodic tool-schema
//   re-injection every N model calls. Counters tool-fatigue drift on long
//   sessions. Default OFF (toolDescriptionResetTurns undefined → no reset).
// - SOPCompletionGate (src/skills/sop-completion-gate.ts): enforces the
//   `update_working_checkpoint → complete_task → set_todo` closeout sequence
//   before a success can pass. Default OFF (enforceSOPCloseout: false).
// - renderSOPTemplate (src/skills/sop-template.ts): formats the trajectory
//   into the canonical 4-section SOP shape (Start/Choose/Execute/Finalize)
//   before crystallizeSop writes the SKILL.md. Default ON when
//   sopCrystallization.enabled is true (useSOPTemplate: true).
// - HistoryDeduper (src/skills/history-deduper.ts): blocks running the same
//   taskKey 3 times back-to-back. Default OFF (dedupeTaskHistory: false).
// - runTextgradRefinement (src/orchestration/textgrad-refinement.ts):
//   optional gradient-based refinement pass routed through the textgrad
//   helper instead of bare LLM modifications. Default OFF
//   (useTextgradRefinement: false).
import { TurnCounter } from "../loop/tool-description-reset.js";
import { SOPCompletionGate } from "../skills/sop-completion-gate.js";
import { renderSOPTemplate } from "../skills/sop-template.js";
import { HistoryDeduper } from "../skills/history-deduper.js";
import {
  runTextgradRefinement,
  type TextGradRefinementOpts,
  type TextGradRefinementSummary,
} from "./textgrad-refinement.js";
import type { TextGradOptimizeResult } from "../optimize/textgrad-optimizer.js";
import type { TaskInstance } from "../optimize/textgrad-types.js";
// Zombie-wire: src/orchestration/long-horizon-runner.ts (deer-flow-style
// parallel-fanout multi-phase orchestrator) had ZERO production callers.
// We wire it as an ALTERNATE cycle driver, gated behind
// `config.longHorizon`. When set, `executeLongHorizon()` is the entry
// point instead of the per-cycle loop in `execute()`. The two coexist:
// existing callers pass no `longHorizon` config and see the legacy path
// verbatim; opt-in callers get the long-horizon driver.
import {
  startRun as startLongHorizonRun,
  loadCheckpoint as loadLongHorizonCheckpoint,
  type LongHorizonController,
  type LongHorizonInput,
  type LongHorizonPhase,
  type RunCheckpoint as LongHorizonRunCheckpoint,
  type SubAgentFn,
  type SubAgentInput,
  type SubAgentResult,
} from "./long-horizon-runner.js";

export interface AutonomousConfig {
  readonly maxCycles: number;
  readonly maxTimeMs: number;
  readonly maxCostUsd: number;
  readonly runTests: boolean;
  readonly runTypecheck: boolean;
  readonly runLint: boolean;
  readonly commitOnSuccess: boolean;
  /** Heartbeat timeout: if no output for this long, consider the agent stale */
  readonly heartbeatTimeoutMs: number;
  /** Max consecutive heartbeat failures before aborting */
  readonly maxHeartbeatFailures: number;
  /** Strategy escalation: after N failures, change approach */
  readonly escalateAfterFailures: number;
  /** Context pressure threshold (0-1): auto-compact when context usage exceeds this */
  readonly contextPressureThreshold: number;
  /** Enable screen-based verification for visual tasks */
  readonly enableScreenVerification: boolean;
  /** Save checkpoints to disk for crash recovery */
  readonly enableCheckpoints: boolean;
  /** Checkpoint directory */
  readonly checkpointDir: string;
  /** Enable intelligent first-strategy selection based on task analysis */
  readonly enableIntelligentStrategy: boolean;
  /** Enable multi-model verification (different model reviews work) */
  readonly enableMultiModelVerification: boolean;
  /** Enable shadow git commits after each passing cycle */
  readonly enableShadowGit: boolean;
  /** Enhanced doom-loop detection with pattern matching */
  readonly enhancedDoomLoopDetection: boolean;
  /** Context pressure critical threshold — auto-force fresh-context above this */
  readonly contextPressureCritical: number;
  /** Enable self-troubleshooting: classify errors and attempt automatic fixes (merged from NeverStop) */
  readonly enableSelfTroubleshoot: boolean;
  /**
   * Provider whose oracle/worker model pair should be used for escalation
   * (S1-17). When omitted, defaults to Anthropic's Haiku↔Opus pair —
   * reasonable for Anthropic-bound sessions but fatal for Gemini/Ollama/etc.
   * Runtime passes the session's active provider here so escalation model
   * IDs match the provider we're actually querying.
   */
  readonly oracleProvider?: string;
  /**
   * P1-B7 goal-drift: run the GoalDriftDetector every N cycles to
   * catch the agent wandering off its todo.md. 0 disables entirely.
   * Default 5 — drift checks every 5 cycles balance signal vs cost.
   * The detector itself only fires when callers supply the `goalDrift`
   * hook on execute(), so leaving the hook unset is equivalent to
   * disabling — default sessions pay zero drift cost.
   */
  readonly goalDriftCheckEveryNCycles?: number;
  /**
   * V9 T1.8 — Optional SelfHealingPipeline injected by the runtime so
   * the graduated-recovery strategies (prompt-fix → code-rollback →
   * strategy-change → human-escalation) fire on cycle failures. When
   * absent, cycle errors fall back to the legacy selfTroubleshoot path
   * only. The pipeline accumulates error history across executions —
   * runtime passes its singleton instance so the history is coherent
   * across AutonomousExecutor calls, hooks, and slash commands that
   * share the same runtime.
   */
  readonly selfHealingPipeline?: SelfHealingPipeline;
  /**
   * SOP crystallization wire-up (zombie-port for src/recipes/sop-crystallizer.ts).
   *
   * When `enabled: true`, every SUCCESSFUL autopilot run (testsOk + typecheckOk
   * + lintOk, all configured gates passing) calls `crystallizeSop()` on the
   * recorded trajectory and writes the resulting SKILL.md to `skillsDir`.
   *
   * Default `enabled: false` — preserves the backward-compat contract that
   * callers who don't opt in see EXACTLY the previous behavior. Tests and
   * headless modes can keep the default; full-fat sessions opt in.
   *
   * `skillsDir` defaults to `<HOME>/.wotann/skills/auto-crystallized` so the
   * file lands beside the existing `~/.wotann/skills/auto/` tree used by
   * crystallizeSuccessHook (different schema, parallel directories).
   *
   * Crystallization failures NEVER fail the parent run — they are caught
   * and logged via console.warn. The `onSopCrystallize` callback (when
   * supplied) is called on EVERY success path so callers can observe
   * skipped/promoted/failed outcomes.
   */
  readonly sopCrystallization?: {
    readonly enabled: boolean;
    readonly skillsDir?: string;
  };
  /**
   * Voter strategy gate (zombie-wire for elo-tournament strategy on
   * multi-patch-voter.ts).
   *
   * - "auto" (default): when the multi-patch wire fires, auto-pick
   *   "elo-tournament" if candidate count >= 3 (Swiss-pairing pays off
   *   at 3+ contestants) and "single-score" otherwise.
   * - "elo-tournament": always run Elo when there are >= 2 candidates;
   *   single-candidate eligibility short-circuits to the lone patch.
   * - "single-score": preserve the original highest-composite pick.
   *
   * Backward-compat invariant: when neither `voterStrategy` is explicitly
   * passed NOR `getMultiPatchCandidates` callback supplied AND
   * WOTANN_MULTI_PATCH is unset, the voter wire never fires and the
   * old behavior is preserved verbatim.
   */
  readonly voterStrategy?: "auto" | "elo-tournament" | "single-score";
  /**
   * GenericAgent zombie-wire #1 (src/loop/tool-description-reset.ts).
   *
   * When set to a positive integer N, instantiates a per-run TurnCounter
   * with interval N. After every model call the counter increments;
   * when `shouldResetTools()` returns `true`, the executor invokes
   * `callbacks.onToolDescriptionReset` (if provided) so the caller can
   * clear its tool-description cache key, then `acknowledgeReset()` so
   * the same boundary doesn't fire twice.
   *
   * Default `undefined` — the counter is never instantiated and existing
   * callers see no behavior change. Set to 10 to match the GenericAgent
   * upstream constant.
   */
  readonly toolDescriptionResetTurns?: number;
  /**
   * GenericAgent zombie-wire #2 (src/skills/sop-completion-gate.ts).
   *
   * When `true`, instantiates a per-run SOPCompletionGate. Before the
   * autonomous loop marks a success as final, the executor checks
   * `gate.isComplete()`. If false, it emits a "verification: SOP
   * closeout missing" follow-up via `callbacks.onSOPCloseoutMissing`
   * (when supplied) asking the model to call
   * `update_working_checkpoint → complete_task → set_todo`. The closeout
   * loop then advances to the next cycle WITHOUT exiting the run,
   * so the model has a chance to satisfy the gate. Once the gate is
   * complete the success exit proceeds normally.
   *
   * Default `false` — opt-in to avoid breaking existing tests that
   * don't drive the gate. Callers MUST supply `callbacks.recordSOPStep`
   * for the gate to make progress; otherwise the run will loop on
   * "closeout missing" until maxCycles exhausts.
   */
  readonly enforceSOPCloseout?: boolean;
  /**
   * GenericAgent zombie-wire #3 (src/skills/sop-template.ts).
   *
   * When `true` AND `sopCrystallization.enabled` is also `true`, the
   * default trajectory passed to `crystallizeSop()` is first formatted
   * through `renderSOPTemplate()` so the crystallized .md has the
   * canonical 4-section structure (`Start`/`Choose`/`Execute`/`Finalize`).
   * The formatted markdown is folded into the `taskSummary` field so
   * downstream consumers (recipe loader, skill dispatch) see the SOP
   * shape immediately.
   *
   * Default `true` (effective only when `sopCrystallization.enabled`).
   * Set to `false` to preserve the pre-wire trajectory format.
   */
  readonly useSOPTemplate?: boolean;
  /**
   * GenericAgent zombie-wire #4 (src/skills/history-deduper.ts).
   *
   * When `true`, instantiates a per-run HistoryDeduper. Before kicking
   * off the run, the executor calls `deduper.hasRecentDuplicate(taskKey, 3)`.
   * If `true`, the executor emits a warning via
   * `callbacks.onTaskHistoryDuplicate` (when supplied). The caller can
   * abort by setting `callbacks.onTaskHistoryDuplicate` to return
   * `"abort"` (sync); otherwise the run proceeds. On success the
   * executor calls `deduper.record(taskKey)` to prevent the next call
   * from also tripping the gate.
   *
   * `taskKey` defaults to the original `task` argument. Override via
   * `callbacks.getDedupeTaskKey` for richer keying (e.g. hash of the
   * normalized task description).
   *
   * Default `false` — opt-in to avoid changing existing-test semantics.
   */
  readonly dedupeTaskHistory?: boolean;
  /**
   * GenericAgent zombie-wire #5 (src/orchestration/textgrad-refinement.ts).
   *
   * When `true`, the executor routes the autonomous-loop's "refine"
   * pass through `runTextgradRefinement()` instead of the bare
   * LLM-modification path. The caller MUST supply
   * `callbacks.getTextgradRefinementOpts` to provide the critic LLM,
   * evaluator, modifier, and training set; without that hook the wire
   * is a no-op.
   *
   * Default `false` — opt-in. The refinement runs ONCE per successful
   * run, after the success gates pass but before the success exit, so
   * the final solution can be polished without breaking the existing
   * cycle/verifier contract.
   */
  readonly useTextgradRefinement?: boolean;
  /**
   * Long-horizon driver wire (zombie-wire for
   * src/orchestration/long-horizon-runner.ts).
   *
   * When set, `runLongHorizon()` exposes deer-flow's fan-out-per-phase
   * orchestration as an ALTERNATE cycle driver. The per-phase
   * `subAgentCount` sub-agents run in parallel; after every phase the
   * runner atomically checkpoints state to
   * `~/.wotann/long-horizon-checkpoints/<runId>.json` so a crash / pause
   * can be resumed from the last completed phase.
   *
   * `enabled: false` (default) — the long-horizon entry point is
   * available but inert; callers fall back to the standard cycle loop.
   * `enabled: true` — calling `runLongHorizon()` invokes the long-
   * horizon runner directly. The legacy `execute()` path is untouched
   * either way; both can coexist in a session.
   *
   * Honest stub: when `subAgent` is omitted the runner uses its echo
   * fixture (per QB #6). Callers wanting real LLM work supply a real
   * sub-agent function.
   */
  readonly longHorizon?: {
    readonly enabled: boolean;
  };
}

export interface AutonomousCycleResult {
  readonly cycle: number;
  readonly action: string;
  readonly output: string;
  readonly verificationOutput: string;
  readonly testsPass: boolean;
  readonly typecheckPass: boolean;
  readonly lintPass: boolean;
  readonly durationMs: number;
  readonly strategy: string;
  readonly heartbeatOk: boolean;
  readonly contextUsage: number;
  readonly contextIntervention?: string;
  readonly tokensUsed: number;
  readonly costUsd: number;
}

/** Progress event emitted after each execution cycle for background agent streaming. */
export interface AutonomousProgress {
  readonly cycle: number;
  readonly totalCycles: number;
  readonly percentage: number;
  readonly status: "executing" | "verifying" | "recovering" | "complete" | "failed";
  readonly lastAction: string;
  readonly strategy: string;
  readonly costSoFar: number;
  readonly elapsedMs: number;
}

export type ExitReason =
  | "tests-pass"
  | "max-cycles"
  | "max-time"
  | "max-cost"
  | "doom-loop"
  | "stale-agent"
  | "error"
  | "cancelled"
  | "circuit-breaker";

export interface AutonomousResult {
  readonly success: boolean;
  readonly totalCycles: number;
  readonly totalDurationMs: number;
  readonly totalCostUsd: number;
  readonly totalTokens: number;
  readonly exitReason: ExitReason;
  readonly cycles: readonly AutonomousCycleResult[];
  readonly strategy: string;
  readonly filesChanged: readonly string[];
}

/** Autonomous mode state for mode cycling */
export interface AutonomousModeState {
  readonly active: boolean;
  readonly task: string;
  readonly cycleCount: number;
  readonly startedAt: number;
  readonly costSoFar: number;
  readonly lastHeartbeat: number;
  readonly currentStrategy: string;
  readonly contextUsage: number;
  readonly paused: boolean;
}

const DEFAULT_CONFIG: AutonomousConfig = {
  maxCycles: 25,
  maxTimeMs: 60 * 60 * 1000, // 1 hour
  maxCostUsd: 10.0,
  runTests: true,
  runTypecheck: true,
  runLint: false,
  commitOnSuccess: false,
  heartbeatTimeoutMs: 120_000, // 2 minutes
  maxHeartbeatFailures: 3,
  escalateAfterFailures: 3,
  contextPressureThreshold: 0.75,
  enableScreenVerification: false,
  enableCheckpoints: true,
  checkpointDir: ".wotann/autonomous-checkpoints",
  enableIntelligentStrategy: true,
  enableMultiModelVerification: false,
  enableShadowGit: true,
  enhancedDoomLoopDetection: true,
  contextPressureCritical: 0.9,
  enableSelfTroubleshoot: false,
  goalDriftCheckEveryNCycles: 5,
  // Zombie wires: both default to "off-by-default opt-in".
  // - sopCrystallization: undefined => no SKILL.md write on success.
  // - voterStrategy: "auto" — but the voter wire itself is gated by the
  //   WOTANN_MULTI_PATCH env var AND a candidate provider; the auto-switch
  //   only fires inside that gated path, so unopted-in callers see no
  //   behavior change.
  voterStrategy: "auto",
  // GenericAgent zombie-wires: each opt-in. The defaults match
  // pre-wire behavior — no flag flipped means no behavior change.
  // - toolDescriptionResetTurns: undefined => TurnCounter never built.
  // - enforceSOPCloseout: false => gate built lazily, not enforced.
  // - useSOPTemplate: true => when sopCrystallization is also enabled,
  //   format the default trajectory through renderSOPTemplate. When
  //   sopCrystallization is undefined this flag is moot.
  // - dedupeTaskHistory: false => deduper not consulted, history not recorded.
  // - useTextgradRefinement: false => refinement helper never invoked.
  useSOPTemplate: true,
  enforceSOPCloseout: false,
  dedupeTaskHistory: false,
  useTextgradRefinement: false,
};

/**
 * Strategy escalation: each failure level tries a different approach.
 * Strategies are tried in order — if one fails repeatedly, escalate to next.
 */
const STRATEGIES = [
  "direct", // Try the task directly
  "decompose", // Break into smaller steps
  "research-first", // Search codebase before attempting
  "minimal-change", // Make smallest possible change
  "revert-and-retry", // Revert last change, try different approach
  "fresh-context", // Compact context and retry with clean slate
  "different-model", // Try a different model (via provider fallback)
  "ask-for-help", // Generate a detailed error report for human review
] as const;

export type Strategy = (typeof STRATEGIES)[number];

/** Circuit breaker state (from oh-my-openagent pattern) */
interface CircuitBreakerState {
  readonly consecutiveFailures: number;
  readonly maxConsecutiveFailures: number;
  readonly maxSubagentDepth: number;
  readonly maxDescendants: number;
  readonly currentDepth: number;
  readonly descendantCount: number;
  readonly tripped: boolean;
}

const DEFAULT_CIRCUIT_BREAKER: CircuitBreakerState = {
  consecutiveFailures: 0,
  maxConsecutiveFailures: 3,
  maxSubagentDepth: 3,
  maxDescendants: 10,
  currentDepth: 0,
  descendantCount: 0,
  tripped: false,
};

/**
 * Canonical per-cycle phases for AutonomousExecutor (P2 unification).
 * Each autonomous cycle walks these in strict order:
 *   plan     — select strategy, build prompt (oracle guidance, context guard)
 *   execute  — run the supplied executor callback
 *   verify   — run tests/typecheck/lint
 *   recover  — on failure, build recovery prompt for the next cycle
 *
 * These names are the contract that phase-aware tooling (phase-gate,
 * plateau detector, dual-persona reviewer, long-horizon orchestrator) can
 * consult to align their behaviour with what autonomous.ts is actually
 * doing. The executor owns the handlers; phased execution is a view over
 * the existing cycle machinery, not a replacement.
 */
export const AUTONOMOUS_CYCLE_PHASES = ["plan", "execute", "verify", "recover"] as const;
export type AutonomousCyclePhase = (typeof AUTONOMOUS_CYCLE_PHASES)[number];

/** Lightweight context threaded through AutonomousExecutor's PhasedExecutor view. */
interface AutonomousPhasedContext {
  readonly cycle: number;
  readonly strategy: Strategy;
}

export class AutonomousExecutor {
  private readonly config: AutonomousConfig;
  private modeState: AutonomousModeState | null = null;
  private cancelled = false;

  // Circuit breaker (from oh-my-openagent pattern)
  private circuitBreakerState: CircuitBreakerState = { ...DEFAULT_CIRCUIT_BREAKER };

  /** Optional progress callback for background agent streaming */
  private readonly onProgress?: (progress: AutonomousProgress) => void;

  /**
   * PhasedExecutor view over the per-cycle phases. Not used to drive the
   * actual cycle (the existing execute() loop stays in charge), but
   * exposes the canonical phase set + transition validation via
   * getPhasedState() so phase-aware tooling and UI can align with what
   * autonomous.ts is doing.
   */
  private readonly cyclePhaseExecutor: PhasedExecutor<
    AutonomousCyclePhase,
    AutonomousPhasedContext
  >;

  constructor(
    config?: Partial<AutonomousConfig>,
    onProgress?: (progress: AutonomousProgress) => void,
  ) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.onProgress = onProgress;
    this.cyclePhaseExecutor = new PhasedExecutor({
      phases: AUTONOMOUS_CYCLE_PHASES,
      handlers: {
        plan: async (ctx) => ctx,
        execute: async (ctx) => ctx,
        verify: async (ctx) => ctx,
        recover: async (ctx) => ctx,
      },
    });
  }

  /**
   * Expose the canonical per-cycle phase list + observable state from the
   * underlying PhasedExecutor. Part of the P2 unification — every phased
   * orchestrator exposes this accessor.
   */
  getPhasedState(): PhasedExecutorState<AutonomousCyclePhase> {
    return this.cyclePhaseExecutor.observableState();
  }

  /** Return the canonical per-cycle phase ordering. */
  getCyclePhases(): readonly AutonomousCyclePhase[] {
    return this.cyclePhaseExecutor.getPhases();
  }

  /** Enter autonomous mode (for mode cycling — Ctrl+A) */
  enterMode(task: string): AutonomousModeState {
    this.cancelled = false;
    this.resetCircuitBreaker();
    this.modeState = {
      active: true,
      task,
      cycleCount: 0,
      startedAt: Date.now(),
      costSoFar: 0,
      lastHeartbeat: Date.now(),
      currentStrategy: "direct",
      contextUsage: 0,
      paused: false,
    };
    return this.modeState;
  }

  /** Exit autonomous mode */
  exitMode(): AutonomousModeState | null {
    const state = this.modeState;
    this.modeState = null;
    this.cancelled = false;
    return state;
  }

  /**
   * Long-horizon alternate cycle driver (zombie-wire for
   * src/orchestration/long-horizon-runner.ts).
   *
   * Launches deer-flow's parallel-fanout multi-phase runner. Each phase
   * has N sub-agents that fan out simultaneously; the phase completes
   * when all sub-agents return (or fail).
   *
   * Gated behind `config.longHorizon.enabled` — when the flag is unset
   * or false, this method throws so callers can fail fast rather than
   * silently degrade. QB #6 honest stub.
   *
   * Returns the LongHorizonController so the caller can pause/resume/
   * cancel the run and await its final RunCheckpoint.
   *
   * QB #7 per-instance state: each call to runLongHorizon constructs
   * a fresh `LongHorizonInput` and the runner's own per-run state lives
   * on the returned controller — no shared mutable state between
   * concurrent calls.
   */
  runLongHorizon(args: {
    readonly runId: string;
    readonly phases: readonly LongHorizonPhase[];
    readonly subAgent?: SubAgentFn;
  }): LongHorizonController {
    if (!this.config.longHorizon?.enabled) {
      throw new Error("autonomous: runLongHorizon called without config.longHorizon.enabled=true");
    }
    if (typeof args.runId !== "string" || args.runId.length === 0) {
      throw new Error("autonomous: runLongHorizon requires a non-empty runId");
    }
    if (!Array.isArray(args.phases) || args.phases.length === 0) {
      throw new Error("autonomous: runLongHorizon requires at least one phase");
    }
    const input: LongHorizonInput = args.subAgent
      ? { runId: args.runId, phases: args.phases, subAgent: args.subAgent }
      : { runId: args.runId, phases: args.phases };
    return startLongHorizonRun(input);
  }

  /**
   * Resume a long-horizon run from its on-disk checkpoint. Returns the
   * checkpoint snapshot when present; `{ ok: false }` otherwise. Pure
   * read — does not restart the run; callers feed the snapshot back to
   * `runLongHorizon` with a phases array that skips already-completed
   * phases when they want to continue execution.
   *
   * Honest stub: a corrupt or missing checkpoint surfaces the underlying
   * `loadCheckpoint` error verbatim rather than silently returning a
   * default.
   */
  async loadLongHorizonCheckpoint(
    runId: string,
  ): Promise<{ ok: true; checkpoint: LongHorizonRunCheckpoint } | { ok: false; error: string }> {
    return loadLongHorizonCheckpoint(runId);
  }

  /**
   * Echo-fixture sub-agent (re-export for tests). Pure, deterministic,
   * no I/O — useful as a default for callers that want to exercise the
   * long-horizon driver without wiring a real LLM. Mirrors the runner's
   * internal default so wire-test assertions stay stable.
   */
  static buildEchoSubAgent(): SubAgentFn {
    return async (input: SubAgentInput): Promise<SubAgentResult> => ({
      ok: true,
      output: `[echo] phase=${input.phaseName} idx=${input.subAgentIndex} prompt=${input.prompt}`,
    });
  }

  /** Pause/resume autonomous mode */
  togglePause(): boolean {
    if (!this.modeState) return false;
    this.modeState = { ...this.modeState, paused: !this.modeState.paused };
    return this.modeState.paused;
  }

  /** Cancel the current autonomous execution */
  cancel(): void {
    this.cancelled = true;
  }

  // ── Circuit Breaker ──────────────────────────────────────

  /**
   * Check if the circuit breaker allows continued execution.
   * Returns true if execution can proceed, false if the breaker has tripped.
   */
  private checkCircuitBreaker(): boolean {
    if (this.circuitBreakerState.tripped) return false; // Already tripped

    if (
      this.circuitBreakerState.consecutiveFailures >=
      this.circuitBreakerState.maxConsecutiveFailures
    ) {
      this.circuitBreakerState = { ...this.circuitBreakerState, tripped: true };
      return false;
    }
    if (this.circuitBreakerState.currentDepth >= this.circuitBreakerState.maxSubagentDepth) {
      this.circuitBreakerState = { ...this.circuitBreakerState, tripped: true };
      return false;
    }
    if (this.circuitBreakerState.descendantCount >= this.circuitBreakerState.maxDescendants) {
      this.circuitBreakerState = { ...this.circuitBreakerState, tripped: true };
      return false;
    }
    return true;
  }

  /** Record a failure — increments the consecutive failure counter. */
  private recordCircuitFailure(): void {
    this.circuitBreakerState = {
      ...this.circuitBreakerState,
      consecutiveFailures: this.circuitBreakerState.consecutiveFailures + 1,
    };
  }

  /** Record a success — resets the consecutive failure counter. */
  private recordCircuitSuccess(): void {
    this.circuitBreakerState = {
      ...this.circuitBreakerState,
      consecutiveFailures: 0,
    };
  }

  /** Reset the circuit breaker to its initial state. */
  private resetCircuitBreaker(): void {
    this.circuitBreakerState = {
      ...this.circuitBreakerState,
      tripped: false,
      consecutiveFailures: 0,
      currentDepth: 0,
      descendantCount: 0,
    };
  }

  /** Increment subagent depth (call when spawning a child agent). */
  incrementDepth(): void {
    this.circuitBreakerState = {
      ...this.circuitBreakerState,
      currentDepth: this.circuitBreakerState.currentDepth + 1,
      descendantCount: this.circuitBreakerState.descendantCount + 1,
    };
  }

  /** Decrement subagent depth (call when a child agent completes). */
  decrementDepth(): void {
    this.circuitBreakerState = {
      ...this.circuitBreakerState,
      currentDepth: Math.max(0, this.circuitBreakerState.currentDepth - 1),
    };
  }

  /** Check if the circuit breaker is currently tripped. */
  isCircuitBreakerTripped(): boolean {
    return this.circuitBreakerState.tripped;
  }

  /** Check if autonomous mode is active */
  isActive(): boolean {
    return this.modeState?.active ?? false;
  }

  /** Check if paused */
  isPaused(): boolean {
    return this.modeState?.paused ?? false;
  }

  /** Get current mode state */
  getState(): AutonomousModeState | null {
    return this.modeState;
  }

  /** Record a heartbeat (call this when the agent produces output) */
  heartbeat(): void {
    if (this.modeState) {
      this.modeState = { ...this.modeState, lastHeartbeat: Date.now() };
    }
  }

  /** Check if the agent is stale (no heartbeat for too long) */
  isStale(): boolean {
    if (!this.modeState) return false;
    return Date.now() - this.modeState.lastHeartbeat > this.config.heartbeatTimeoutMs;
  }

  /** Update context usage for pressure monitoring */
  updateContextUsage(usage: number): void {
    if (this.modeState) {
      this.modeState = { ...this.modeState, contextUsage: usage };
    }
  }

  /**
   * Run autonomously until the task is complete or budget is exhausted.
   * This is the main entry point for `wotann autonomous <prompt>`.
   *
   * INTELLIGENCE FEATURES:
   * - Pattern-based doom loop detection (not just exact match)
   * - Strategy escalation with 8 different approaches
   * - Context pressure monitoring with auto-compaction
   * - Checkpoint saves for crash recovery
   * - Intelligent error recovery with context injection
   */
  async execute(
    task: string,
    executor: (prompt: string) => Promise<{ output: string; costUsd: number; tokensUsed: number }>,
    verifier: () => Promise<{
      testsPass: boolean;
      typecheckPass: boolean;
      lintPass: boolean;
      output: string;
    }>,
    callbacks?: {
      onCycleStart?: (cycle: number, strategy: string) => void;
      onCycleEnd?: (result: AutonomousCycleResult) => void;
      onStrategyChange?: (from: string, to: string) => void;
      onContextPressure?: (usage: number) => Promise<void>;
      onCheckpoint?: (state: AutonomousModeState) => Promise<void>;
      onShadowGitCommit?: (cycle: number, message: string) => Promise<void>;
      onMultiModelVerify?: (output: string) => Promise<{ approved: boolean; feedback: string }>;
      /** Shell command runner for self-troubleshooting (merged from NeverStop) */
      runCommand?: (
        command: string,
      ) => Promise<{ stdout: string; stderr: string; exitCode: number }>;
      /**
       * Oracle consultation hook (D13). Called when the OracleWorkerPolicy
       * decides the worker should escalate to a stronger model for one step
       * of strategic guidance. The caller dispatches the consultation through
       * the runtime with the oracle model and returns the response so the
       * executor can inject it into the next worker prompt.
       */
      onOracleConsult?: (
        consultation: OracleConsultation,
        oracleModel: string,
      ) => Promise<OracleResponse>;
      /**
       * Crystallization input provider (Phase C wire-up).
       *
       * On success the executor calls crystallizeSuccessHook to turn the
       * run into an auto-skill file. The executor knows cycle count +
       * filesChanged but not the tool-call sequence or diff summary —
       * callers supply those via this hook. Returning `null` disables
       * crystallization for this run (e.g. dry-run, hostile prompt).
       */
      getCrystallizationContext?: () => Promise<{
        readonly toolCalls: readonly string[];
        readonly diffSummary: string;
        readonly title?: string;
        readonly score?: number;
      } | null>;
      /**
       * Result notification from crystallizeSuccessHook. Called on EVERY
       * success path — both when a skill was crystallized and when the
       * run was ineligible. Callers can surface a `crystallize_skipped`
       * UI event when `eligible: false`. This is the honest-stubs
       * contract: no silent no-op, the caller always hears back.
       */
      onCrystallize?: (result: CrystallizationHookResult) => void;
      /**
       * Phase-13 wires. Each is opt-in via env var so default runs
       * remain lightweight. Honest: all catch failure and warn rather
       * than silently swallowing.
       */
      getPatchForScoring?: () => Promise<{
        readonly patch: PatchDescriptor;
        readonly workDir: string;
        readonly threshold?: number;
      } | null>;
      onPatchScore?: (score: PatchScore, retryRequested: boolean) => void;
      getAdversarialContext?: () => Promise<{
        readonly context: AdversarialContext;
        readonly workDir: string;
        readonly testFilePath: string;
        readonly testCommand: readonly string[];
        readonly generator: AdversarialTestGenerator;
      } | null>;
      onAdversarialFindings?: (result: AdversarialRunResult) => void;
      getMultiPatchCandidates?: () => Promise<{
        readonly patches: readonly PatchDescriptor[];
        readonly workDir: string;
        readonly votingOptions?: VotingOptions;
      } | null>;
      onMultiPatchVote?: (result: VoteResult) => void;
      /**
       * SOP-crystallization observer (zombie-wire for sop-crystallizer.ts).
       *
       * Called on EVERY success path when `config.sopCrystallization.enabled`
       * is true — both for ok-promoted writes AND for skipped-by-threshold
       * outcomes. Honest stubs: no silent no-ops. Failures from crystallizeSop
       * surface as `{ ok: false, reason }` and DO NOT fail the parent run.
       *
       * When omitted, the crystallization still runs (writes the file) but
       * the result is logged via console.warn on errors only.
       */
      onSopCrystallize?: (result: CrystallizeResult) => void;
      /**
       * SOP trajectory provider (zombie-wire for sop-crystallizer.ts).
       *
       * If supplied, the executor calls this on success to obtain the
       * trajectory steps + taskSummary for the SKILL.md. When omitted,
       * the executor synthesizes a default trajectory from `cycles` —
       * each successful cycle becomes a "success" step with the cycle
       * action + strategy as the tool/args payload. The default is a
       * coarse approximation that nevertheless meets crystallizeSop's
       * shape contract; callers wanting a real tool-call trace override.
       */
      getSopTrajectory?: () => Promise<{
        readonly trajectory: readonly TrajectoryStep[];
        readonly taskSummary: string;
        readonly skillsDir?: string;
      } | null>;
      saveCheckpointPath?: string;
      trajectoryPath?: string;
      resumeCheckpoint?: AutopilotCheckpoint;
      /**
       * P1-B7 goal-drift wire-in (WOTANN quality bar #14 — real wiring).
       *
       * Callers opt into drift detection by supplying:
       *   - detector: the GoalDriftDetector instance (from runtime.getGoalDriftDetector())
       *   - provider: a TodoProvider (NullTodoProvider or createFsTodoProvider())
       *   - taskId: the stable id that scopes the todo.md lookup
       *
       * When all three are present AND `goalDriftCheckEveryNCycles > 0`,
       * every Nth cycle snapshots the last 5 actions, calls
       * `detector.checkActions(todos, actions)`, and — if drift is
       * detected — prepends a nudge to the next cycle's prompt.
       *
       * `onDrift` is a visibility hook (always called after each drift
       * check runs, drift or not) so callers can log/trace. When
       * `drift.drift === true` the nudge is ALSO appended to the
       * prompt whether or not `onDrift` is supplied.
       *
       * Leaving the whole block out is equivalent to disabling
       * drift detection for this run.
       */
      goalDrift?: {
        readonly detector: GoalDriftDetector;
        readonly provider: TodoProvider;
        readonly taskId: string;
        readonly onDrift?: (assessment: DriftAssessment, cycle: number) => void;
      };
      /**
       * GenericAgent zombie-wire #1 callback — TurnCounter reset hook.
       *
       * Called every time the TurnCounter signals a reset boundary
       * (configured via `config.toolDescriptionResetTurns`). The caller
       * should clear its tool-description cache key so the next model
       * call re-injects the schema. The executor automatically calls
       * `counter.acknowledgeReset()` after this hook returns (even on
       * thrown error) so the boundary doesn't re-fire next cycle.
       *
       * `turnCount` is the absolute turn number (>=1) on the boundary.
       * When omitted the wire is silent: counter still increments and
       * acknowledges, but no caller-visible effect.
       */
      onToolDescriptionReset?: (turnCount: number) => void | Promise<void>;
      /**
       * GenericAgent zombie-wire #2 callback — SOP closeout step recorder.
       *
       * When `config.enforceSOPCloseout` is true, the executor must know
       * which closeout steps the model has invoked. This callback is the
       * read-side: called every cycle after the model output is produced,
       * it returns the SOP step (if any) that the model called this turn.
       * Returning `null` means "no closeout step this turn".
       *
       * The executor passes the returned step to `gate.recordStep()` so
       * the gate's nextExpected() tracks model progress correctly.
       */
      recordSOPStep?: (
        cycle: number,
        output: string,
      ) => Promise<"update_working_checkpoint" | "complete_task" | "set_todo" | null>;
      /**
       * GenericAgent zombie-wire #2 callback — closeout-missing reporter.
       *
       * When the gate is incomplete on the success branch, the executor
       * invokes this callback with the next expected step so the caller
       * can prompt the model accordingly. The follow-up cycle's prompt
       * is built via `buildSOPCloseoutPrompt()` regardless of whether
       * this callback fires; the callback is for visibility/telemetry.
       */
      onSOPCloseoutMissing?: (
        nextExpected: "update_working_checkpoint" | "complete_task" | "set_todo",
        cycle: number,
      ) => void;
      /**
       * GenericAgent zombie-wire #4 callback — duplicate-task notifier.
       *
       * When `config.dedupeTaskHistory` is true and the deduper signals
       * that the same taskKey was recently run 3 times back-to-back, the
       * executor invokes this callback BEFORE entering the cycle loop.
       * Returning `"abort"` cancels the run with exitReason `"cancelled"`;
       * any other value (including `undefined`) lets the run proceed.
       *
       * `entries` is the recent history tail so callers can log the
       * dedupe context without re-reading the file themselves.
       */
      onTaskHistoryDuplicate?: (
        taskKey: string,
      ) => "abort" | "proceed" | void | Promise<"abort" | "proceed" | void>;
      /**
       * GenericAgent zombie-wire #4 callback — taskKey derivation.
       *
       * Overrides the default taskKey (the full task string). Use this
       * to normalize the key (e.g. lowercase, trim, hash) so trivially
       * different prompts dedupe consistently.
       */
      getDedupeTaskKey?: (task: string) => string;
      /**
       * GenericAgent zombie-wire #5 callback — textgrad refinement opts.
       *
       * When `config.useTextgradRefinement` is true and this callback
       * is supplied, the executor invokes `runTextgradRefinement()` once
       * per successful run, after success gates pass but before the
       * success exit. The callback returns the critic LLM, evaluator,
       * modifier, training set, and refinement options. Returning `null`
       * skips the refinement for this run.
       *
       * The refinement summary is forwarded via `onTextgradRefinement`.
       * Errors are caught and reported; they never regress a passing run.
       */
      getTextgradRefinementOpts?: (
        finalOutput: string,
        task: string,
      ) => Promise<{
        readonly originalSolution: string;
        readonly evaluator: (output: string, task: TaskInstance) => Promise<number>;
        readonly modifier: (prompt: string, task: TaskInstance) => Promise<string>;
        readonly opts: TextGradRefinementOpts;
      } | null>;
      /**
       * GenericAgent zombie-wire #5 callback — refinement result observer.
       *
       * Called with `{ ok: true, result, summary }` on success or
       * `{ ok: false, reason }` on error. Always called when the
       * refinement attempt fires (even if the underlying call threw)
       * so callers can observe "fired but failed" distinctly from
       * "never fired".
       */
      onTextgradRefinement?: (
        result:
          | {
              readonly ok: true;
              readonly result: TextGradOptimizeResult;
              readonly summary: TextGradRefinementSummary;
            }
          | { readonly ok: false; readonly reason: string },
      ) => void;
    },
  ): Promise<AutonomousResult> {
    this.enterMode(task);
    const startTime = Date.now();
    const cycles: AutonomousCycleResult[] = [];
    let totalCost = 0;
    let totalTokens = 0;
    let currentPrompt = task;
    let doomLoopCount = 0;
    let heartbeatFailures = 0;
    let consecutiveFailures = 0;
    const recentOutputs: string[] = [];
    const recentErrors: string[] = [];
    let currentStrategy: Strategy = this.config.enableIntelligentStrategy
      ? selectIntelligentFirstStrategy(task)
      : "direct";
    const filesChanged: string[] = [];

    // ── GenericAgent zombie-wires (per-run instances) ──
    // Each wire is constructed only when its opt-in flag is set, so the
    // default-config path pays no allocation cost. Per-run scoping means
    // two parallel `execute()` calls cannot share state — matches
    // WOTANN quality bar #7 (no module globals).
    const turnCounter: TurnCounter | null =
      typeof this.config.toolDescriptionResetTurns === "number" &&
      this.config.toolDescriptionResetTurns > 0
        ? new TurnCounter(this.config.toolDescriptionResetTurns)
        : null;
    const sopGate: SOPCompletionGate | null = this.config.enforceSOPCloseout
      ? new SOPCompletionGate()
      : null;
    const historyDeduper: HistoryDeduper | null = this.config.dedupeTaskHistory
      ? new HistoryDeduper()
      : null;

    // ── Wire #4 (history-deduper) pre-flight check ──
    // Consult the deduper BEFORE entering the cycle loop so the caller
    // can abort fast on a thrashing run. Wrapped in try/catch — a
    // corrupt history file must not crash the run; deduper falls back
    // to "no duplicate" (permissive). Honest stub: a real IO failure on
    // `hasRecentDuplicate` surfaces via console.warn rather than being
    // silently swallowed as "no dupe found".
    if (historyDeduper) {
      try {
        const taskKey = callbacks?.getDedupeTaskKey ? callbacks.getDedupeTaskKey(task) : task;
        if (historyDeduper.hasRecentDuplicate(taskKey, 3)) {
          if (callbacks?.onTaskHistoryDuplicate) {
            const decision = await callbacks.onTaskHistoryDuplicate(taskKey);
            if (decision === "abort") {
              this.exitMode();
              return this.buildResult(
                false,
                cycles,
                totalCost,
                totalTokens,
                "cancelled",
                currentStrategy,
                filesChanged,
              );
            }
          }
        }
      } catch (err) {
        console.warn(`[autonomous] history-deduper preflight failed: ${(err as Error).message}`);
      }
    }
    // P1-B7 goal-drift state:
    // - actionHistory: rolling log of last 5 strategy prompts as
    //   AgentAction descriptors. Cheap stand-in for a real tool-call
    //   trace; strategy+prompt is enough for relevance scoring.
    // - driftNudge: when the last check flagged drift, the detector's
    //   reason string is prepended to the next cycle's strategy prompt
    //   then cleared. Consumed once per detection, not sticky.
    const actionHistory: AgentAction[] = [];
    let driftNudge: string | null = null;

    // ── Phase-13: Trajectory recorder + checkpoint-resume ──
    // Instantiated once per run; append frames on every prompt/response.
    // Saved to `callbacks.trajectoryPath` on complete for record+replay.
    const trajectory = new TrajectoryRecorder(`auto-${Date.now()}`);
    trajectory.record("prompt" as FrameKind, task.slice(0, 400), { kind: "task" });
    if (callbacks?.resumeCheckpoint) {
      const cp = callbacks.resumeCheckpoint;
      trajectory.record("meta" as FrameKind, `resume from iteration ${cp.iteration}`);
    }

    // ── Oracle/Worker policy (D13) ──
    // Default to cheap-model throughput with optional oracle escalation on
    // strategic moments (repeated errors, stuck iterations, critical tasks).
    // `recordIteration` is called after each cycle; `shouldEscalate` runs
    // before each new step. If callers don't supply an `onOracleConsult`
    // hook we silently degrade to worker-only execution.
    //
    // S1-17: resolve provider-specific worker/oracle model IDs so sessions
    // bound to non-Anthropic providers don't get Claude model strings.
    const policyModels = this.config.oracleProvider
      ? resolveOracleWorkerModels(this.config.oracleProvider)
      : {
          workerModel: DEFAULT_ORACLE_CONFIG.workerModel,
          oracleModel: DEFAULT_ORACLE_CONFIG.oracleModel,
        };
    const oraclePolicy = new OracleWorkerPolicy({
      ...DEFAULT_ORACLE_CONFIG,
      workerModel: policyModels.workerModel,
      oracleModel: policyModels.oracleModel,
    });
    let oracleGuidance: string | null = null;
    // V9 T1.8 — SelfHealingPipeline recovery guidance for the NEXT cycle.
    // On cycle failure the pipeline's executeRecovery() returns a
    // RecoveryResult whose `output` is a human-readable recovery
    // recommendation (e.g. "Fix type mismatch: expected X but got Y…").
    // We prepend it to the next cycle's strategyPrompt so the worker
    // sees the guidance before retrying. Consumed once per cycle,
    // matching the oracleGuidance lifecycle.
    let selfHealingGuidance: string | null = null;

    for (let cycle = 0; cycle < this.config.maxCycles; cycle++) {
      // ── Cancellation check ──
      if (this.cancelled) {
        this.exitMode();
        return this.buildResult(
          false,
          cycles,
          totalCost,
          totalTokens,
          "cancelled",
          currentStrategy,
          filesChanged,
        );
      }

      // ── Circuit breaker check ──
      if (!this.checkCircuitBreaker()) {
        this.exitMode();
        return this.buildResult(
          false,
          cycles,
          totalCost,
          totalTokens,
          "circuit-breaker",
          currentStrategy,
          filesChanged,
        );
      }

      // ── Pause check ──
      while (this.modeState?.paused && !this.cancelled) {
        await new Promise((r) => setTimeout(r, 1000));
      }

      // ── Budget checks ──
      const elapsed = Date.now() - startTime;
      if (elapsed > this.config.maxTimeMs) {
        this.exitMode();
        return this.buildResult(
          false,
          cycles,
          totalCost,
          totalTokens,
          "max-time",
          currentStrategy,
          filesChanged,
        );
      }
      if (totalCost > this.config.maxCostUsd) {
        this.exitMode();
        return this.buildResult(
          false,
          cycles,
          totalCost,
          totalTokens,
          "max-cost",
          currentStrategy,
          filesChanged,
        );
      }

      // ── Context pressure check (EVERY cycle — critical safety measure) ──
      if (this.modeState && this.modeState.contextUsage > this.config.contextPressureThreshold) {
        if (callbacks?.onContextPressure) {
          await callbacks.onContextPressure(this.modeState.contextUsage);
        }
        // Critical threshold: force fresh-context strategy
        if (this.modeState.contextUsage >= this.config.contextPressureCritical) {
          const prevStrategy = currentStrategy;
          currentStrategy = "fresh-context";
          if (prevStrategy !== currentStrategy) {
            callbacks?.onStrategyChange?.(prevStrategy, currentStrategy);
          }
        }
      }

      // ── Strategy escalation ──
      if (consecutiveFailures >= this.config.escalateAfterFailures) {
        const currentIdx = STRATEGIES.indexOf(currentStrategy);
        const nextIdx = Math.min(currentIdx + 1, STRATEGIES.length - 1);
        const newStrategy = STRATEGIES[nextIdx] ?? "direct";
        if (newStrategy !== currentStrategy) {
          callbacks?.onStrategyChange?.(currentStrategy, newStrategy);
          currentStrategy = newStrategy;
        }
        consecutiveFailures = 0;
      }

      // ── Cycle start callback ──
      callbacks?.onCycleStart?.(cycle, currentStrategy);

      // ── Oracle/Worker escalation check (D13) ──
      // Ask the policy whether this step warrants an oracle consultation.
      // When it does and callers supplied a hook, consult the oracle and
      // capture its guidance so the strategy prompt picks it up below.
      const escalationReason: EscalationReason | null = oraclePolicy.shouldEscalate({
        currentTask: currentPrompt,
      });
      if (escalationReason && callbacks?.onOracleConsult) {
        const consultation = oraclePolicy.prepareConsultation(escalationReason, currentPrompt);
        try {
          const response = await callbacks.onOracleConsult(
            consultation,
            oraclePolicy.models().oracle,
          );
          oraclePolicy.markConsulted();
          oracleGuidance = response.guidance;
        } catch {
          // Oracle consultation failed — fall back to worker-only execution.
          oracleGuidance = null;
        }
      }

      // ── P1-B7 Goal-drift check (every N cycles, hook-gated) ──
      // Snapshots the last 5 recorded AgentActions and asks the
      // detector whether they align with pending todos. On drift,
      // caches the reason in driftNudge for the next prompt build.
      // Honest failure: read/check errors are logged and the cycle
      // proceeds without a nudge, never silently swallowed as
      // "no drift" (QB #6).
      const driftEveryN = this.config.goalDriftCheckEveryNCycles ?? 0;
      if (
        callbacks?.goalDrift &&
        driftEveryN > 0 &&
        cycle > 0 &&
        cycle % driftEveryN === 0 &&
        actionHistory.length > 0
      ) {
        try {
          const todos = await callbacks.goalDrift.provider.readTodo(callbacks.goalDrift.taskId);
          const recentActions = actionHistory.slice(-5);
          const assessment = await callbacks.goalDrift.detector.checkActions(todos, recentActions);
          callbacks.goalDrift.onDrift?.(assessment, cycle);
          if (assessment.drift) {
            driftNudge = assessment.reason;
          }
        } catch (err) {
          console.warn(`[autonomous] goal-drift check failed: ${(err as Error).message}`);
        }
      }

      // ── Build strategy-aware prompt ──
      const contextIntervention =
        this.modeState && this.modeState.contextUsage > this.config.contextPressureThreshold
          ? buildContextGuardPrompt(currentPrompt, this.modeState.contextUsage)
          : undefined;
      if (
        contextIntervention &&
        this.modeState &&
        this.modeState.contextUsage >= Math.max(0.9, this.config.contextPressureThreshold + 0.1)
      ) {
        const nextStrategy: Strategy = "fresh-context";
        if (currentStrategy !== nextStrategy) {
          callbacks?.onStrategyChange?.(currentStrategy, nextStrategy);
          currentStrategy = nextStrategy;
        }
      }
      const strategyPromptBase = buildStrategyPrompt(
        contextIntervention ?? currentPrompt,
        currentStrategy,
        cycle,
        recentOutputs,
      );
      // Prepend oracle guidance (if any) so the worker treats it as
      // authoritative context for the next step. Consumed once, then cleared.
      let strategyPrompt = oracleGuidance
        ? `[Oracle guidance]\n${oracleGuidance}\n\n${strategyPromptBase}`
        : strategyPromptBase;
      oracleGuidance = null;

      // V9 T1.8 — prepend self-healing recovery guidance when the prior
      // cycle failed AND the pipeline produced a concrete recommendation.
      // Ordering: self-healing goes OUTSIDE oracle guidance so the oracle
      // sees the recovery context too (the oracle's job is strategic
      // routing, self-healing's job is concrete error-to-fix mapping).
      if (selfHealingGuidance) {
        strategyPrompt = `[Self-healing recovery guidance]\n${selfHealingGuidance}\n\n${strategyPrompt}`;
        selfHealingGuidance = null;
      }

      // P1-B7: prepend drift nudge when the last check flagged drift.
      // Consumed once — next cycle starts without the nudge unless
      // another drift check fires. Format mirrors the oracle-guidance
      // prefix so the model treats both as "before-you-start" context.
      if (driftNudge) {
        strategyPrompt = `[Goal-drift warning]\nyou appear to be drifting from: ${driftNudge}\n\n${strategyPrompt}`;
        driftNudge = null;
      }

      // Record this cycle's action for the next drift check. Captures
      // the strategy + truncated prompt as a synthetic AgentAction —
      // cheap, deterministic, and enough signal for the Jaccard scorer.
      actionHistory.push({
        kind: `cycle:${currentStrategy}`,
        description: strategyPrompt.slice(0, 200),
        target: `cycle-${cycle}`,
      });
      if (actionHistory.length > 10) actionHistory.shift();

      // ── Execute with heartbeat monitoring ──
      this.heartbeat();
      const cycleStart = Date.now();
      let output: string;
      let costUsd: number;
      let tokensUsed: number;

      try {
        const result = await Promise.race([executor(strategyPrompt), this.heartbeatWatchdog()]);

        if (!result || typeof result === "string") {
          // Heartbeat timeout
          heartbeatFailures++;
          if (heartbeatFailures >= this.config.maxHeartbeatFailures) {
            this.exitMode();
            return this.buildResult(
              false,
              cycles,
              totalCost,
              totalTokens,
              "stale-agent",
              currentStrategy,
              filesChanged,
            );
          }
          output = "";
          costUsd = 0;
          tokensUsed = 0;
        } else {
          output = result.output;
          costUsd = result.costUsd;
          tokensUsed = result.tokensUsed;
          heartbeatFailures = 0;
        }
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : "unknown";
        output = `Error: ${errorMsg}`;
        costUsd = 0;
        tokensUsed = 0;

        // Self-troubleshoot: classify error and attempt automatic fix (merged from NeverStop)
        if (this.config.enableSelfTroubleshoot && callbacks?.runCommand) {
          const diagnosis = selfTroubleshoot(errorMsg);
          if (diagnosis.fixCommand) {
            try {
              const fixResult = await callbacks.runCommand(diagnosis.fixCommand);
              if (fixResult.exitCode === 0) {
                output = `Self-fixed ${diagnosis.errorType}: ${diagnosis.fixCommand}`;
              }
            } catch {
              /* fix attempt failed, continue normally */
            }
          }
        }

        // V9 T1.8 — SelfHealingPipeline graduated recovery. When the
        // runtime injected its pipeline singleton (config.selfHealingPipeline),
        // route this error through executeRecovery() so the pipeline's
        // strategy selector can choose prompt-fix / code-rollback /
        // strategy-change / human-escalation based on error history +
        // repetition. The RecoveryResult.output is captured as guidance
        // for the NEXT cycle's strategyPrompt. Failure of the recovery
        // call itself is swallowed — we don't want self-healing errors
        // to mask the original cycle error.
        const pipeline = this.config.selfHealingPipeline;
        if (pipeline) {
          try {
            const recovery: RecoveryResult = await pipeline.executeRecovery(errorMsg, {
              taskId: this.modeState?.task ?? `autonomous-cycle-${cycle}`,
              taskDescription: task,
              workingDir: process.cwd(),
              // Provider neutrality fix: cast to allow any provider name; was
              // hardcoded "anthropic" — broke recovery for non-Anthropic users.
              // Empty string defers to runtime's session-default provider.
              provider: (this.config.oracleProvider ?? "") as never,
              model: policyModels.workerModel,
            });
            if (recovery.output && recovery.output.length > 0) {
              selfHealingGuidance = `[strategy: ${recovery.strategy}]\n${recovery.output}`;
            }
          } catch {
            /* pipeline failure is non-fatal — preserve original error */
          }
        }
      }

      totalCost += costUsd;
      totalTokens += tokensUsed;
      this.heartbeat();

      // ── GenericAgent zombie-wire #1: TurnCounter increment + reset ──
      // After every model call, advance the counter. On reset boundaries
      // (every `toolDescriptionResetTurns` turns), invoke the caller's
      // tool-description cache clear hook then acknowledge so the same
      // boundary doesn't re-fire. Wrapped in try/catch — a misbehaving
      // hook must not fail the parent run.
      if (turnCounter) {
        try {
          const turnCount = turnCounter.increment();
          if (turnCounter.shouldResetTools()) {
            try {
              await callbacks?.onToolDescriptionReset?.(turnCount);
            } catch (hookErr) {
              console.warn(
                `[autonomous] onToolDescriptionReset hook failed: ${(hookErr as Error).message}`,
              );
            } finally {
              turnCounter.acknowledgeReset();
            }
          }
        } catch (err) {
          console.warn(`[autonomous] turn-counter failed: ${(err as Error).message}`);
        }
      }

      // ── GenericAgent zombie-wire #2 (read-side): record SOP step ──
      // When the gate is active, ask the caller which closeout step the
      // model invoked this turn (if any). Record it on the gate so
      // `gate.isComplete()` and `gate.nextExpected()` track progress.
      // Wrapped in try/catch — a recordSOPStep failure must not kill
      // the parent run; gate just stays at its current progress.
      if (sopGate && callbacks?.recordSOPStep) {
        try {
          const step = await callbacks.recordSOPStep(cycle, output);
          if (step !== null) {
            sopGate.recordStep(step);
          }
        } catch (err) {
          console.warn(`[autonomous] recordSOPStep failed: ${(err as Error).message}`);
        }
      }

      trajectory.record("response" as FrameKind, output.slice(0, 400), { cycle, tokensUsed });

      // ── Phase-13: hidden-test-aware patch scoring ──
      let patchScoreRetry = false;
      if (process.env["WOTANN_PATCH_SCORE"] === "1" && callbacks?.getPatchForScoring) {
        try {
          const pkg = await callbacks.getPatchForScoring();
          if (pkg) {
            const score = await scorePatch(pkg.patch, { workDir: pkg.workDir });
            const threshold = pkg.threshold ?? 0;
            patchScoreRetry = score.compositeScore < threshold;
            callbacks.onPatchScore?.(score, patchScoreRetry);
          }
        } catch (err) {
          console.warn(`[autonomous] patch-scorer failed: ${(err as Error).message}`);
        }
      }

      // ── Phase-13: sandboxed multi-patch voting + elo-tournament wire ──
      //
      // Zombie-wire for the "elo-tournament" strategy of multi-patch-voter.
      // Two opt-in mechanisms preserve backward-compat:
      //   1. Caller supplies `getMultiPatchCandidates` (original behavior).
      //   2. Caller sets `voterStrategy !== undefined` AND env opts in
      //      via `WOTANN_MULTI_PATCH > 1` — the default candidate provider
      //      below kicks in. The default provider gathers patches from
      //      the session's parallel approaches (currently just synthesizes
      //      a single-candidate package keyed off the most recent output
      //      — `voteOnPatches` short-circuits below the >1 threshold so
      //      this is a no-op until real parallel-approach plumbing arrives).
      //
      // Auto-strategy logic: when `voterStrategy === "auto"` and the
      // candidate count is >= 3, elo-tournament's Swiss-pairing buys real
      // confidence. Below 3 candidates the elo wash collapses to a 1v1
      // showdown which is equivalent to single-score with extra overhead,
      // so we stay on single-score there.
      const multiN = Number(process.env["WOTANN_MULTI_PATCH"] ?? "0");
      const voterStrategyConfig = this.config.voterStrategy ?? "auto";
      const wantVoter =
        callbacks?.getMultiPatchCandidates !== undefined ||
        (multiN > 1 && voterStrategyConfig !== "auto");
      if (multiN > 1 && wantVoter) {
        try {
          const pkg = callbacks?.getMultiPatchCandidates
            ? await callbacks.getMultiPatchCandidates()
            : this.defaultMultiPatchCandidatesProvider();
          if (pkg && pkg.patches.length > 1) {
            // Compute the effective voting strategy:
            //   "auto" + >=3 candidates  => elo-tournament
            //   "auto" + <3 candidates   => single-score
            //   explicit                 => caller's choice
            // Callers can override per-call via `pkg.votingOptions.strategy`,
            // which wins over the config-level default.
            const callerStrategy = pkg.votingOptions?.strategy;
            const autoResolved: VotingStrategy =
              voterStrategyConfig === "auto"
                ? pkg.patches.length >= 3
                  ? "elo-tournament"
                  : "single-score"
                : voterStrategyConfig;
            const effectiveStrategy: VotingStrategy = callerStrategy ?? autoResolved;
            const votingOptions: VotingOptions = {
              ...(pkg.votingOptions ?? {}),
              strategy: effectiveStrategy,
            };
            const voteResult = await voteOnPatches(
              pkg.patches,
              { workDir: pkg.workDir },
              votingOptions,
            );
            callbacks?.onMultiPatchVote?.(voteResult);
          }
        } catch (err) {
          console.warn(`[autonomous] multi-patch-voter failed: ${(err as Error).message}`);
        }
      }

      // ── DoomLoop detection (pattern-based, not just exact match) ──
      recentOutputs.push(output.slice(0, 500));
      if (recentOutputs.length > 10) recentOutputs.shift();

      // Enhanced doom-loop: also track error messages
      if (this.config.enhancedDoomLoopDetection) {
        const verification = await verifier();
        if (!verification.testsPass || !verification.typecheckPass) {
          recentErrors.push(verification.output.slice(0, 300));
          if (recentErrors.length > 6) recentErrors.shift();
        }

        if (detectEnhancedDoomLoop(recentOutputs, recentErrors)) {
          doomLoopCount++;
          if (doomLoopCount >= 3) {
            this.exitMode();
            return this.buildResult(
              false,
              cycles,
              totalCost,
              totalTokens,
              "doom-loop",
              currentStrategy,
              filesChanged,
            );
          }
          const currentIdx = STRATEGIES.indexOf(currentStrategy);
          currentStrategy = STRATEGIES[Math.min(currentIdx + 2, STRATEGIES.length - 1)] ?? "direct";
          // Skip verifier since we already ran it
          const cycleResult: AutonomousCycleResult = {
            cycle,
            action: strategyPrompt.slice(0, 200),
            output: output.slice(0, 500),
            verificationOutput: verification.output.slice(0, 2000),
            testsPass: verification.testsPass,
            typecheckPass: verification.typecheckPass,
            lintPass: verification.lintPass,
            durationMs: Date.now() - cycleStart,
            strategy: currentStrategy,
            heartbeatOk: heartbeatFailures === 0,
            contextUsage: this.modeState?.contextUsage ?? 0,
            contextIntervention,
            tokensUsed,
            costUsd,
          };
          cycles.push(cycleResult);
          callbacks?.onCycleEnd?.(cycleResult);
          consecutiveFailures++;
          this.recordCircuitFailure();
          currentPrompt = buildRecoveryPrompt(
            task,
            verification.output,
            cycle,
            this.config.maxCycles,
            currentStrategy,
            consecutiveFailures,
          );
          continue;
        }
      }

      if (detectDoomLoop(recentOutputs)) {
        doomLoopCount++;
        if (doomLoopCount >= 3) {
          this.exitMode();
          return this.buildResult(
            false,
            cycles,
            totalCost,
            totalTokens,
            "doom-loop",
            currentStrategy,
            filesChanged,
          );
        }
        // On doom loop, force strategy escalation
        const currentIdx = STRATEGIES.indexOf(currentStrategy);
        currentStrategy = STRATEGIES[Math.min(currentIdx + 2, STRATEGIES.length - 1)] ?? "direct";
      } else {
        doomLoopCount = Math.max(0, doomLoopCount - 1);
      }

      // ── Verify ──
      const verification = await verifier();

      // ── Phase-13: adversarial test probe ──
      // Runs cheap-model edge-case tests against the current artifact
      // and surfaces findings via the callback so the caller can feed
      // them back into the next prompt as agent-visible feedback.
      if (process.env["WOTANN_ADV_TESTS"] === "1" && callbacks?.getAdversarialContext) {
        try {
          const pkg = await callbacks.getAdversarialContext();
          if (pkg) {
            const advResult = await runAdversarialTests(pkg.context, {
              workDir: pkg.workDir,
              testFilePath: pkg.testFilePath,
              testCommand: pkg.testCommand,
              generator: pkg.generator,
            });
            callbacks.onAdversarialFindings?.(advResult);
          }
        } catch (err) {
          console.warn(`[autonomous] adversarial-test-gen failed: ${(err as Error).message}`);
        }
      }

      // ── Record iteration with oracle policy (D13) ──
      // Track verification state + recent error so shouldEscalate() next
      // cycle has enough trajectory data to make an informed decision.
      const verificationPassed =
        (!this.config.runTests || verification.testsPass) &&
        (!this.config.runTypecheck || verification.typecheckPass);
      const iterationError =
        !verificationPassed && verification.output.length > 0
          ? verification.output.slice(0, 200)
          : output.startsWith("Error:")
            ? output.slice(0, 200)
            : undefined;
      oraclePolicy.recordIteration({
        stateSnapshot: output.slice(0, 160),
        verificationPassed,
        error: iterationError,
      });

      const cycleResult: AutonomousCycleResult = {
        cycle,
        action: strategyPrompt.slice(0, 200),
        output: output.slice(0, 500),
        verificationOutput: verification.output.slice(0, 2000),
        testsPass: verification.testsPass,
        typecheckPass: verification.typecheckPass,
        lintPass: verification.lintPass,
        durationMs: Date.now() - cycleStart,
        strategy: currentStrategy,
        heartbeatOk: heartbeatFailures === 0,
        contextUsage: this.modeState?.contextUsage ?? 0,
        contextIntervention,
        tokensUsed,
        costUsd,
      };
      cycles.push(cycleResult);

      // ── Cycle end callback ──
      callbacks?.onCycleEnd?.(cycleResult);

      // Update mode state
      if (this.modeState) {
        this.modeState = {
          ...this.modeState,
          cycleCount: cycle + 1,
          costSoFar: totalCost,
          currentStrategy,
        };
      }

      // ── Progress streaming for background agent consumers ──
      if (this.onProgress) {
        const allPassing =
          (!this.config.runTests || cycleResult.testsPass) &&
          (!this.config.runTypecheck || cycleResult.typecheckPass) &&
          (!this.config.runLint || cycleResult.lintPass);
        this.onProgress({
          cycle,
          totalCycles: this.config.maxCycles,
          percentage: Math.round(((cycle + 1) / this.config.maxCycles) * 100),
          status: allPassing ? "executing" : "recovering",
          lastAction: cycleResult.action.slice(0, 100),
          strategy: currentStrategy,
          costSoFar: totalCost,
          elapsedMs: Date.now() - startTime,
        });
      }

      // ── Checkpoint save ──
      if (this.config.enableCheckpoints && this.modeState && callbacks?.onCheckpoint) {
        await callbacks.onCheckpoint(this.modeState);
      }

      // ── Phase-13: autopilot-checkpoint (persistent state via
      // `callbacks.saveCheckpointPath`). Complementary to the in-memory
      // onCheckpoint hook above — writes a JSON file atomically so a
      // crashed process can resume from this iteration.
      if (callbacks?.saveCheckpointPath) {
        try {
          const cp: AutopilotCheckpoint = {
            version: CHECKPOINT_VERSION,
            taskId: `auto-${startTime}`,
            savedAt: new Date().toISOString(),
            iteration: cycle,
            continuesSoFar: cycle,
            elapsedMs: Date.now() - startTime,
            usdSpent: totalCost,
            evidence: [],
            artifacts: [],
            lastPrompt: currentPrompt.slice(0, 2000),
            lastResponse: output.slice(0, 2000),
            workingTreeHash: "",
          };
          const fname = checkpointFilename(cp.taskId);
          await saveCheckpoint(`${callbacks.saveCheckpointPath}/${fname}`, cp);
        } catch (err) {
          console.warn(`[autonomous] checkpoint save failed: ${(err as Error).message}`);
        }
      }

      // ── Success check ──
      const testsOk = !this.config.runTests || verification.testsPass;
      const typecheckOk = !this.config.runTypecheck || verification.typecheckPass;
      const lintOk = !this.config.runLint || verification.lintPass;

      // Phase-13 patch-scorer gate: even with passing verification, if
      // the scorer reported the patch is below threshold we retry.
      if (testsOk && typecheckOk && lintOk && patchScoreRetry) {
        consecutiveFailures++;
        this.recordCircuitFailure();
        currentPrompt = buildRecoveryPrompt(
          task,
          `Patch-scorer flagged regression below threshold. Revise the diff.`,
          cycle,
          this.config.maxCycles,
          currentStrategy,
          consecutiveFailures,
        );
        continue;
      }

      if (testsOk && typecheckOk && lintOk) {
        // ── GenericAgent zombie-wire #2: SOP closeout gate enforcement ──
        // BEFORE marking the run successful, verify the SOP closeout
        // sequence is complete (update_working_checkpoint → complete_task
        // → set_todo). If not, emit a "verification: SOP closeout missing"
        // recovery prompt asking the model to call the remaining step,
        // and continue the loop (don't exit as success yet). Wrapped in
        // try/catch — a gate failure must not crash the parent run.
        if (sopGate) {
          try {
            if (!sopGate.isComplete()) {
              const next = sopGate.nextExpected();
              if (next) {
                try {
                  callbacks?.onSOPCloseoutMissing?.(next, cycle);
                } catch (hookErr) {
                  console.warn(
                    `[autonomous] onSOPCloseoutMissing hook failed: ${(hookErr as Error).message}`,
                  );
                }
                consecutiveFailures++;
                this.recordCircuitFailure();
                currentPrompt = buildSOPCloseoutPrompt(task, next, cycle, this.config.maxCycles);
                continue;
              }
            }
          } catch (err) {
            console.warn(`[autonomous] sop-completion-gate failed: ${(err as Error).message}`);
          }
        }

        this.recordCircuitSuccess();

        // Shadow git commit on passing cycle
        if (this.config.enableShadowGit && callbacks?.onShadowGitCommit) {
          await callbacks.onShadowGitCommit(
            cycle,
            `autonomous: cycle ${cycle + 1} passed (${currentStrategy})`,
          );
        }

        // Multi-model verification gate
        if (this.config.enableMultiModelVerification && callbacks?.onMultiModelVerify) {
          const review = await callbacks.onMultiModelVerify(output);
          if (!review.approved) {
            consecutiveFailures++;
            this.recordCircuitFailure();
            currentPrompt = buildRecoveryPrompt(
              task,
              `Multi-model reviewer feedback: ${review.feedback}`,
              cycle,
              this.config.maxCycles,
              currentStrategy,
              consecutiveFailures,
            );
            continue;
          }
        }

        // ── Crystallize the successful run into an auto-skill (Phase C) ──
        // Tier-4 self-evolution activates here: a task that passed all gates
        // is converted into a SKILL.md the next similar prompt can consult.
        // The caller supplies tool-call sequence + diff summary (which the
        // executor doesn't track itself); eligibility thresholds are the
        // wire-up defaults (minCycles=3, minFilesChanged=1, minScore=0.8).
        // Never silent: `onCrystallize` is always called on success runs so
        // a `crystallize_skipped` event can surface when ineligible.
        try {
          // Default crystallization context synthesized from executor state
          // when the caller doesn't supply one. Uses per-cycle action summaries
          // as a stand-in for tool calls and the filesChanged list as a
          // coarse diff summary. Callers wanting richer context (real tool-
          // call trace, full unified diff, custom score) override via
          // `callbacks.getCrystallizationContext`. This closes the
          // "crystallizeSuccessHook caller gated" finding from
          // docs/FINAL_VERIFICATION_AUDIT_2026-04-19.md where the hook path
          // was dead in prod because no caller supplied the callback.
          const ctx = callbacks?.getCrystallizationContext
            ? await callbacks.getCrystallizationContext()
            : {
                toolCalls: cycles.map((c) => `cycle-${c.cycle}:${c.action.slice(0, 60)}`),
                diffSummary:
                  filesChanged.length > 0
                    ? `Files modified: ${filesChanged.slice(0, 20).join(", ")}${filesChanged.length > 20 ? ` (+${filesChanged.length - 20} more)` : ""}`
                    : "No file modifications recorded",
                title: task.slice(0, 80),
              };
          if (ctx) {
            const crystallization = await crystallizeSuccessHook({
              input: {
                prompt: task,
                toolCalls: ctx.toolCalls,
                diffSummary: ctx.diffSummary,
                ...(ctx.title !== undefined ? { title: ctx.title } : {}),
                cyclesConsumed: cycles.length,
                filesChanged: filesChanged.length,
                ...(ctx.score !== undefined ? { score: ctx.score } : {}),
              },
              eligibility: { minCycles: 3, minFilesChanged: 1, minScore: 0.8 },
            });
            callbacks?.onCrystallize?.(crystallization);
          }
        } catch (err) {
          // Crystallization failures must not regress a passing run —
          // surface through the callback, never throw.
          callbacks?.onCrystallize?.({
            eligible: false,
            reason: `crystallize_skipped: hook threw ${err instanceof Error ? err.message : String(err)}`,
          });
        }

        // ── SOP crystallization (zombie-wire for src/recipes/sop-crystallizer.ts) ──
        // Tier-procedural promotion: a successful autopilot run becomes
        // an invokable SKILL.md under `<skillsDir>/<task-slug>.md`. Distinct
        // from the crystallizeSuccessHook above — that writes to
        // `~/.wotann/skills/auto/` via a different schema (prompt + diff
        // summary), this writes the full numbered procedure of
        // `tool` calls + outcomes via the recipes module.
        //
        // Gated behind `config.sopCrystallization.enabled` — defaults to
        // off so backward-compat callers see no behavior change. Honest:
        // failures are caught + logged, never thrown back to the caller.
        if (this.config.sopCrystallization?.enabled) {
          try {
            const sopPkg = callbacks?.getSopTrajectory
              ? await callbacks.getSopTrajectory()
              : this.synthesizeDefaultSopTrajectory(task, cycles);
            if (sopPkg) {
              // Skills directory precedence:
              //   1. Per-call override on the package (advanced caller).
              //   2. Config-level skillsDir.
              //   3. Default: `~/.wotann/skills/auto-crystallized/`.
              const skillsDir =
                sopPkg.skillsDir ??
                this.config.sopCrystallization.skillsDir ??
                (await this.defaultSopSkillsDir());

              // ── GenericAgent zombie-wire #3: renderSOPTemplate ──
              // Default ON when sopCrystallization is enabled (per
              // `useSOPTemplate` default). Folds the canonical 4-section
              // SOP shape (Start/Choose/Execute/Finalize) into the
              // `taskSummary` field so the crystallized SKILL.md has
              // the upstream-compatible structure. Wrapped in try/catch
              // — a template render failure falls back to the raw
              // taskSummary rather than aborting the crystallization.
              let renderedTaskSummary = sopPkg.taskSummary;
              if (this.config.useSOPTemplate !== false) {
                try {
                  const steps: string[] = sopPkg.trajectory.map((step, i) => {
                    const outcome = step.outcome === "success" ? "ok" : "failed";
                    const result = step.resultSummary ? ` — ${step.resultSummary}` : "";
                    return `${i + 1}. ${step.tool} [${outcome}]${result}`;
                  });
                  const successCount = sopPkg.trajectory.filter(
                    (s) => s.outcome === "success",
                  ).length;
                  const outcomeLine = `${successCount}/${sopPkg.trajectory.length} steps succeeded`;
                  renderedTaskSummary = renderSOPTemplate({
                    task: sopPkg.taskSummary,
                    steps,
                    outcome: outcomeLine,
                  });
                } catch (renderErr) {
                  console.warn(
                    `[autonomous] renderSOPTemplate failed (using raw summary): ${(renderErr as Error).message}`,
                  );
                  renderedTaskSummary = sopPkg.taskSummary;
                }
              }

              const sopResult = await crystallizeSop({
                trajectory: sopPkg.trajectory,
                taskSummary: renderedTaskSummary,
                skillsDir,
              });
              callbacks?.onSopCrystallize?.(sopResult);
              if (!sopResult.ok) {
                console.warn(
                  `[autonomous] sop-crystallizer skipped: ${sopResult.reason ?? "unknown"}`,
                );
              }
            }
          } catch (err) {
            // sop-crystallizer should NEVER fail a passing run. Surface
            // via the callback and log; preserve the success exit.
            const reason = err instanceof Error ? err.message : String(err);
            callbacks?.onSopCrystallize?.({
              ok: false,
              reason: `sop-crystallizer threw: ${reason}`,
            });
            console.warn(`[autonomous] sop-crystallizer threw: ${reason}`);
          }
        }

        // ── GenericAgent zombie-wire #5: TextGrad refinement pass ──
        // Run a single textgrad refinement on the final solution if
        // both `useTextgradRefinement` is enabled AND the caller
        // supplies the required opts (critic + evaluator + modifier +
        // training set). Errors are caught and forwarded to
        // `onTextgradRefinement` — refinement failures NEVER regress
        // a passing run, matching the WOTANN "honest stubs over silent
        // success" bar.
        if (this.config.useTextgradRefinement && callbacks?.getTextgradRefinementOpts) {
          try {
            const pkg = await callbacks.getTextgradRefinementOpts(output, task);
            if (pkg) {
              try {
                let capturedSummary: TextGradRefinementSummary | null = null;
                // Inject our own onTelemetry alongside the caller's (if
                // supplied) so we always capture the summary, never
                // silently dropping it.
                const userTelemetry = pkg.opts.onTelemetry;
                const wrappedOpts: TextGradRefinementOpts = {
                  ...pkg.opts,
                  onTelemetry: (summary) => {
                    capturedSummary = summary;
                    try {
                      userTelemetry?.(summary);
                    } catch {
                      /* caller telemetry handler must not break refinement */
                    }
                  },
                };
                const tgResult = await runTextgradRefinement(
                  pkg.originalSolution,
                  pkg.evaluator,
                  pkg.modifier,
                  wrappedOpts,
                );
                if (capturedSummary) {
                  callbacks.onTextgradRefinement?.({
                    ok: true,
                    result: tgResult,
                    summary: capturedSummary,
                  });
                } else {
                  // Optimizer didn't fire telemetry — synthesize the
                  // summary so the observer always hears the result.
                  const delta = tgResult.bestScore - tgResult.initialScore;
                  callbacks.onTextgradRefinement?.({
                    ok: true,
                    result: tgResult,
                    summary: {
                      initialScore: tgResult.initialScore,
                      bestScore: tgResult.bestScore,
                      delta,
                      stopped: tgResult.stopped,
                      iterationsRun: tgResult.iterationsRun,
                      improved: delta > 0,
                    },
                  });
                }
              } catch (tgErr) {
                callbacks.onTextgradRefinement?.({
                  ok: false,
                  reason: `runTextgradRefinement threw: ${
                    tgErr instanceof Error ? tgErr.message : String(tgErr)
                  }`,
                });
                console.warn(
                  `[autonomous] textgrad refinement failed: ${(tgErr as Error).message}`,
                );
              }
            }
          } catch (err) {
            // getTextgradRefinementOpts itself threw — still surface so
            // callers can observe "fired but failed".
            callbacks.onTextgradRefinement?.({
              ok: false,
              reason: `getTextgradRefinementOpts threw: ${
                err instanceof Error ? err.message : String(err)
              }`,
            });
            console.warn(`[autonomous] textgrad opts provider failed: ${(err as Error).message}`);
          }
        }

        // ── GenericAgent zombie-wire #4: record taskKey to history ──
        // On successful exit, record the taskKey so the NEXT run's
        // preflight dedupe check has updated history. Wrapped in
        // try/catch — a record failure must not regress a passing
        // run; the worst case is the next run's dedupe check is stale.
        if (historyDeduper) {
          try {
            const taskKey = callbacks?.getDedupeTaskKey ? callbacks.getDedupeTaskKey(task) : task;
            historyDeduper.record(taskKey);
          } catch (err) {
            console.warn(`[autonomous] history-deduper record failed: ${(err as Error).message}`);
          }
        }

        this.exitMode();
        await this.persistTrajectoryBestEffort(trajectory, callbacks?.trajectoryPath);
        return this.buildResult(
          true,
          cycles,
          totalCost,
          totalTokens,
          "tests-pass",
          currentStrategy,
          filesChanged,
        );
      }

      // ── Build recovery prompt ──
      consecutiveFailures++;
      this.recordCircuitFailure();
      currentPrompt = buildRecoveryPrompt(
        task,
        verification.output,
        cycle,
        this.config.maxCycles,
        currentStrategy,
        consecutiveFailures,
      );
    }

    this.exitMode();
    await this.persistTrajectoryBestEffort(trajectory, callbacks?.trajectoryPath);
    return this.buildResult(
      false,
      cycles,
      totalCost,
      totalTokens,
      "max-cycles",
      currentStrategy,
      filesChanged,
    );
  }

  /**
   * Phase-13 wire: save TrajectoryRecorder frames to disk. Honest: on
   * IO failure we warn and continue. Default path is
   * `~/.wotann/trajectories/<runId>.jsonl`.
   *
   * Backlog port (overnight-run manifest): once the trajectory is
   * persisted we also derive a human-readable manifest sibling at
   * `<runId>.md`. The manifest is best-effort; a manifest-write
   * failure is logged but never aborts the autopilot run.
   */
  private async persistTrajectoryBestEffort(
    trajectory: TrajectoryRecorder,
    path?: string,
  ): Promise<void> {
    try {
      const snapshot = trajectory.end();
      // os.homedir() reads USERPROFILE on Windows + HOME on POSIX, so
      // the default trajectory destination resolves correctly on every
      // platform. Direct process.env["HOME"] returns "" on Windows
      // which left the JSONL writing to relative "./.wotann/...".
      const { homedir }: typeof import("node:os") = await import("node:os");
      const target = path ?? `${homedir()}/.wotann/trajectories/${snapshot.id}.jsonl`;
      await saveTrajectory(target, snapshot);

      // Sibling manifest — helpers run AFTER the trajectory is on disk
      // so a manifest failure cannot corrupt the trajectory itself.
      try {
        const { buildManifest, renderManifestMarkdown } =
          await import("../autopilot/run-manifest.js");
        const manifest = buildManifest(snapshot);
        const md = renderManifestMarkdown(manifest);
        const fs = await import("node:fs/promises");
        const manifestPath = target.replace(/\.jsonl?$/i, "") + ".md";
        await fs.writeFile(manifestPath, md, "utf-8");
      } catch (mErr) {
        console.warn(`[autonomous] manifest render failed: ${(mErr as Error).message}`);
      }
    } catch (err) {
      console.warn(`[autonomous] trajectory save failed: ${(err as Error).message}`);
    }
  }

  /**
   * Default candidate provider for the multi-patch voter wire when the
   * caller opts into `voterStrategy !== undefined` (via config) but does
   * NOT supply a `getMultiPatchCandidates` callback.
   *
   * Today this returns an empty candidate set keyed off the current
   * working directory — the `voteOnPatches` call short-circuits because
   * `patches.length > 1` is false. The shape stays correct so future
   * parallel-approach plumbing (multiple agents writing speculative
   * patches into the session) can drop candidates here without
   * touching the autonomous loop again.
   *
   * Honest stub: returns a typed package rather than `null` so the
   * wire is observable in tests (callers know the default fired vs.
   * the early-exit path took over).
   */
  private defaultMultiPatchCandidatesProvider(): {
    readonly patches: readonly PatchDescriptor[];
    readonly workDir: string;
    readonly votingOptions?: VotingOptions;
  } {
    return {
      patches: [],
      workDir: process.cwd(),
    };
  }

  /**
   * Synthesize a default SOP trajectory from the executor's own cycle
   * record. Each successful (testsPass+typecheckPass+lintPass-gated)
   * cycle becomes a "success" TrajectoryStep keyed by strategy; failed
   * cycles become "failure" steps. The result is a coarse approximation
   * of the agent's tool-call trace — callers wanting the real trace
   * (tool name, args, output) override via `callbacks.getSopTrajectory`.
   *
   * Task summary is derived from the original prompt, truncated to keep
   * filenames sane (sop-crystallizer caps slugs at 64 chars).
   */
  private synthesizeDefaultSopTrajectory(
    task: string,
    cycles: readonly AutonomousCycleResult[],
  ): {
    readonly trajectory: readonly TrajectoryStep[];
    readonly taskSummary: string;
    readonly skillsDir?: string;
  } {
    const trajectory: TrajectoryStep[] = cycles.map((c) => ({
      tool: `cycle:${c.strategy}`,
      args: { action: c.action.slice(0, 200), cycle: c.cycle },
      outcome: c.testsPass && c.typecheckPass && c.lintPass ? "success" : "failure",
      resultSummary: c.output.slice(0, 120),
    }));
    return {
      trajectory,
      taskSummary: task.slice(0, 200),
    };
  }

  /**
   * Default `skillsDir` for SOP crystallization. Resolves to
   * `<HOME>/.wotann/skills/auto-crystallized/` and ensures the dir
   * exists (atomicWriteFile would create it via `ensureDir`, but
   * resolving the path here keeps the call-site readable).
   */
  private async defaultSopSkillsDir(): Promise<string> {
    const { homedir }: typeof import("node:os") = await import("node:os");
    const { join: pathJoin }: typeof import("node:path") = await import("node:path");
    return pathJoin(homedir(), ".wotann", "skills", "auto-crystallized");
  }

  private async heartbeatWatchdog(): Promise<string> {
    return new Promise((resolve) => {
      setTimeout(() => resolve("heartbeat-timeout"), this.config.heartbeatTimeoutMs);
    });
  }

  private buildResult(
    success: boolean,
    cycles: readonly AutonomousCycleResult[],
    totalCost: number,
    totalTokens: number,
    exitReason: ExitReason,
    strategy: string,
    filesChanged: readonly string[],
  ): AutonomousResult {
    return {
      success,
      totalCycles: cycles.length,
      totalDurationMs: cycles.reduce((sum, c) => sum + c.durationMs, 0),
      totalCostUsd: totalCost,
      totalTokens,
      exitReason,
      cycles,
      strategy,
      filesChanged,
    };
  }
}

// ── Strategy Prompt Builders ───────────────────────────────

function buildStrategyPrompt(
  base: string,
  strategy: Strategy,
  cycle: number,
  _recentOutputs: readonly string[],
): string {
  const cycleInfo = cycle > 0 ? `\n[Cycle ${cycle + 1}, strategy: ${strategy}]\n` : "";

  switch (strategy) {
    case "decompose":
      return `${cycleInfo}Break this task into smaller steps and tackle them one at a time. Complete one step fully before moving to the next:\n\n${base}`;
    case "research-first":
      return `${cycleInfo}Before making any changes, search the codebase thoroughly to understand the current state. Read ALL related files. Then make targeted changes:\n\n${base}`;
    case "minimal-change":
      return `${cycleInfo}Make the SMALLEST possible change to fix this. Do not refactor, do not change anything else. One surgical edit:\n\n${base}`;
    case "revert-and-retry":
      return `${cycleInfo}The previous approach didn't work. Revert your last change and try a completely different approach. Think about what assumption was wrong:\n\n${base}`;
    case "fresh-context":
      return `${cycleInfo}Starting with a clean perspective. Forget previous attempts. Read the code fresh and identify the root cause:\n\n${base}`;
    case "different-model":
      return `${cycleInfo}Previous model's approach didn't work. Try thinking about this differently — what would a different debugging strategy look like?\n\n${base}`;
    case "ask-for-help":
      return `${cycleInfo}After ${cycle} attempts, this task is proving difficult. Generate a DETAILED error report:\n1. What was tried\n2. What failed and why\n3. What the likely root cause is\n4. Suggested next steps for a human developer\n\n${base}`;
    default:
      return `${cycleInfo}${base}`;
  }
}

function buildRecoveryPrompt(
  originalTask: string,
  verificationOutput: string,
  cycle: number,
  maxCycles: number,
  strategy: string,
  consecutiveFailures: number,
): string {
  const urgency =
    cycle > maxCycles * 0.7
      ? "CRITICAL: Running low on attempts. Focus on the highest-impact fix."
      : consecutiveFailures >= 2
        ? "IMPORTANT: Previous approaches failed. Try a fundamentally different approach."
        : "Fix ALL issues. Run tests and typecheck yourself before responding.";

  return [
    `Cycle ${cycle + 1}/${maxCycles} (strategy: ${strategy}) — previous attempt had issues:`,
    "",
    "```",
    verificationOutput.slice(0, 2000),
    "```",
    "",
    `Original task: ${originalTask}`,
    "",
    urgency,
  ].join("\n");
}

function buildContextGuardPrompt(base: string, usage: number): string {
  const percent = Math.round(usage * 100);
  return [
    `[Context pressure: ${percent}%]`,
    "Tighten the scope for this cycle:",
    "- Prefer the smallest next action that can be verified immediately.",
    "- Avoid rereading large files unless strictly necessary.",
    "- Reuse existing plan, memory, and recent trace instead of re-deriving everything.",
    "- If a broad refactor is needed, split it into a fresh-context subtask first.",
    "",
    base,
  ].join("\n");
}

/**
 * Build a follow-up prompt for the SOP closeout gate (GenericAgent
 * zombie-wire #2). When the verifier passes but the gate is incomplete,
 * the executor needs the model to invoke the next expected closeout
 * step rather than exit. This prompt tells the model exactly which
 * call is still missing, in the order defined by SOP_CLOSEOUT_SEQUENCE.
 */
function buildSOPCloseoutPrompt(
  originalTask: string,
  nextExpected: "update_working_checkpoint" | "complete_task" | "set_todo",
  cycle: number,
  maxCycles: number,
): string {
  return [
    `Cycle ${cycle + 1}/${maxCycles} — verification: SOP closeout missing.`,
    "",
    `The task verifier passed, but the SOP closeout sequence is incomplete.`,
    `Required order: update_working_checkpoint -> complete_task -> set_todo.`,
    `Next expected call: \`${nextExpected}\`.`,
    "",
    `Original task: ${originalTask}`,
    "",
    `Invoke \`${nextExpected}\` now. Do not start new work; close out the existing task.`,
  ].join("\n");
}

// ── DoomLoop Detection ─────────────────────────────────────

/**
 * Pattern-based doom loop detection.
 * Checks for:
 * 1. Exact output repetition (A, A, A)
 * 2. Alternating patterns (A, B, A, B)
 * 3. Short cycling patterns (A, B, C, A, B, C)
 * 4. Similarity-based detection (outputs that are >90% similar)
 */
function detectDoomLoop(recentOutputs: readonly string[]): boolean {
  if (recentOutputs.length < 2) return false;

  const last = recentOutputs[recentOutputs.length - 1] ?? "";
  if (last.length === 0) return false;

  // Check exact repetition (last 2 outputs identical)
  const secondLast = recentOutputs[recentOutputs.length - 2] ?? "";
  if (last === secondLast) return true;

  // Check alternating pattern (A, B, A pattern in last 3)
  if (recentOutputs.length >= 3) {
    const thirdLast = recentOutputs[recentOutputs.length - 3] ?? "";
    if (last === thirdLast && last !== secondLast) return true;
  }

  // Check 3-step cycling (A, B, C, A pattern in last 4)
  if (recentOutputs.length >= 4) {
    const fourthLast = recentOutputs[recentOutputs.length - 4] ?? "";
    if (last === fourthLast) return true;
  }

  // Similarity-based detection: if last output is >90% similar to any of the last 3
  for (let i = recentOutputs.length - 2; i >= Math.max(0, recentOutputs.length - 4); i--) {
    const prev = recentOutputs[i] ?? "";
    if (prev.length > 0 && computeSimilarity(last, prev) > 0.9) {
      return true;
    }
  }

  return false;
}

/**
 * Simple character-level Jaccard similarity for doom loop detection.
 * Fast enough for ~500 char strings checked every cycle.
 */
function computeSimilarity(a: string, b: string): number {
  if (a.length === 0 && b.length === 0) return 1;
  if (a.length === 0 || b.length === 0) return 0;

  // Use trigram similarity for better accuracy than char-by-char
  const trigramsA = new Set<string>();
  const trigramsB = new Set<string>();

  for (let i = 0; i <= a.length - 3; i++) trigramsA.add(a.slice(i, i + 3));
  for (let i = 0; i <= b.length - 3; i++) trigramsB.add(b.slice(i, i + 3));

  let intersection = 0;
  for (const t of trigramsA) {
    if (trigramsB.has(t)) intersection++;
  }

  const union = trigramsA.size + trigramsB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

// ── Intelligent First-Strategy Selection ─────────────────

/**
 * Analyzes the task description to pick the optimal starting strategy
 * instead of always starting with "direct".
 */
function selectIntelligentFirstStrategy(task: string): Strategy {
  const lower = task.toLowerCase();

  // Multi-file tasks → decompose
  if (/multiple files|across.*files|many.*changes|refactor|migration/i.test(lower)) {
    return "decompose";
  }

  // Unfamiliar territory → research-first
  if (/unfamiliar|new.*codebase|understand.*first|explore|investigate/i.test(lower)) {
    return "research-first";
  }

  // Prior failures mentioned → revert-and-retry
  if (/tried.*before|failed.*previously|didn't work|still broken|keeps failing/i.test(lower)) {
    return "revert-and-retry";
  }

  // Simple single-file fix → direct
  if (/fix.*typo|rename|update.*version|simple.*change|one.*file/i.test(lower)) {
    return "direct";
  }

  // Debugging tasks → research-first (read before fixing)
  if (/debug|diagnose|root.*cause|why.*fail|error.*trace/i.test(lower)) {
    return "research-first";
  }

  // Complex architectural → decompose
  if (/architect|design|pattern|framework|system/i.test(lower)) {
    return "decompose";
  }

  // Default: direct for simple tasks
  return "direct";
}

// ── Enhanced Doom-Loop Detection ─────────────────────────

/**
 * Enhanced doom-loop detection that goes beyond output matching.
 * Detects:
 * 1. Same error message 3x with different "fix" attempts
 * 2. File edit cycling (edit → revert → same edit)
 * 3. >5 identical consecutive error patterns
 */
function detectEnhancedDoomLoop(
  recentOutputs: readonly string[],
  recentErrors: readonly string[],
): boolean {
  // Pattern 1: Same error appearing 3+ times
  if (recentErrors.length >= 3) {
    const errorCounts = new Map<string, number>();
    for (const err of recentErrors) {
      // Normalize error by removing dynamic parts (line numbers, timestamps)
      const normalized = err.replace(/\d+/g, "N").replace(/at\s+\S+/g, "at LOCATION");
      errorCounts.set(normalized, (errorCounts.get(normalized) ?? 0) + 1);
    }
    for (const count of errorCounts.values()) {
      if (count >= 3) return true;
    }
  }

  // Pattern 2: Output cycling with high similarity across non-adjacent outputs
  if (recentOutputs.length >= 4) {
    let similarPairs = 0;
    for (let i = 0; i < recentOutputs.length - 2; i++) {
      for (let j = i + 2; j < recentOutputs.length; j++) {
        const a = recentOutputs[i] ?? "";
        const b = recentOutputs[j] ?? "";
        if (a.length > 50 && b.length > 50 && computeSimilarity(a, b) > 0.85) {
          similarPairs++;
        }
      }
    }
    if (similarPairs >= 3) return true;
  }

  return false;
}

// ── Self-Troubleshoot (merged from NeverStopExecutor) ────

export type ErrorCategory =
  | "missing-dependency"
  | "syntax-error"
  | "type-error"
  | "test-failure"
  | "runtime-error"
  | "permission-error"
  | "network-error"
  | "unknown";

interface SelfTroubleshootDiagnosis {
  readonly errorType: ErrorCategory;
  readonly fixCommand: string | null;
}

function classifyError(errorMsg: string): ErrorCategory {
  const lower = errorMsg.toLowerCase();

  if (
    /cannot find module|module not found|no such module/i.test(lower) ||
    /modulenotfounderror|importerror/i.test(lower) ||
    /error\[e0432\]|unresolved import/i.test(lower) ||
    /package.*not found|could not resolve/i.test(lower)
  )
    return "missing-dependency";

  if (
    /syntaxerror|unexpected token|parsing error/i.test(lower) ||
    /unterminated|unexpected end of/i.test(lower)
  )
    return "syntax-error";

  if (
    /typeerror|type.*is not assignable|error ts\d+/i.test(lower) ||
    /property.*does not exist on type/i.test(lower)
  )
    return "type-error";

  if (
    /test.*fail|assertion.*error|expect.*received/i.test(lower) ||
    /tests?\s+failed|failing\s+tests?/i.test(lower)
  )
    return "test-failure";

  if (/eacces|permission denied|eperm/i.test(lower) || /operation not permitted/i.test(lower))
    return "permission-error";

  if (
    /econnrefused|enotfound|etimedout|enetunreach/i.test(lower) ||
    /network error|fetch failed/i.test(lower)
  )
    return "network-error";

  if (
    /referenceerror|rangeerror|stackoverflowerror/i.test(lower) ||
    /segfault|segmentation fault|core dumped/i.test(lower)
  )
    return "runtime-error";

  return "unknown";
}

function selfTroubleshoot(errorMsg: string): SelfTroubleshootDiagnosis {
  const errorType = classifyError(errorMsg);

  switch (errorType) {
    case "missing-dependency": {
      // Node.js: Cannot find module 'xxx'
      const nodeMatch = errorMsg.match(/Cannot find module '([^']+)'/);
      if (nodeMatch?.[1]) {
        const pkg = nodeMatch[1].startsWith("@") ? nodeMatch[1] : nodeMatch[1].split("/")[0]!;
        return { errorType, fixCommand: `npm install ${pkg}` };
      }
      // Python: ModuleNotFoundError: No module named 'xxx'
      const pyMatch = errorMsg.match(/No module named '([^']+)'/);
      if (pyMatch?.[1]) {
        const pkg = pyMatch[1].split(".")[0]!;
        return { errorType, fixCommand: `pip install ${pkg}` };
      }
      // Rust: unresolved import `xxx`
      const rustMatch = errorMsg.match(/unresolved import `([^`]+)`/);
      if (rustMatch?.[1]) {
        const crate = rustMatch[1].split("::")[0]!;
        return { errorType, fixCommand: `cargo add ${crate}` };
      }
      return { errorType, fixCommand: null };
    }

    case "permission-error": {
      const pathMatch = errorMsg.match(/EACCES.*'([^']+)'/);
      if (pathMatch?.[1]) {
        return { errorType, fixCommand: `chmod u+rw "${pathMatch[1]}"` };
      }
      return { errorType, fixCommand: null };
    }

    default:
      return { errorType, fixCommand: null };
  }
}

// ── Checkpoint Serialization ─────────────────────────────

export interface AutonomousCheckpoint {
  readonly sessionId: string;
  readonly task: string;
  readonly cycleCount: number;
  readonly currentStrategy: Strategy;
  readonly costSoFar: number;
  readonly tokensSoFar: number;
  readonly filesChanged: readonly string[];
  readonly lastVerificationOutput: string;
  readonly savedAt: string;
}

export function serializeCheckpoint(
  state: AutonomousModeState,
  filesChanged: readonly string[],
  lastVerification: string,
): AutonomousCheckpoint {
  return {
    sessionId: `autonomous-${state.startedAt}`,
    task: state.task,
    cycleCount: state.cycleCount,
    currentStrategy: state.currentStrategy as Strategy,
    costSoFar: state.costSoFar,
    tokensSoFar: 0,
    filesChanged,
    lastVerificationOutput: lastVerification.slice(0, 5000),
    savedAt: new Date().toISOString(),
  };
}
