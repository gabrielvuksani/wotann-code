/**
 * safe-execute — Composer that wires four previously-museum modules
 * (action-repertoire, confidence-gate, coordinate-scaling, action-replay)
 * into a single "execute one computer-use action with all guardrails"
 * API. Every step in this pipeline used to require callers to import
 * each of those modules separately; many callers skipped one or more
 * and lost the safety net.
 *
 * Pipeline order (each step is short-circuit):
 *   1. validateAction()       → rejects malformed action shapes
 *   2. inferSensitivity()     → tags the action's risk class
 *   3. gateAction()           → execute / ask-user / abort
 *   4. remap coordinates      → downscaled-view → real-screen
 *   5. executor.execute()     → platform-bindings dispatch (injected)
 *   6. appendStep()           → record into ReplaySession
 *
 * Vendor-agnostic by construction: the executor is injected so any
 * driver-contract implementation (mac/linux/windows/browser/iOS) can
 * use the same composer.
 *
 * Quality bars:
 *   - QB#1 immutable: input + outputs are readonly; session is
 *     replaced (not mutated) at every step
 *   - QB#3 honest stub: returns a tagged decision union; never throws
 *   - QB#7 stateless: caller threads ReplaySession through; module
 *     itself holds no state
 *   - QB#11 sibling-site: composes existing modules verbatim — does
 *     NOT reimplement validation / gating / scaling / replay
 *   - QB#19 zombie-free: this is the runtime caller that wires
 *     action-repertoire + confidence-gate + coordinate-scaling +
 *     action-replay in production code paths (kairos-rpc CU
 *     handlers + computer-agent step loop)
 */

import { validateAction, type AtomicAction, type Coordinate } from "./action-repertoire.js";
import {
  gateAction,
  inferSensitivity,
  type ActionSensitivity,
  type GateConfig,
  type GateDecision,
  DEFAULT_GATE_CONFIG,
} from "./confidence-gate.js";
import { remapToScreen, remapRegionToScreen, type ScaleContext } from "./coordinate-scaling.js";
import { appendStep, type ActionExecutor, type ReplaySession } from "./action-replay.js";

// ── Public types ─────────────────────────────────────────────────────

export interface SafeExecuteRequest {
  /** Untyped action emitted by the model — validated inline. */
  readonly action: unknown;
  /** Confidence in [0,1] from element-resolver / vision classifier. */
  readonly confidence: number;
  /** Optional override of the inferred sensitivity. */
  readonly sensitivity?: ActionSensitivity;
  /** When provided, all coordinates are remapped before dispatch. */
  readonly scale?: ScaleContext;
  /** Replay session to append steps onto. */
  readonly session: ReplaySession;
  /** Per-call executor (platform-bindings, browser-driver, etc.). */
  readonly executor: ActionExecutor;
  /** Per-call user-confirm function for ask-user verdicts. */
  readonly confirm?: () => Promise<boolean>;
  /** Override for gate thresholds. Defaults to DEFAULT_GATE_CONFIG. */
  readonly gateConfig?: GateConfig;
}

export type SafeExecuteOutcome =
  | {
      readonly status: "executed";
      readonly action: AtomicAction;
      readonly outcome: string;
      readonly session: ReplaySession;
      readonly decision: GateDecision;
    }
  | {
      readonly status: "skipped";
      readonly action: AtomicAction;
      readonly reason: string;
      readonly session: ReplaySession;
      readonly decision: GateDecision;
    }
  | {
      readonly status: "rejected";
      readonly reason: string;
      readonly session: ReplaySession;
    };

// ── Internal helpers ─────────────────────────────────────────────────

/**
 * Apply coordinate scaling to any geometry fields the action carries.
 * Returns a NEW action with remapped coordinates — original is not
 * mutated. Actions without geometry pass through unchanged.
 */
function withScaledCoordinates(action: AtomicAction, scale: ScaleContext): AtomicAction {
  const remap = (p: Coordinate): Coordinate => {
    const r = remapToScreen(p, scale);
    return r.ok ? r.value : p;
  };
  switch (action.type) {
    case "click":
    case "double_click":
    case "right_click":
      return { ...action, at: remap(action.at) };
    case "scroll":
      return { ...action, at: remap(action.at) };
    case "drag":
      return {
        ...action,
        path: action.path.map(remap),
      };
    case "mouse_move":
      return { ...action, to: remap(action.to) };
    case "take_screenshot": {
      if (action.region === undefined) return action;
      const r = remapRegionToScreen(action.region, scale);
      return r.ok ? { ...action, region: r.value } : action;
    }
    case "zoom": {
      const r = remapRegionToScreen(action.region, scale);
      return r.ok ? { ...action, region: r.value } : action;
    }
    default:
      return action;
  }
}

// ── Public API ───────────────────────────────────────────────────────

/**
 * Execute a single proposed action through the full guardrail pipeline.
 * Returns one of three terminal states:
 *   - executed → step was dispatched and recorded
 *   - skipped  → step was gated to ask-user and the user declined,
 *                or ask-user with no confirm fn provided
 *   - rejected → action shape was malformed OR confidence-gate
 *                aborted before reaching executor
 *
 * Always returns the (possibly updated) ReplaySession so callers can
 * thread it through their own loop without mutation.
 */
export async function safeExecute(req: SafeExecuteRequest): Promise<SafeExecuteOutcome> {
  // 1. Validate action shape.
  const v = validateAction(req.action);
  if (!v.ok) {
    return { status: "rejected", reason: `validation: ${v.error}`, session: req.session };
  }
  let action = v.action;

  // 2. Sensitivity classification (caller override > inferred default).
  const sensitivity: ActionSensitivity = req.sensitivity ?? inferSensitivity(action.type);

  // 3. Confidence gate.
  const decision = gateAction(
    { type: action.type, sensitivity },
    req.confidence,
    req.gateConfig ?? DEFAULT_GATE_CONFIG,
  );

  if (decision.verdict === "abort") {
    const sess = appendStep(req.session, action, `aborted: ${decision.reason}`);
    return { status: "skipped", action, reason: decision.reason, session: sess, decision };
  }

  if (decision.verdict === "ask-user") {
    if (!req.confirm) {
      const sess = appendStep(req.session, action, `gated:no-confirm-fn`);
      return {
        status: "skipped",
        action,
        reason: "ask-user decision received but no confirm function provided",
        session: sess,
        decision,
      };
    }
    const ok = await req.confirm();
    if (!ok) {
      const sess = appendStep(req.session, action, `user-declined`);
      return {
        status: "skipped",
        action,
        reason: "user declined confirmation",
        session: sess,
        decision,
      };
    }
    // fall through to execute
  }

  // 4. Coordinate remap (only if scale context provided).
  if (req.scale) {
    action = withScaledCoordinates(action, req.scale);
  }

  // 5. Executor dispatch.
  let outcome: string;
  try {
    const r = await req.executor.execute(action);
    outcome = r.error ? `error: ${r.error}` : r.outcome;
  } catch (err) {
    outcome = `error: ${err instanceof Error ? err.message : String(err)}`;
  }

  // 6. Replay record.
  const session = appendStep(req.session, action, outcome);

  return {
    status: "executed",
    action,
    outcome,
    session,
    decision,
  };
}
