/**
 * Generator Agent Loop — pure generator-driven agent harness.
 *
 * Ported from lsdefine/GenericAgent (`agent_loop.py:agent_runner_loop`):
 * the original is a Python yield-from generator that lets a caller drive
 * an LLM agent turn by turn — each yield is a chunk of UI output, each
 * tool dispatch is awaited, each turn ends with a callback that decides
 * whether to terminate or feed the next prompt back in.
 *
 * Why this matters: most agent loops in this repo are imperative
 * (coordinator.ts, autonomous.ts, long-horizon-orchestrator.ts) and
 * produce side effects internally. This adapter keeps the *iteration*
 * pure — the iterator yields {@link StepOutcome} values, the *caller*
 * threads I/O. That makes:
 *   - Pause/resume trivial (just stop iterating)
 *   - Test fixtures dead simple (no LLM mocks, just feed responses)
 *   - Composition with existing context-shrinkers automatic (the caller
 *     can run shrinkTranscript() between turns without poking inside
 *     this module)
 *
 * Quality bars:
 *   - QB#7: every state lives in the closure created by
 *     {@link runGeneratorAgentLoop} — no module-globals, two concurrent
 *     loops cannot poison each other.
 *   - QB#3: when `should_exit` flips, we yield exactly one terminal
 *     outcome and stop. We never silently swallow exit reasons.
 *   - All public types are `readonly`.
 */

/** A single tool call request from the model, normalised. */
export interface ToolCallRequest {
  readonly id: string;
  readonly toolName: string;
  readonly args: Readonly<Record<string, unknown>>;
}

/** Outcome of dispatching one tool. Caller-controlled flow. */
export interface StepOutcome {
  /** Result data from the tool — fed back to the model. */
  readonly data: unknown;
  /** Optional next prompt; if absent, current task is done. */
  readonly nextPrompt?: string;
  /** Hard exit — overrides everything else. */
  readonly shouldExit?: boolean;
  /** Optional structured exit reason for telemetry. */
  readonly exitReason?: string;
}

/** Function the caller supplies to dispatch a single tool call. */
export type ToolDispatcher = (request: ToolCallRequest, turn: number) => Promise<StepOutcome>;

/** Function the caller supplies to fetch the next LLM response. */
export interface LLMTurnResponse {
  readonly toolCalls: readonly ToolCallRequest[];
  /** Plaintext content from the model (for UI display). */
  readonly content?: string;
}

export type LLMRunner = (input: {
  readonly turn: number;
  readonly userInput: string;
  readonly history: readonly LoopHistoryEntry[];
}) => Promise<LLMTurnResponse>;

/** Optional hook called after every turn — can rewrite the next prompt. */
export type TurnEndCallback = (input: {
  readonly turn: number;
  readonly response: LLMTurnResponse;
  readonly toolCalls: readonly ToolCallRequest[];
  readonly toolOutcomes: readonly StepOutcome[];
  readonly proposedNextPrompt: string;
  readonly exitReason: string | null;
}) => string | null;

/** History entry — what the caller can inspect between turns. */
export interface LoopHistoryEntry {
  readonly turn: number;
  readonly userInput: string;
  readonly response: LLMTurnResponse;
  readonly toolOutcomes: readonly StepOutcome[];
}

/** Reason the loop terminated — mirrors agent_loop.py's exit_reason dict. */
export type LoopExitReason =
  | "EXITED"
  | "CURRENT_TASK_DONE"
  | "MAX_TURNS_EXCEEDED"
  | "NO_TOOL_CALLS";

/** Shape yielded by the iterator at each step. */
export type LoopEvent =
  | { readonly kind: "turn_start"; readonly turn: number }
  | { readonly kind: "model_response"; readonly turn: number; readonly content: string }
  | { readonly kind: "tool_dispatch"; readonly turn: number; readonly request: ToolCallRequest }
  | { readonly kind: "tool_result"; readonly turn: number; readonly outcome: StepOutcome }
  | { readonly kind: "turn_end"; readonly turn: number; readonly nextPrompt: string | null }
  | { readonly kind: "exit"; readonly reason: LoopExitReason; readonly data?: unknown };

/** Configuration for {@link runGeneratorAgentLoop}. */
export interface GeneratorAgentLoopOptions {
  readonly userInput: string;
  readonly llm: LLMRunner;
  readonly dispatch: ToolDispatcher;
  readonly maxTurns?: number;
  readonly turnEndCallback?: TurnEndCallback;
  /**
   * Optional hook invoked once a turn's outcomes are aggregated, just
   * before turnEndCallback runs. Lets the caller inject middleware
   * (transcript shrinkers, cost trackers, observers) without modifying
   * this module — composition over inheritance.
   */
  readonly observeTurn?: (entry: LoopHistoryEntry) => void;
}

/**
 * Drive an agent loop as a pure async generator. The caller iterates
 * via `for await (const event of runGeneratorAgentLoop(...))` and
 * decides what to do with each event (render, log, persist).
 *
 * The iterator never throws on "expected" exits — it yields a terminal
 * `exit` event and returns. Genuine errors from `llm` or `dispatch`
 * propagate out (the caller's responsibility to catch).
 */
export async function* runGeneratorAgentLoop(
  options: GeneratorAgentLoopOptions,
): AsyncGenerator<LoopEvent, LoopExitReason, void> {
  const maxTurns = options.maxTurns ?? 40;
  const history: LoopHistoryEntry[] = [];
  let userInput = options.userInput;
  let turn = 0;

  while (turn < maxTurns) {
    turn++;
    yield { kind: "turn_start", turn };

    const response = await options.llm({
      turn,
      userInput,
      history,
    });

    if (response.content) {
      yield { kind: "model_response", turn, content: response.content };
    }

    // No tool calls — model is signalling end-of-task.
    if (response.toolCalls.length === 0) {
      const entry: LoopHistoryEntry = {
        turn,
        userInput,
        response,
        toolOutcomes: [],
      };
      history.push(entry);
      options.observeTurn?.(entry);
      yield { kind: "exit", reason: "NO_TOOL_CALLS" };
      return "NO_TOOL_CALLS";
    }

    // Dispatch each tool call sequentially. agent_loop.py walks tool calls
    // in order and breaks on the first should_exit / no-next-prompt — we
    // mirror that semantics so callers can rely on linear ordering.
    const outcomes: StepOutcome[] = [];
    const nextPrompts = new Set<string>();
    let exitData: unknown = undefined;
    let exitReason: LoopExitReason | null = null;

    for (const request of response.toolCalls) {
      yield { kind: "tool_dispatch", turn, request };
      const outcome = await options.dispatch(request, turn);
      outcomes.push(outcome);
      yield { kind: "tool_result", turn, outcome };

      if (outcome.shouldExit) {
        exitData = outcome.data;
        exitReason = "EXITED";
        break;
      }
      if (outcome.nextPrompt === undefined || outcome.nextPrompt === "") {
        // Per Python loop: empty next_prompt means CURRENT_TASK_DONE.
        exitData = outcome.data;
        exitReason = "CURRENT_TASK_DONE";
        break;
      }
      nextPrompts.add(outcome.nextPrompt);
    }

    const proposedNext = Array.from(nextPrompts).join("\n");
    const entry: LoopHistoryEntry = {
      turn,
      userInput,
      response,
      toolOutcomes: outcomes,
    };
    history.push(entry);
    options.observeTurn?.(entry);

    // Caller-supplied turn-end hook can rewrite the next prompt or
    // veto continuation by returning null. This is the place to plug
    // in transcript-shrinker, deferred-tool-filter, etc.
    const callbackResult = options.turnEndCallback?.({
      turn,
      response,
      toolCalls: response.toolCalls,
      toolOutcomes: outcomes,
      proposedNextPrompt: proposedNext,
      exitReason,
    });

    if (exitReason !== null) {
      yield { kind: "turn_end", turn, nextPrompt: null };
      yield { kind: "exit", reason: exitReason, data: exitData };
      return exitReason;
    }

    const finalNextPrompt = callbackResult !== undefined ? callbackResult : proposedNext;

    if (finalNextPrompt === null || finalNextPrompt === "") {
      yield { kind: "turn_end", turn, nextPrompt: null };
      yield { kind: "exit", reason: "CURRENT_TASK_DONE" };
      return "CURRENT_TASK_DONE";
    }

    yield { kind: "turn_end", turn, nextPrompt: finalNextPrompt };
    userInput = finalNextPrompt;
  }

  yield { kind: "exit", reason: "MAX_TURNS_EXCEEDED" };
  return "MAX_TURNS_EXCEEDED";
}

/**
 * Drain a {@link runGeneratorAgentLoop} into an array of events. Useful
 * for tests — callers that just want the final outcome can `await`
 * this and inspect `events[events.length - 1]`.
 */
export async function collectLoopEvents(
  options: GeneratorAgentLoopOptions,
): Promise<{ readonly events: readonly LoopEvent[]; readonly reason: LoopExitReason }> {
  const events: LoopEvent[] = [];
  const iter = runGeneratorAgentLoop(options);
  let result = await iter.next();
  while (!result.done) {
    events.push(result.value);
    result = await iter.next();
  }
  return { events, reason: result.value };
}
