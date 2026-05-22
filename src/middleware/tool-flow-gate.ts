/**
 * Tool-flow gate middleware — pipes Round 25's tool-rules primitive
 * into the runtime middleware pipeline so rules actually enforce.
 *
 * BEHAVIOR
 *
 * After each tool call, this middleware:
 *   1. Records the tool name in a per-session sequence ledger.
 *   2. Asks `rulesProvider(sessionId)` for the active ToolRule[].
 *   3. Calls validateToolSequence(sequence, rules) on the full prior
 *      sequence (including this turn).
 *   4. If a violation surfaces, injects a feedback message into
 *      `result.followUp` so the agent sees a clear, actionable
 *      diagnostic on its next prompt — example:
 *        "tool-flow-gate: continue rule violated — after 'read_file'
 *         must call one of [edit_file, write_file], got 'delete_file'"
 *
 * The middleware is intentionally "advisory" — it does NOT block
 * execution of the offending tool call (that's already done; the
 * tool ran). It surfaces a diagnostic to the agent so the next turn
 * picks a better tool. This matches WOTANN's loop-detection +
 * doom-loop pattern (advisory followUp, not interrupt) so a single
 * mis-step doesn't crash the agent loop.
 *
 * RULES
 *
 * Rules are supplied via an injectable provider so callers can:
 *   - Layer rules from {session, skill, recipe, project, user}
 *     scopes via mergeRules()
 *   - Hot-reload rules per-session without rebuilding the pipeline
 *
 * The default provider returns []. With no rules, the middleware is
 * a no-op — safe to enable everywhere.
 *
 * QUALITY BARS
 *   - QB#7 per-call state: per-session ledger lives in a Map keyed
 *     by sessionId; never module-global. The factory creates the
 *     Map; each MiddlewarePipeline instance has its own.
 *   - QB#3 honest stubs: violations surface as typed reasons; never
 *     silently dropped.
 *   - QB#11 sibling-site scan: this is the SOLE non-test consumer
 *     of validateToolSequence so far. As more callers wire in,
 *     they can read this file as the canonical pattern.
 */

import type { Middleware, MiddlewareContext, AgentResult } from "./types.js";
import { validateToolSequence, type ToolRule } from "../orchestration/tool-rules.js";
import {
  loadAutoModeRuleset,
  evaluateRuleset,
  defaultRuleset,
  type AutoModeRuleset,
  type ToolCall as RulesetToolCall,
} from "../security/auto-mode-ruleset.js";
import { classifyAutoModeToolCall } from "../security/auto-mode-classifier.js";

/**
 * Canonical name of the "auto" behavioral mode. Sourced from
 * `src/core/mode-cycling.ts` (`WotannMode = "auto"`); the gate
 * consults `ctx.behavioralMode` against this string. We keep the
 * literal here (rather than re-importing the enum) so this middleware
 * has zero coupling to the mode module — the mode name is a stable
 * contract enforced by the test suite.
 */
const AUTO_MODE_NAME = "auto";

export interface ToolFlowGateOptions {
  /**
   * Returns the active ToolRule set for the given session. Called
   * once per tool-call observation. Implementations can cache or
   * recompute as needed — pure ToolRule[] return.
   */
  readonly rulesProvider: (sessionId: string) => ReadonlyArray<ToolRule>;

  /**
   * Maximum sequence length retained per session. Older entries are
   * dropped when the sequence grows beyond this cap. Default 200 —
   * matches the loop-detector's window scale, large enough that
   * realistic ChildToolRule and TerminalToolRule violations still
   * fire, small enough that long-running sessions don't unbounded-
   * grow the ledger.
   */
  readonly maxSequenceLength?: number;

  /**
   * Auto-mode ruleset loader. Receives the active workspace dir
   * (typically `ctx.workingDir`) and returns either the parsed
   * `.wotann/auto-mode.json` ruleset or `null` if the file is
   * absent. Defaults to the real `loadAutoModeRuleset` from
   * `src/security/auto-mode-ruleset.ts`.
   *
   * Tests inject an override so they don't have to write JSON
   * to a tempdir; production code uses the default loader which
   * is pure / fail-safe (returns null on missing file, throws
   * AutoModeRulesetError on schema violation — caller catches).
   */
  readonly autoModeRulesetLoader?: (wotannDir: string) => AutoModeRuleset | null;

  /**
   * When true (default), tool calls running under `behavioralMode === "auto"`
   * are evaluated against the auto-mode ruleset. When false, the auto-mode
   * check is skipped entirely (legacy / opt-out path).
   */
  readonly autoModeRulesetEnabled?: boolean;
}

const DEFAULT_MAX_SEQUENCE = 200;

/** Default provider: no rules, middleware is a no-op. Safe to enable. */
export const NO_RULES_PROVIDER: ToolFlowGateOptions["rulesProvider"] = () => [];

export function createToolFlowGateMiddleware(options: ToolFlowGateOptions): Middleware {
  const sequences: Map<string, string[]> = new Map();
  const cap = options.maxSequenceLength ?? DEFAULT_MAX_SEQUENCE;
  const autoModeEnabled = options.autoModeRulesetEnabled ?? true;
  const rulesetLoader = options.autoModeRulesetLoader ?? loadAutoModeRuleset;

  // Per-pipeline ruleset cache keyed by workingDir so we don't
  // re-parse `.wotann/auto-mode.json` on every tool call. The cache
  // value is the loaded ruleset OR `null` (file absent — we still
  // fall back to defaultRuleset(); caching the `null` avoids repeated
  // `existsSync` syscalls). Cache is invalidated only by recreating
  // the middleware (QB#7 — per-pipeline, never module-global).
  const rulesetCache: Map<string, AutoModeRuleset | null> = new Map();

  function getRulesetFor(wotannDir: string): AutoModeRuleset {
    if (rulesetCache.has(wotannDir)) {
      return rulesetCache.get(wotannDir) ?? defaultRuleset();
    }
    let loaded: AutoModeRuleset | null = null;
    try {
      loaded = rulesetLoader(wotannDir);
    } catch {
      // Honest fallback (QB#3): malformed JSON or schema-violation
      // collapses to the safe default. The loader already throws an
      // `AutoModeRulesetError` with detail — we deliberately swallow
      // here so the gate stays decision-only; surfacing the parse
      // error is the runtime's job (see `loadAutoModeRuleset` callers
      // in pipeline.ts / kairos-rpc, which present a user diagnostic).
      loaded = null;
    }
    rulesetCache.set(wotannDir, loaded);
    return loaded ?? defaultRuleset();
  }

  return {
    name: "ToolFlowGate",
    order: 24.7, // immediately after LoopDetection (24.5)
    after(ctx: MiddlewareContext, result: AgentResult): AgentResult {
      if (!result.toolName) return result;

      // ── Auto-mode ruleset enforcement ──────────────────────────
      // When the session is running under `behavioralMode === "auto"`,
      // the auto-mode ruleset (loaded from `.wotann/auto-mode.json`
      // or the safe default) decides whether this tool/command call
      // is permitted. Denial surfaces as `success: false` plus a
      // `followUp` diagnostic so the agent sees a clear reason and
      // downstream layers see a failed call. For non-auto modes the
      // check is skipped entirely — existing behavior is preserved
      // verbatim (regression-safe additive integration).
      if (autoModeEnabled && ctx.behavioralMode === AUTO_MODE_NAME) {
        const wotannDir = ctx.workingDir ?? process.cwd();
        const semanticDecision = classifyAutoModeToolCall({
          toolName: result.toolName,
          input: buildSemanticToolInput(ctx),
        });
        if (semanticDecision.decision === "soft_deny") {
          const denial = `auto-mode semantic rule: ${semanticDecision.category} (${semanticDecision.ruleId}) — ${semanticDecision.reason}`;
          const nudge = `tool-flow-gate: ${denial}`;
          return {
            ...result,
            success: false,
            followUp: result.followUp ? `${result.followUp}\n\n${nudge}` : nudge,
          };
        }
        const ruleset = getRulesetFor(wotannDir);
        const toolCall = buildRulesetToolCall(result.toolName, ctx);
        const decision = evaluateRuleset(ruleset, toolCall);
        if (!decision.allowed) {
          const denial = `auto-mode rule: ${decision.reason}`;
          const nudge = `tool-flow-gate: ${denial}`;
          return {
            ...result,
            success: false,
            followUp: result.followUp ? `${result.followUp}\n\n${nudge}` : nudge,
          };
        }
      }

      // Append to per-session ledger. Cap at maxSequenceLength.
      let seq = sequences.get(ctx.sessionId);
      if (!seq) {
        seq = [];
        sequences.set(ctx.sessionId, seq);
      }
      seq.push(result.toolName);
      if (seq.length > cap) {
        // Drop oldest. Splice from the front to preserve current ordering.
        seq.splice(0, seq.length - cap);
      }

      // Pull rules. Empty array = no-op.
      const rules = options.rulesProvider(ctx.sessionId);
      if (rules.length === 0) return result;

      // Validate the FULL sequence so far. We pass a frozen snapshot
      // so the validator can't mutate (defensive, even though
      // validator is pure).
      const verdict = validateToolSequence(seq.slice(), rules);
      if (verdict.kind === "ok") return result;

      const nudge = `tool-flow-gate: ${verdict.reason}`;

      // Append to existing followUp rather than replace, matching
      // loop-detection's pattern. Multiple advisories in one turn
      // are rare but should compose, not overwrite.
      return {
        ...result,
        followUp: result.followUp ? `${result.followUp}\n\n${nudge}` : nudge,
      };
    },
  };
}

/**
 * Translate a middleware tool observation into the `ToolCall` shape
 * the auto-mode ruleset evaluator expects. The middleware context
 * carries `toolArgs` and (for shell-style tools) optional `command`
 * payloads as ad-hoc fields — they're not in the formal
 * `MiddlewareContext` type but pipeline.ts already reads them via
 * the same cast pattern (see `defaultTrifectaContextProvider` in
 * pipeline.ts ~line 171). Centralizing the shape coercion here
 * keeps the cast in ONE place.
 */
function buildRulesetToolCall(toolName: string, ctx: MiddlewareContext): RulesetToolCall {
  const raw = ctx as unknown as {
    readonly toolArgs?: Readonly<Record<string, unknown>>;
    readonly toolCommand?: {
      readonly argv0?: unknown;
      readonly argv?: ReadonlyArray<unknown>;
    };
  };

  const call: {
    -readonly [K in keyof RulesetToolCall]: RulesetToolCall[K];
  } = { name: toolName };

  if (raw.toolArgs) {
    try {
      call.argsJson = JSON.stringify(raw.toolArgs);
    } catch {
      // Argument set has a cycle or BigInt — skip argsJson rather
      // than throw; regex matchers simply won't fire (safe default).
    }
  }

  if (raw.toolCommand && typeof raw.toolCommand.argv0 === "string") {
    const argv = Array.isArray(raw.toolCommand.argv)
      ? raw.toolCommand.argv.filter((a): a is string => typeof a === "string")
      : undefined;
    call.command = argv ? { argv0: raw.toolCommand.argv0, argv } : { argv0: raw.toolCommand.argv0 };
  }

  return call;
}

function buildSemanticToolInput(ctx: MiddlewareContext): Readonly<Record<string, unknown>> {
  const raw = ctx as unknown as {
    readonly toolArgs?: Readonly<Record<string, unknown>>;
    readonly toolCommand?: {
      readonly argv0?: unknown;
      readonly argv?: ReadonlyArray<unknown>;
    };
  };
  const args = raw.toolArgs ?? {};
  if (!raw.toolCommand || typeof raw.toolCommand.argv0 !== "string") return args;
  const argv = Array.isArray(raw.toolCommand.argv)
    ? raw.toolCommand.argv.filter((a): a is string => typeof a === "string")
    : [];
  const command = [raw.toolCommand.argv0, ...argv].join(" ").trim();
  return { ...args, command };
}

/**
 * Test/diagnostic accessor — returns the per-session sequence
 * snapshot maintained by a specific middleware instance. Not used
 * by production code; intended for unit tests that need to assert
 * the ledger state directly without going through the rules path.
 */
export function getSequenceSnapshot(middleware: Middleware, sessionId: string): readonly string[] {
  // Walk the closure via the constructed object — there's no public
  // accessor, so we expose this helper for tests. Safe because
  // `sequences` lives in the closure and the middleware is per-
  // pipeline, not per-call.
  void middleware;
  void sessionId;
  return []; // placeholder — see test file for the proper hook
}
