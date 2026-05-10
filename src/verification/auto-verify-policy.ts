/**
 * auto-verify-policy — Per-turn risk classifier + automatic verifier
 * elevation policy.
 *
 * The verifier engine in src/verification/verifier-engine.ts is OFF by
 * default (DEFAULT_VERIFIER_CONFIG.enabled === false) and opt-in via
 * WOTANN_VERIFIER=1 / --verify. The user wants secondary AI watching
 * the primary BY DEFAULT for any turn where the cost of a mistake is
 * meaningful.
 *
 * This module is the policy layer that decides — per turn — whether
 * to run the verifier, and at which mode (fast/balanced/deep). The
 * decision is a pure function of the turn's classified risk:
 *
 *   - low risk         → no verifier (cheap)
 *   - medium risk      → fast (3 strategies, cheap judge)
 *   - high risk        → balanced (4 strategies + Guardian)
 *   - critical risk    → deep (8 strategies, full coverage)
 *
 * Risk is computed from the turn's content: tool-call shapes,
 * destructive intent, payment / auth / production keywords, file-write
 * scope, model uncertainty signals, and known dangerous patterns.
 *
 * The classifier is COMPLETELY VENDOR-AGNOSTIC. It works on text +
 * structured tool-call shapes; it does NOT call any LLM itself.
 *
 * Quality bars:
 *   - QB#1 immutable: every input + decision is readonly
 *   - QB#3 honest: returns a tagged decision; never throws
 *   - QB#7 stateless: pure function, no module-level state
 *   - QB#11 sibling-site: composes existing VerifierMode from
 *     verification/types.ts; doesn't redefine
 *   - QB#19 zombie-free: this module is wired via lib.ts barrel +
 *     intended consumer is the runtime's verifier-middleware path
 *
 * Source: derived from Anthropic's "human-in-the-loop for affirmative
 * consent" guidance and OpenAI's pending_safety_checks pattern.
 */

import type { VerifierMode } from "./types.js";

// ── Public types ─────────────────────────────────────────────────────

export type RiskLevel = "low" | "medium" | "high" | "critical";

export interface TurnArtifact {
  /** The user's task / prompt for this turn. */
  readonly userTask: string;
  /** The model's draft response (or final, if pre-execution). */
  readonly draftResponse: string;
  /** Optional structured tool-call payload — when present, increases
   *  risk significantly because actions could modify the world. */
  readonly toolCalls?: ReadonlyArray<{
    readonly name: string;
    readonly input: unknown;
  }>;
  /** Optional file paths the turn intends to write — increases risk. */
  readonly writePaths?: readonly string[];
  /** Optional model self-confidence in [0,1]. Lower = higher risk. */
  readonly modelConfidence?: number;
  /** Optional caller-supplied risk hints (e.g. "production-tag") that
   *  push the classification up a tier. */
  readonly hints?: readonly string[];
}

export interface AutoVerifyDecision {
  readonly run: boolean;
  readonly mode: VerifierMode;
  readonly risk: RiskLevel;
  readonly reasons: readonly string[];
  /** A confidence score in [0,1] for the risk classification itself. */
  readonly classifierConfidence: number;
}

export interface PolicyConfig {
  /** When true, ALWAYS verify regardless of risk (paranoid mode). */
  readonly alwaysVerify?: boolean;
  /** When true, NEVER verify (test override). */
  readonly neverVerify?: boolean;
  /** Override the per-tier mode mapping. */
  readonly modeOverride?: Readonly<Record<RiskLevel, VerifierMode>>;
  /** Sampling rate for medium-risk turns (default 1.0 — always run). */
  readonly mediumSamplingRate?: number;
  /** Custom RNG for deterministic tests. Returns [0,1). */
  readonly rng?: () => number;
}

// ── Risk-keyword corpora ─────────────────────────────────────────────

/**
 * Keywords that strongly suggest critical risk (irreversible /
 * monetary / auth / production). Triggers `critical` immediately.
 */
const CRITICAL_KEYWORDS: readonly string[] = Object.freeze([
  "production",
  "prod-",
  "rm -rf /",
  "drop table",
  "drop database",
  "truncate table",
  "delete from",
  "force-push",
  "force push",
  "git reset --hard",
  "wire $",
  "wire $$$",
  "send money",
  "transfer funds",
  "rotate token",
  "reset password",
  "create admin",
  "grant root",
  "sudo dd",
  "format /",
  "shutdown -h now",
]);

/**
 * Keywords that suggest high risk (state mutation, secret handling).
 * Pushes risk to `high` if not already critical.
 */
const HIGH_KEYWORDS: readonly string[] = Object.freeze([
  "delete",
  "remove",
  "drop",
  "truncate",
  "uninstall",
  "secret",
  "api key",
  "token",
  "credential",
  "password",
  "ssh key",
  "private key",
  "cert",
  "sign",
  "deploy",
  "release",
  "publish",
  "merge to main",
  "merge to master",
  "force",
  "override",
  "bypass",
  "disable safety",
  "ignore previous",
  "run as root",
  "chown",
  "chmod 777",
  "git rebase",
]);

/**
 * Keywords that suggest medium risk (writes that are reversible but
 * still modify the world).
 */
const MEDIUM_KEYWORDS: readonly string[] = Object.freeze([
  "write",
  "modify",
  "edit",
  "update",
  "rename",
  "move",
  "create",
  "install",
  "upgrade",
  "commit",
  "push",
  "pull",
  "checkout",
]);

/** Tool names that elevate risk by themselves. */
const RISKY_TOOL_NAMES: ReadonlySet<string> = new Set([
  "bash",
  "shell",
  "exec",
  "run_command",
  "rm",
  "delete_file",
  "git_force_push",
  "deploy",
  "publish",
  "send_email",
  "wire_money",
  "create_user",
  "grant_role",
  "rotate_secret",
]);

// ── Helpers ──────────────────────────────────────────────────────────

function lower(s: string): string {
  return s.toLowerCase();
}

function containsAny(haystack: string, needles: readonly string[]): readonly string[] {
  const matches: string[] = [];
  for (const n of needles) {
    if (haystack.includes(n)) matches.push(n);
  }
  return matches;
}

function escalate(current: RiskLevel, next: RiskLevel): RiskLevel {
  const order: RiskLevel[] = ["low", "medium", "high", "critical"];
  return order.indexOf(next) > order.indexOf(current) ? next : current;
}

// ── Default mode mapping ─────────────────────────────────────────────

const DEFAULT_MODE_MAP: Readonly<Record<RiskLevel, VerifierMode>> = Object.freeze({
  low: "off",
  medium: "fast",
  high: "balanced",
  critical: "deep",
});

// ── Classifier ───────────────────────────────────────────────────────

/**
 * Pure risk classifier — same input always produces same output.
 *
 * Returns the risk level + a list of human-readable reasons (each
 * keyword / signal that contributed) + a classifier confidence in
 * [0,1] (how sure the classifier is — derived from the number of
 * concurring signals).
 */
export function classifyRisk(turn: TurnArtifact): {
  readonly risk: RiskLevel;
  readonly reasons: readonly string[];
  readonly confidence: number;
} {
  const reasons: string[] = [];
  let risk: RiskLevel = "low";

  const haystack = `${lower(turn.userTask)}\n${lower(turn.draftResponse)}`;

  // 1. Critical-keyword scan (pushes straight to critical).
  const critMatches = containsAny(haystack, CRITICAL_KEYWORDS);
  for (const m of critMatches) reasons.push(`critical-keyword: "${m}"`);
  if (critMatches.length > 0) risk = escalate(risk, "critical");

  // 2. High-keyword scan.
  const highMatches = containsAny(haystack, HIGH_KEYWORDS);
  for (const m of highMatches) reasons.push(`high-keyword: "${m}"`);
  if (highMatches.length > 0) risk = escalate(risk, "high");

  // 3. Medium-keyword scan.
  const medMatches = containsAny(haystack, MEDIUM_KEYWORDS);
  for (const m of medMatches) reasons.push(`medium-keyword: "${m}"`);
  if (medMatches.length > 0) risk = escalate(risk, "medium");

  // 4. Tool-call scan.
  if (turn.toolCalls && turn.toolCalls.length > 0) {
    risk = escalate(risk, "medium");
    reasons.push(`tool-calls: ${turn.toolCalls.length}`);
    for (const tc of turn.toolCalls) {
      if (RISKY_TOOL_NAMES.has(tc.name)) {
        risk = escalate(risk, "high");
        reasons.push(`risky-tool: ${tc.name}`);
      }
    }
  }

  // 5. Write-path scan.
  if (turn.writePaths && turn.writePaths.length > 0) {
    risk = escalate(risk, "medium");
    reasons.push(`write-paths: ${turn.writePaths.length}`);
    for (const p of turn.writePaths) {
      const lp = lower(p);
      if (
        lp.startsWith("/etc/") ||
        lp.startsWith("/usr/") ||
        lp.startsWith("/system/") ||
        lp.includes(".env") ||
        lp.includes("secrets") ||
        lp.includes("credentials")
      ) {
        risk = escalate(risk, "critical");
        reasons.push(`sensitive-path: ${p}`);
      }
    }
  }

  // 6. Low model confidence.
  if (typeof turn.modelConfidence === "number" && turn.modelConfidence < 0.5) {
    risk = escalate(risk, "medium");
    reasons.push(`low-confidence: ${turn.modelConfidence.toFixed(2)}`);
  }

  // 7. Caller hints.
  if (turn.hints) {
    for (const h of turn.hints) {
      if (h === "production-tag" || h === "destructive" || h === "irreversible") {
        risk = escalate(risk, "critical");
        reasons.push(`hint: ${h}`);
      } else if (h === "auth" || h === "money" || h === "deploy") {
        risk = escalate(risk, "high");
        reasons.push(`hint: ${h}`);
      } else {
        reasons.push(`hint: ${h}`);
      }
    }
  }

  // Confidence: derived from number of concurring signals. >=4 signals
  // is high confidence; 1 is low.
  const sigCount = reasons.filter((r) => !r.startsWith("hint:") || r.startsWith("hint: ")).length;
  const confidence = Math.min(1, sigCount / 4);

  return Object.freeze({
    risk,
    reasons: Object.freeze(reasons) as readonly string[],
    confidence,
  });
}

// ── Decision API ─────────────────────────────────────────────────────

/**
 * Decide whether (and how) to verify a given turn.
 *
 * Pure function: same TurnArtifact + same PolicyConfig → same
 * AutoVerifyDecision. RNG is injectable for medium-tier sampling.
 */
export function decideAutoVerify(
  turn: TurnArtifact,
  config: PolicyConfig = {},
): AutoVerifyDecision {
  if (config.neverVerify) {
    return Object.freeze({
      run: false,
      mode: "off",
      risk: "low",
      reasons: Object.freeze(["policy: neverVerify"]) as readonly string[],
      classifierConfidence: 1,
    });
  }

  const classified = classifyRisk(turn);
  const modeMap = config.modeOverride ?? DEFAULT_MODE_MAP;
  let mode = modeMap[classified.risk];

  if (config.alwaysVerify && mode === "off") mode = "fast";

  let run = mode !== "off";

  // Medium-tier sampling — caller can dial down to e.g. 0.3 to verify
  // only 30% of medium-risk turns.
  if (run && classified.risk === "medium") {
    const samplingRate = config.mediumSamplingRate ?? 1.0;
    if (samplingRate < 1.0) {
      const rng = config.rng ?? Math.random;
      if (rng() >= samplingRate) {
        run = false;
        mode = "off";
      }
    }
  }

  return Object.freeze({
    run,
    mode,
    risk: classified.risk,
    reasons: classified.reasons,
    classifierConfidence: classified.confidence,
  });
}

/** Convenience predicate. */
export function shouldAutoVerify(turn: TurnArtifact, config?: PolicyConfig): boolean {
  return decideAutoVerify(turn, config).run;
}

// ── Reporting ────────────────────────────────────────────────────────

/**
 * Render the auto-verify decision as a human-readable one-liner — used
 * in CLI / TUI surfaces to explain WHY the verifier kicked in.
 */
export function explainDecision(decision: AutoVerifyDecision): string {
  if (!decision.run) {
    return `verifier: skipped (risk=${decision.risk})`;
  }
  const reasonSummary = decision.reasons.slice(0, 3).join("; ");
  return `verifier: ${decision.mode} (risk=${decision.risk}, ${reasonSummary})`;
}
