/**
 * Verifier engine — composition root.
 *
 * Owns the sampler decision (should we verify this turn?), runs all
 * applicable strategies in parallel, aggregates per-strategy verdicts
 * into a single AggregateVerdict, and maps that to a runtime action
 * (surface / revise-once / block / noop).
 *
 * Singleton per WotannRuntime; per-call state lives in the
 * VerificationArtifact each method receives. QB#7: no module-level
 * caches; concurrent verifier calls share nothing.
 *
 * QB#3 honest stub: when a strategy throws (timeout, parse error,
 * judge call failure), the engine treats it as verdict:"pass" +
 * judgeError so the verifier never auto-rejects on its own failure.
 */

import type {
  AggregateVerdict,
  JudgeAdapter,
  StrategyVerdict,
  VerificationArtifact,
  VerifierAction,
  VerifierConfig,
  VerifierEngine,
  VerifierStrategy,
  VerifierVerdict,
} from "./types.js";
import { getAmplifierProfile } from "../providers/model-size-classifier.js";

/**
 * Build a VerifierEngine from a config + judge adapter + strategies.
 * The strategies array is filtered through `applies()` per-call —
 * passing all 8 wrappers is fine; the engine skips inapplicable ones.
 *
 * The `riskLevelProvider` lets callers wire the existing
 * autonomyMiddleware-classified `riskLevel` field from
 * MiddlewareContext into the sampler. When omitted, riskGate defaults
 * to "off" (always verify when sampled, regardless of risk).
 */
export function createVerifierEngine(args: {
  readonly config: VerifierConfig;
  readonly judge: JudgeAdapter;
  readonly strategies: readonly VerifierStrategy[];
  readonly riskLevelProvider?: (a: VerificationArtifact) => "low" | "medium" | "high" | "unknown";
  /** Deterministic random source for tests. Default: Math.random. */
  readonly random?: () => number;
}): VerifierEngine {
  const random = args.random ?? Math.random;
  const enabledChecks = new Set(args.config.checks);
  const activeStrategies = args.strategies.filter((s) => enabledChecks.has(s.name));

  function shouldVerify(artifact: VerificationArtifact): boolean {
    if (!args.config.enabled) return false;
    if (args.config.mode === "off") return false;
    if (activeStrategies.length === 0) return false;

    // Risk gate: only verify high-risk turns when set, OR
    // medium-and-up. When riskGate is "off", fall through to sampler.
    if (args.config.riskGate !== "off" && args.riskLevelProvider) {
      const risk = args.riskLevelProvider(artifact);
      if (args.config.riskGate === "high-only" && risk !== "high") return false;
      if (args.config.riskGate === "medium-and-up" && risk !== "medium" && risk !== "high")
        return false;
    }

    // Sampler — Bernoulli at samplingRate. Cheap; deterministic in tests.
    //
    // Small-model amplifier: when the artifact carries an active modelId
    // we resolve the size tier and use the LARGER of (config rate,
    // profile rate). A 4B local model with config.samplingRate=0.3 gets
    // bumped to 1.0 (tiny tier verifierSamplingRate); a claude-opus
    // turn keeps the config rate because large-tier profile is 0.3 and
    // the max stays at the user's higher choice. Never DOWNGRADES the
    // user's explicit choice — only ratchets up for known-weak models.
    const effectiveRate =
      typeof artifact.modelId === "string" && artifact.modelId.length > 0
        ? Math.max(
            args.config.samplingRate,
            getAmplifierProfile(artifact.modelId).verifierSamplingRate,
          )
        : args.config.samplingRate;
    if (effectiveRate >= 1) return true;
    if (effectiveRate <= 0) return false;
    return random() < effectiveRate;
  }

  /**
   * Run a single strategy with timeout + honest-stub error handling.
   * NEVER throws — failed strategies return verdict:"pass" + judgeError.
   */
  async function runStrategy(
    strategy: VerifierStrategy,
    artifact: VerificationArtifact,
    perStrategyTimeoutMs: number,
  ): Promise<StrategyVerdict> {
    const startedAt = Date.now();
    const baseFailure = (errorMsg: string): StrategyVerdict => ({
      strategy: strategy.name,
      verdict: "pass" as const, // QB#3: never auto-reject on judge failure
      confidence: 0,
      reasoning: `verifier strategy '${strategy.name}' did not produce a verdict`,
      concerns: [],
      durationMs: Date.now() - startedAt,
      judgeError: errorMsg,
    });

    try {
      if (!strategy.applies(artifact)) {
        // Strategy gated out — count as pass (no information added).
        return {
          strategy: strategy.name,
          verdict: "pass",
          confidence: 0,
          reasoning: `strategy '${strategy.name}' does not apply to this artifact`,
          concerns: [],
          durationMs: Date.now() - startedAt,
        };
      }
      const prompt = strategy.buildPrompt(artifact);
      const rawJudgeOutput = await args.judge.query(prompt, { timeoutMs: perStrategyTimeoutMs });
      const parsed = strategy.parse(rawJudgeOutput);
      return {
        ...parsed,
        strategy: strategy.name,
        durationMs: Date.now() - startedAt,
      };
    } catch (err) {
      return baseFailure(err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * Combine per-strategy verdicts into one AggregateVerdict.
   *
   * Aggregation rules:
   *   - any "rejected" -> rejected
   *   - any "needs-revision" with confidence >= threshold -> needs-revision
   *   - else -> pass
   *
   * Score is the mean of the confidence values from strategies that
   * actually produced a verdict (excluded judge-failed and gated-out
   * strategies). suggestedRevision concatenates the highest-confidence
   * non-empty suggestion from any strategy.
   */
  function aggregate(verdicts: readonly StrategyVerdict[]): AggregateVerdict {
    const totalDurationMs = verdicts.reduce((sum, v) => sum + v.durationMs, 0);
    const productive = verdicts.filter((v) => v.judgeError === undefined && v.confidence > 0);

    let verdict: VerifierVerdict = "pass";
    if (verdicts.some((v) => v.verdict === "rejected" && v.judgeError === undefined)) {
      verdict = "rejected";
    } else if (
      verdicts.some(
        (v) =>
          v.verdict === "needs-revision" &&
          v.judgeError === undefined &&
          v.confidence >= args.config.threshold,
      )
    ) {
      verdict = "needs-revision";
    }

    const score =
      productive.length === 0
        ? 0
        : productive.reduce((sum, v) => sum + v.confidence, 0) / productive.length;

    // Pick the highest-confidence revision suggestion (if any).
    let suggestedRevision: string | undefined;
    let bestConfidence = 0;
    for (const v of verdicts) {
      if (v.suggestedRevision && v.confidence > bestConfidence) {
        suggestedRevision = v.suggestedRevision;
        bestConfidence = v.confidence;
      }
    }

    return {
      verdict,
      score,
      perStrategy: verdicts,
      ...(suggestedRevision ? { suggestedRevision } : {}),
      bypassed: false,
      totalDurationMs,
    };
  }

  async function judge(artifact: VerificationArtifact): Promise<AggregateVerdict> {
    if (!shouldVerify(artifact)) {
      return {
        verdict: "pass",
        score: 0,
        perStrategy: [],
        bypassed: true,
        totalDurationMs: 0,
      };
    }
    // Run all strategies in parallel. Promise.allSettled means one
    // strategy timing out doesn't kill the rest — but runStrategy
    // never throws in practice (QB#3), so allSettled is belt-and-braces.
    const settled = await Promise.allSettled(
      activeStrategies.map((s) => runStrategy(s, artifact, args.config.perStrategyTimeoutMs)),
    );
    const verdicts: StrategyVerdict[] = [];
    for (let i = 0; i < settled.length; i++) {
      const result = settled[i]!;
      if (result.status === "fulfilled") {
        verdicts.push(result.value);
      } else {
        // Defense-in-depth — runStrategy shouldn't throw, but if it
        // does we still emit a honest-stub verdict.
        verdicts.push({
          strategy: activeStrategies[i]!.name,
          verdict: "pass",
          confidence: 0,
          reasoning: `strategy ${activeStrategies[i]!.name} threw unexpectedly`,
          concerns: [],
          durationMs: 0,
          judgeError:
            result.reason instanceof Error ? result.reason.message : String(result.reason),
        });
      }
    }
    return aggregate(verdicts);
  }

  function decide(verdict: AggregateVerdict): VerifierAction {
    if (verdict.bypassed || verdict.verdict === "pass") {
      return { kind: "noop" };
    }
    if (verdict.verdict === "needs-revision") {
      const revision = verdict.suggestedRevision ?? "Please revise your previous response.";
      // Mode-driven action: surface vs revise-once depends on actionOnReject.
      // For "needs-revision" specifically, we always try to revise (when
      // actionOnReject permits) — block is reserved for "rejected".
      if (args.config.actionOnReject === "block") {
        return {
          kind: "block",
          reason: `verifier verdict=needs-revision (score=${verdict.score.toFixed(2)})`,
        };
      }
      if (args.config.actionOnReject === "surface") {
        return {
          kind: "surface",
          warningText: `Verifier suggests revision: ${revision}`,
        };
      }
      return { kind: "revise-once", correctionPrompt: revision };
    }
    // verdict === "rejected"
    if (args.config.actionOnReject === "block") {
      const concerns = verdict.perStrategy
        .flatMap((v) => v.concerns)
        .slice(0, 5)
        .join("; ");
      return {
        kind: "block",
        reason: `verifier rejected output (score=${verdict.score.toFixed(2)}): ${concerns}`,
      };
    }
    if (args.config.actionOnReject === "revise-once") {
      const revision =
        verdict.suggestedRevision ?? "Your previous response was rejected; please rewrite.";
      return { kind: "revise-once", correctionPrompt: revision };
    }
    // surface
    const summary = verdict.perStrategy
      .filter((v) => v.verdict === "rejected")
      .map((v) => `${v.strategy}: ${v.concerns.join("; ")}`)
      .join("\n");
    return {
      kind: "surface",
      warningText: `Verifier rejected output (score=${verdict.score.toFixed(2)}):\n${summary}`,
    };
  }

  return { shouldVerify, judge, decide };
}
