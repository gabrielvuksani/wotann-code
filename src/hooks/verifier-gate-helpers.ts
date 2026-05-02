/**
 * VerifierGate hook payload helpers.
 *
 * Round 63+M4: the VerifierGate HookEvent surfaces an `AggregateVerdict`
 * to subscribed plugins immediately AFTER the verifier engine has
 * judged a turn but BEFORE the runtime acts on the verdict (surface /
 * revise-once / block). Plugins can use the payload to:
 *
 *   - Stream the verdict to an observability sink (Grafana, Datadog).
 *   - Record audit trails of every verifier decision.
 *   - Augment / cross-check the verdict with their own checks.
 *   - Emit notifications when a `rejected` verdict crosses a threshold.
 *
 * Pulling the payload-building out of `runtime.ts` lets us:
 *
 *   - Keep `runtime.ts` to a single readable wire site (one helper call,
 *     one fire, one try/catch).
 *   - Test the cloning / serialization logic against the algorithm
 *     directly, without standing up a full runtime.
 *   - Encapsulate the readonly-array clone discipline in one place
 *     (every consumer sees the same plain-object shape regardless of
 *     whether the verdict came from a real engine or a fake one).
 *
 * QB#7 per-call state: nothing is module-global. Every helper call
 * builds a fresh payload object that the engine consumer can mutate
 * without aliasing the caller's verdict.
 *
 * Immutability discipline: the verdict's `perStrategy` array is
 * `readonly StrategyVerdict[]`. We deep-clone via `[...verdict.perStrategy]`
 * + spread on each entry so the payload object passed to hooks is a
 * plain, mutable JavaScript object — handlers that re-serialize (e.g.
 * post to a webhook) won't get tripped by `Object.isFrozen` or
 * structured-clone-incompat readonly markers from TypeScript.
 */

import type { AggregateVerdict, VerifierAction } from "../verification/types.js";
import type { HookPayload } from "./engine.js";

/**
 * Inputs for building a VerifierGate hook payload. Mirrors the data
 * available at the runtime wire site (post `engine.judge()`).
 */
export interface VerifierGatePayloadInput {
  readonly verdict: AggregateVerdict;
  readonly sessionId: string;
  readonly turnId: string;
  /** The user task that was judged (optional — only included if non-empty). */
  readonly userTask?: string;
  /** The primary response that was judged (optional — only included if non-empty). */
  readonly primaryResponse?: string;
  /**
   * The decided VerifierAction (surface / revise-once / block / noop).
   * Optional — included when the runtime has already mapped the verdict
   * to an action so subscribers can see the full decision in one fire.
   */
  readonly decidedAction?: VerifierAction;
}

/**
 * Plain (mutable) snapshot of an AggregateVerdict, suitable for
 * embedding in a hook payload. Kept structurally identical to
 * AggregateVerdict but without `readonly` markers so handlers can
 * round-trip through JSON / structured-clone without issue.
 */
export interface PlainVerdictSnapshot {
  verdict: AggregateVerdict["verdict"];
  score: number;
  perStrategy: Array<{
    strategy: string;
    verdict: string;
    confidence: number;
    reasoning: string;
    concerns: string[];
    suggestedRevision?: string;
    durationMs: number;
    judgeError?: string;
  }>;
  suggestedRevision?: string;
  bypassed: boolean;
  totalDurationMs: number;
}

/**
 * Deep-clone an AggregateVerdict into a plain object. Strips the
 * TypeScript `readonly` markers (which are erased at runtime but can
 * still trip handlers that walk the object via Reflect / structured
 * clone) and copies the `perStrategy` array entry-by-entry so the
 * caller's verdict can't be aliased through the payload.
 *
 * QB#7: per-call state — every invocation produces a fresh object.
 */
export function snapshotVerdict(verdict: AggregateVerdict): PlainVerdictSnapshot {
  return {
    verdict: verdict.verdict,
    score: verdict.score,
    perStrategy: verdict.perStrategy.map((s) => ({
      strategy: s.strategy,
      verdict: s.verdict,
      confidence: s.confidence,
      reasoning: s.reasoning,
      concerns: [...s.concerns],
      ...(s.suggestedRevision !== undefined ? { suggestedRevision: s.suggestedRevision } : {}),
      durationMs: s.durationMs,
      ...(s.judgeError !== undefined ? { judgeError: s.judgeError } : {}),
    })),
    ...(verdict.suggestedRevision !== undefined
      ? { suggestedRevision: verdict.suggestedRevision }
      : {}),
    bypassed: verdict.bypassed,
    totalDurationMs: verdict.totalDurationMs,
  };
}

/**
 * Plain snapshot of a VerifierAction, also `readonly`-stripped.
 */
export type PlainActionSnapshot =
  | { kind: "surface"; warningText: string }
  | { kind: "revise-once"; correctionPrompt: string }
  | { kind: "block"; reason: string }
  | { kind: "noop" };

export function snapshotAction(action: VerifierAction): PlainActionSnapshot {
  switch (action.kind) {
    case "surface":
      return { kind: "surface", warningText: action.warningText };
    case "revise-once":
      return { kind: "revise-once", correctionPrompt: action.correctionPrompt };
    case "block":
      return { kind: "block", reason: action.reason };
    case "noop":
      return { kind: "noop" };
  }
}

/**
 * Build the `HookPayload` for a `VerifierGate` fire. Three pieces of
 * structured data are exposed to the subscribed handler:
 *
 *   - `event: "VerifierGate"` — the discriminant.
 *   - `sessionId` / `timestamp` — the standard payload metadata.
 *   - `toolInput` — the structured payload field. Carries:
 *       * `verdict`         (PlainVerdictSnapshot)
 *       * `sessionId`/`turnId` (so handlers don't have to dig)
 *       * `userTask`        (when non-empty)
 *       * `primaryResponse` (when non-empty)
 *       * `decidedAction`   (PlainActionSnapshot, when supplied)
 *   - `content` — a short human-readable summary string. Lets simple
 *     filtering hooks (regex over content) apply against the verdict
 *     without having to introspect `toolInput`.
 *
 * `content` mirrors the convention used by other producers (e.g.
 * `PreCompact` passes `${stage}:${messages}`). Keeps the payload
 * shape uniform across events.
 */
export function buildVerifierGatePayload(input: VerifierGatePayloadInput): HookPayload {
  const verdictSnap = snapshotVerdict(input.verdict);
  const actionSnap =
    input.decidedAction !== undefined ? snapshotAction(input.decidedAction) : undefined;

  const toolInput: Record<string, unknown> = {
    verdict: verdictSnap,
    sessionId: input.sessionId,
    turnId: input.turnId,
  };
  if (input.userTask !== undefined && input.userTask.length > 0) {
    toolInput["userTask"] = input.userTask;
  }
  if (input.primaryResponse !== undefined && input.primaryResponse.length > 0) {
    toolInput["primaryResponse"] = input.primaryResponse;
  }
  if (actionSnap !== undefined) {
    toolInput["decidedAction"] = actionSnap;
  }

  // Short summary for content-regex consumers.
  const concernCount = verdictSnap.perStrategy.reduce((acc, s) => acc + s.concerns.length, 0);
  const content =
    `verdict=${verdictSnap.verdict} ` +
    `score=${verdictSnap.score.toFixed(2)} ` +
    `bypassed=${verdictSnap.bypassed ? "1" : "0"} ` +
    `strategies=${verdictSnap.perStrategy.length} ` +
    `concerns=${concernCount}`;

  return {
    event: "VerifierGate",
    toolInput,
    content,
    sessionId: input.sessionId,
    timestamp: Date.now(),
  };
}
