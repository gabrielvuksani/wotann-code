/**
 * TTSR — Time-Traveling Streamed Rules.
 * Intercepts model output mid-stream via regex triggers.
 * Rules fire DURING generation, not before or after.
 * Zero upfront context cost — rules only consume tokens when triggered.
 *
 * ── Surface split (do not collapse these into one class) ──────────────
 *
 *   TTSREngine        ← legacy: severity-tiered regex-only scan with
 *                       per-rule fire caps. Used by tests/unit/ttsr.test.ts
 *                       and existing callers that don't know about stream
 *                       scopes. Kept stable so downstream wires keep
 *                       working unchanged.
 *
 *   TTSRRunner        ← new: scope-aware, per-token, one-shot-by-default
 *                       runner ported from oh-my-pi. Lives in
 *                       src/runtime-hooks/ttsr-runner.ts. The orchestrator
 *                       (not the engine) decides abort/retry.
 *
 * The engine OPTIONALLY hosts a runner — when constructed with one,
 * `processChunk` consults the runner and surfaces structured triggers
 * via the same `injections` channel so legacy callers stay
 * compatible. Orchestrators that want full scope-aware semantics use
 * the new `processScopedChunk` path instead, which preserves the
 * `TTSRTrigger` shape end to end.
 */

import type { TTSRRule as ScopedTTSRRule } from "../runtime-hooks/ttsr-rule.js";
import { TTSRRunner, type TTSRTrigger } from "../runtime-hooks/ttsr-runner.js";
import type { StreamContext } from "../runtime-hooks/ttsr-scope.js";

export type TTSRSeverity = "critical" | "warning" | "info";

export interface TTSRRule {
  readonly trigger: RegExp;
  readonly injection: string;
  readonly severity: TTSRSeverity;
  readonly maxFiresPerSession: number;
  firedCount: number;
}

export interface TTSRResult {
  readonly modified: string;
  readonly injections: readonly string[];
  readonly shouldAbort: boolean;
  readonly retrySystemMessage?: string;
  /** Structured triggers from the scope-aware runner (if attached). */
  readonly triggers?: readonly TTSRTrigger[];
}

/**
 * Result of a scope-aware chunk evaluation. Carries the same fields
 * as `TTSRResult` plus the trigger list. `shouldAbort` is true when
 * any scoped trigger fired — the orchestrator decides whether to
 * actually abort.
 */
export interface TTSRScopedResult extends TTSRResult {
  readonly triggers: readonly TTSRTrigger[];
}

export class TTSREngine {
  private readonly rules: TTSRRule[];
  private readonly runner?: TTSRRunner;

  constructor(customRules?: readonly TTSRRule[], runner?: TTSRRunner) {
    this.rules = customRules ? [...customRules] : TTSREngine.defaultRules();
    if (runner) {
      this.runner = runner;
    }
  }

  /**
   * Build an engine that owns a scope-aware `TTSRRunner` populated
   * with the supplied scoped rules.
   *
   * Pass `legacyRules: false` to disable the legacy severity-tiered
   * regex rules (only the runner fires).
   */
  static withScopedRules(
    scopedRules: readonly ScopedTTSRRule[],
    options?: { legacyRules?: boolean },
  ): TTSREngine {
    const runner = new TTSRRunner({ rules: scopedRules });
    const legacyRules = options?.legacyRules ?? true;
    return new TTSREngine(legacyRules ? undefined : [], runner);
  }

  /** Read-only access to the underlying scoped runner, if attached. */
  getRunner(): TTSRRunner | undefined {
    return this.runner;
  }

  static defaultRules(): TTSRRule[] {
    return [
      {
        trigger: /TODO|FIXME|HACK/,
        injection: "\n[TTSR] You wrote a TODO/FIXME. Implement it now, don't leave stubs.\n",
        severity: "warning",
        maxFiresPerSession: 3,
        firedCount: 0,
      },
      {
        // Note: this regex detects `any` type assertions in TypeScript code output,
        // not in runtime code. TTSR rules scan model-generated code for anti-patterns.
        trigger: /\bany\b\s+as\s+\w+|\/\/\s*@ts-ignore/,
        injection: "\n[TTSR] Type assertion detected. Use proper typing instead.\n",
        severity: "warning",
        maxFiresPerSession: 2,
        firedCount: 0,
      },
      {
        trigger: /console\.log\(/,
        injection: "\n[TTSR] Replace console.log with structured logger.\n",
        severity: "info",
        maxFiresPerSession: 1,
        firedCount: 0,
      },
      {
        trigger: /password\s*=\s*['"][^'"]+['"]/,
        injection: "\n[TTSR] CRITICAL: Hardcoded password detected! Use environment variables.\n",
        severity: "critical",
        maxFiresPerSession: 5,
        firedCount: 0,
      },
      {
        trigger: /\.innerHTML\s*=/,
        injection: "\n[TTSR] XSS risk: use textContent or a sanitizer instead of innerHTML.\n",
        severity: "critical",
        maxFiresPerSession: 2,
        firedCount: 0,
      },
    ];
  }

  /**
   * Process a chunk of streaming model output (legacy path).
   *
   * Returns the chunk (unmodified) plus any triggered injections.
   *
   * If a scoped runner is attached, the chunk is ALSO fed to it
   * with a permissive `{ kind: "text" }` context so legacy callers
   * receive any runner-emitted triggers via the same `injections`
   * channel. Scope-aware callers should use `processScopedChunk`
   * instead so they can supply real stream context (thinking
   * channel, tool-call args, file paths).
   */
  processChunk(chunk: string): TTSRResult {
    const injections: string[] = [];
    const criticalInjections: string[] = [];

    for (const rule of this.rules) {
      if (rule.firedCount >= rule.maxFiresPerSession) continue;
      if (rule.trigger.test(chunk)) {
        injections.push(rule.injection);
        rule.firedCount++;
        if (rule.severity === "critical") {
          criticalInjections.push(rule.injection);
        }
      }
    }

    const triggers: TTSRTrigger[] = [];
    if (this.runner) {
      const scoped = this.runner.observeAll(chunk, { kind: "text" });
      for (const t of scoped) {
        injections.push(t.rule.body);
        triggers.push(t);
      }
    }

    const hasCritical = criticalInjections.length > 0;
    // Scoped triggers also count as abort-worthy: they represent a
    // hard rule (file-typed, scope-gated) that the orchestrator
    // explicitly opted into via withScopedRules.
    const shouldAbort = hasCritical || triggers.length > 0;
    const retryLines: string[] = [];
    if (hasCritical) {
      retryLines.push(
        "TTSR RETRY SYSTEM MESSAGE",
        "The previous streaming attempt was aborted because it emitted one of the following critical patterns:",
        ...criticalInjections,
      );
    }
    if (triggers.length > 0) {
      if (retryLines.length === 0) {
        retryLines.push("TTSR RETRY SYSTEM MESSAGE");
      }
      retryLines.push(
        "The previous streaming attempt was aborted by scoped rules:",
        ...triggers.map((t) => `- ${t.rule.id}: ${t.rule.body}`),
      );
    }
    if (retryLines.length > 0) {
      retryLines.push("Restart the response and do not repeat the flagged patterns.");
    }

    return {
      modified: chunk,
      injections,
      shouldAbort,
      retrySystemMessage: retryLines.length > 0 ? retryLines.join("\n") : undefined,
      ...(triggers.length > 0 ? { triggers } : {}),
    };
  }

  /**
   * Scope-aware streaming evaluation. Use this when you have real
   * stream context (text vs thinking vs a specific tool call) and
   * you want only scoped rules to fire.
   *
   * Returns a `TTSRScopedResult` whose `triggers` field is the
   * primary signal — `injections` and `shouldAbort` are present
   * for compatibility with legacy callers.
   *
   * NOTE: This method does NOT run the legacy severity rules; if
   * you want both, call `processChunk` after this and merge.
   */
  processScopedChunk(chunk: string, ctx: StreamContext): TTSRScopedResult {
    if (!this.runner) {
      return {
        modified: chunk,
        injections: [],
        shouldAbort: false,
        triggers: [],
      };
    }
    const triggers = this.runner.observeAll(chunk, ctx);
    const injections = triggers.map((t) => t.rule.body);
    if (triggers.length === 0) {
      return {
        modified: chunk,
        injections,
        shouldAbort: false,
        triggers,
      };
    }
    const retry = [
      "TTSR RETRY SYSTEM MESSAGE",
      "The previous streaming attempt was aborted by scoped rules:",
      ...triggers.map((t) => `- ${t.rule.id}: ${t.rule.body}`),
      "Restart the response and do not repeat the flagged patterns.",
    ].join("\n");
    return {
      modified: chunk,
      injections,
      shouldAbort: true,
      retrySystemMessage: retry,
      triggers,
    };
  }

  /**
   * Per-token scope-aware observation. Proxies to the underlying
   * scope-aware runner so stream decoders (anthropic-stream-decoder,
   * provider adapters) can feed individual tokens and receive
   * structured `TTSRTrigger` results without needing to know about
   * the legacy severity-tiered scan path.
   *
   * Returns `null` when:
   *   - no runner is attached (engine was constructed without one)
   *   - no rule matched the supplied (token, ctx) pair
   *
   * When a trigger fires, the decoder should:
   *   1. Stop yielding further text deltas from the current stream
   *   2. Surface a typed `ttsr_trigger` event so the orchestrator can
   *      retry with the trigger's `rule.body` wrapped as a system
   *      reminder
   *   3. Call `acknowledgeFired(trigger.rule.id)` after a successful
   *      retry so one-shot rules don't re-fire on subsequent turns
   *
   * The method itself is fire-and-forget from the engine's
   * perspective — abort orchestration lives in the caller.
   */
  observeToken(token: string, ctx: StreamContext): TTSRTrigger | null {
    if (!this.runner) return null;
    return this.runner.observeToken(token, ctx);
  }

  /**
   * Same as `observeToken` but returns ALL matching triggers for
   * callers that want to surface every rule violation in a single
   * abort + retry cycle.
   */
  observeAll(token: string, ctx: StreamContext): readonly TTSRTrigger[] {
    if (!this.runner) return [];
    return this.runner.observeAll(token, ctx);
  }

  /**
   * Build the injection body the orchestrator should hand back to
   * the model on retry. Proxies to the runner so callers stay
   * decoupled from `TTSRRunner` directly.
   */
  getInjectionBody(trigger: TTSRTrigger): string {
    if (!this.runner) return trigger.rule.body;
    return this.runner.getInjectionBody(trigger);
  }

  /**
   * Acknowledge that the orchestrator processed the trigger for
   * `ruleId`. Forwards to the runner so one-shot rules stop
   * firing.
   */
  acknowledgeFired(ruleId: string): void {
    this.runner?.acknowledgeFired(ruleId);
  }

  /**
   * Reset fire counts for a new session. Also clears scoped
   * runner state when attached (buffers AND fired records).
   */
  reset(): void {
    for (const rule of this.rules) {
      rule.firedCount = 0;
    }
    this.runner?.reset();
  }

  /**
   * Add a custom rule at runtime.
   */
  addRule(rule: TTSRRule): void {
    this.rules.push(rule);
  }

  getRules(): readonly TTSRRule[] {
    return this.rules;
  }
}

export type { TTSRTrigger } from "../runtime-hooks/ttsr-runner.js";
