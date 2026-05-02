/**
 * Paused-state machine — Operator paused-handback pattern.
 *
 * WHAT
 *   When an agent needs human input mid-task (Operator/OpenAI's
 *   "handback to user" model), it should not silently block. Instead,
 *   it transitions into an explicit `paused_awaiting_input` state with
 *   a structured reason. The user provides input, and the agent
 *   resumes.
 *
 * THIS MODULE
 *   Pure data + pure transitions. The state itself is an immutable
 *   value; every transition returns a NEW state. No I/O, no globals,
 *   no module-level mutation. Two concurrent agents can each thread
 *   their own state through these functions without interference.
 *
 *   Transitions enforce legal moves at the type level: you cannot
 *   `resumeWithInput` a state that is not in `paused_awaiting_input`,
 *   and the runtime guards against it too.
 *
 * REFERENCE
 *   Round 58 competitor analysis — OpenAI Operator paused-handback.
 */

// -- Types -------------------------------------------------------------------

export type AgentStatus = "running" | "paused" | "paused_awaiting_input" | "completed" | "failed";

/**
 * The full agent state. `pauseReason` is meaningful only when
 * `status === "paused_awaiting_input"`. `lastInput` records the most
 * recent resume payload for audit / replay.
 */
export interface AgentState {
  readonly status: AgentStatus;
  readonly pauseReason: string | null;
  readonly lastInput: string | null;
  readonly transitionCount: number;
}

/**
 * Construct a fresh agent state.
 */
export function makeAgentState(): AgentState {
  return Object.freeze({
    status: "running",
    pauseReason: null,
    lastInput: null,
    transitionCount: 0,
  });
}

// -- Errors ------------------------------------------------------------------

/**
 * Returned (not thrown) when an illegal transition is attempted.
 * Following WOTANN's honest-failure-envelope quality bar (#6).
 */
export interface IllegalTransition {
  readonly ok: false;
  readonly reason: string;
  readonly fromStatus: AgentStatus;
  readonly attempted: "pauseAwaiting" | "resumeWithInput" | "cancelPause";
}

export type TransitionResult = AgentState | IllegalTransition;

// -- Pure transitions --------------------------------------------------------

/**
 * Transition into `paused_awaiting_input`. Legal only from `running`.
 *
 * @param state   current agent state
 * @param reason  human-readable reason the agent paused (e.g. "needs
 *                two-factor code", "ambiguous file path")
 * @returns       new state in `paused_awaiting_input` OR an
 *                IllegalTransition record if not in `running`
 */
export function pauseAwaiting(state: AgentState, reason: string): TransitionResult {
  if (state.status !== "running") {
    return {
      ok: false,
      reason: `cannot pause from status "${state.status}" — must be "running"`,
      fromStatus: state.status,
      attempted: "pauseAwaiting",
    };
  }
  if (typeof reason !== "string" || reason.length === 0) {
    return {
      ok: false,
      reason: "pauseAwaiting requires a non-empty reason",
      fromStatus: state.status,
      attempted: "pauseAwaiting",
    };
  }
  return Object.freeze({
    status: "paused_awaiting_input",
    pauseReason: reason,
    lastInput: state.lastInput,
    transitionCount: state.transitionCount + 1,
  });
}

/**
 * Resume from `paused_awaiting_input` back to `running`, recording
 * the user-supplied input.
 *
 * @param state  must be in `paused_awaiting_input`
 * @param input  the human-supplied resume payload (non-empty string)
 * @returns      new state in `running` with `lastInput` recorded, OR
 *               an IllegalTransition record
 */
export function resumeWithInput(state: AgentState, input: string): TransitionResult {
  if (state.status !== "paused_awaiting_input") {
    return {
      ok: false,
      reason: `cannot resume from status "${state.status}" — must be "paused_awaiting_input"`,
      fromStatus: state.status,
      attempted: "resumeWithInput",
    };
  }
  if (typeof input !== "string" || input.length === 0) {
    return {
      ok: false,
      reason: "resumeWithInput requires a non-empty input",
      fromStatus: state.status,
      attempted: "resumeWithInput",
    };
  }
  return Object.freeze({
    status: "running",
    pauseReason: null,
    lastInput: input,
    transitionCount: state.transitionCount + 1,
  });
}

/**
 * Cancel a paused state without supplying input. Transitions to
 * `failed` with the original pause reason preserved as `lastInput`
 * for audit. Legal only from `paused_awaiting_input` or `paused`.
 */
export function cancelPause(state: AgentState): TransitionResult {
  if (state.status !== "paused_awaiting_input" && state.status !== "paused") {
    return {
      ok: false,
      reason: `cannot cancel pause from status "${state.status}"`,
      fromStatus: state.status,
      attempted: "cancelPause",
    };
  }
  return Object.freeze({
    status: "failed",
    pauseReason: null,
    lastInput: state.pauseReason,
    transitionCount: state.transitionCount + 1,
  });
}

/**
 * Type guard: is the given result an IllegalTransition?
 */
export function isIllegalTransition(r: TransitionResult): r is IllegalTransition {
  return typeof (r as IllegalTransition).ok === "boolean" && (r as IllegalTransition).ok === false;
}
