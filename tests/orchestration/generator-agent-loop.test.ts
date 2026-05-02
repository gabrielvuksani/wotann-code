import { describe, expect, it } from "vitest";

import {
  runGeneratorAgentLoop,
  collectLoopEvents,
  type LLMRunner,
  type ToolDispatcher,
  type LoopEvent,
  type LLMTurnResponse,
} from "../../src/orchestration/generator-agent-loop.js";

/**
 * Build a fake LLM that returns a scripted sequence of responses, one
 * per turn. After the script is exhausted, returns an empty response
 * (which the loop interprets as NO_TOOL_CALLS).
 */
function scriptedLLM(turns: readonly LLMTurnResponse[]): LLMRunner {
  let index = 0;
  return async () => {
    const response = turns[index] ?? { toolCalls: [] };
    index++;
    return response;
  };
}

/** Build a dispatcher that returns canned outcomes by tool name. */
function tableDispatcher(
  table: Readonly<Record<string, (args: Readonly<Record<string, unknown>>) => {
    readonly data: unknown;
    readonly nextPrompt?: string;
    readonly shouldExit?: boolean;
  }>>,
): ToolDispatcher {
  return async (request) => {
    const handler = table[request.toolName];
    if (!handler) {
      return { data: null, nextPrompt: `unknown tool: ${request.toolName}` };
    }
    return handler(request.args);
  };
}

describe("runGeneratorAgentLoop", () => {
  it("emits turn_start at the beginning of every turn", async () => {
    const { events } = await collectLoopEvents({
      userInput: "hi",
      llm: scriptedLLM([{ toolCalls: [] }]),
      dispatch: tableDispatcher({}),
    });
    const turnStarts = events.filter((e) => e.kind === "turn_start");
    expect(turnStarts).toHaveLength(1);
    expect(turnStarts[0]).toEqual({ kind: "turn_start", turn: 1 });
  });

  it("exits NO_TOOL_CALLS when the model returns no tool calls", async () => {
    const { events, reason } = await collectLoopEvents({
      userInput: "done",
      llm: scriptedLLM([{ toolCalls: [], content: "all done" }]),
      dispatch: tableDispatcher({}),
    });
    expect(reason).toBe("NO_TOOL_CALLS");
    const lastExit = events[events.length - 1];
    expect(lastExit?.kind).toBe("exit");
    if (lastExit?.kind === "exit") expect(lastExit.reason).toBe("NO_TOOL_CALLS");
  });

  it("emits model_response when the model returns content", async () => {
    const { events } = await collectLoopEvents({
      userInput: "hi",
      llm: scriptedLLM([{ toolCalls: [], content: "thinking..." }]),
      dispatch: tableDispatcher({}),
    });
    const modelResponses = events.filter((e) => e.kind === "model_response");
    expect(modelResponses).toHaveLength(1);
    if (modelResponses[0]?.kind === "model_response") {
      expect(modelResponses[0].content).toBe("thinking...");
    }
  });

  it("dispatches tool calls sequentially and yields events for each", async () => {
    const { events, reason } = await collectLoopEvents({
      userInput: "hi",
      llm: scriptedLLM([
        {
          toolCalls: [
            { id: "1", toolName: "read", args: { path: "a.ts" } },
            { id: "2", toolName: "read", args: { path: "b.ts" } },
          ],
        },
        { toolCalls: [] },
      ]),
      dispatch: tableDispatcher({
        read: (args) => ({ data: `content of ${String(args["path"])}`, nextPrompt: "next" }),
      }),
    });
    const dispatches = events.filter((e) => e.kind === "tool_dispatch");
    const results = events.filter((e) => e.kind === "tool_result");
    expect(dispatches).toHaveLength(2);
    expect(results).toHaveLength(2);
    expect(reason).toBe("NO_TOOL_CALLS");
  });

  it("exits EXITED when a tool returns shouldExit=true", async () => {
    const { events, reason } = await collectLoopEvents({
      userInput: "hi",
      llm: scriptedLLM([
        {
          toolCalls: [
            { id: "1", toolName: "stop", args: {} },
            { id: "2", toolName: "should_not_run", args: {} },
          ],
        },
      ]),
      dispatch: tableDispatcher({
        stop: () => ({ data: "exit-payload", shouldExit: true }),
        should_not_run: () => ({ data: "boom" }),
      }),
    });
    expect(reason).toBe("EXITED");
    // Only the first tool ran.
    expect(events.filter((e) => e.kind === "tool_dispatch")).toHaveLength(1);
    const exit = events[events.length - 1];
    if (exit?.kind === "exit") {
      expect(exit.reason).toBe("EXITED");
      expect(exit.data).toBe("exit-payload");
    }
  });

  it("exits CURRENT_TASK_DONE when a tool returns no nextPrompt", async () => {
    const { reason } = await collectLoopEvents({
      userInput: "hi",
      llm: scriptedLLM([
        {
          toolCalls: [{ id: "1", toolName: "complete", args: {} }],
        },
      ]),
      dispatch: tableDispatcher({
        complete: () => ({ data: "ok" }),
      }),
    });
    expect(reason).toBe("CURRENT_TASK_DONE");
  });

  it("respects maxTurns and exits MAX_TURNS_EXCEEDED", async () => {
    // LLM that always returns one tool call asking to continue.
    const llm: LLMRunner = async () => ({
      toolCalls: [{ id: "1", toolName: "again", args: {} }],
    });
    const { reason } = await collectLoopEvents({
      userInput: "hi",
      llm,
      dispatch: tableDispatcher({
        again: () => ({ data: null, nextPrompt: "keep going" }),
      }),
      maxTurns: 3,
    });
    expect(reason).toBe("MAX_TURNS_EXCEEDED");
  });

  it("turnEndCallback can rewrite the next prompt", async () => {
    const captured: string[] = [];
    let turnIndex = 0;
    const llm: LLMRunner = async ({ userInput }) => {
      captured.push(userInput);
      turnIndex++;
      if (turnIndex < 3) {
        return { toolCalls: [{ id: String(turnIndex), toolName: "step", args: {} }] };
      }
      return { toolCalls: [] };
    };
    await collectLoopEvents({
      userInput: "start",
      llm,
      dispatch: tableDispatcher({
        step: () => ({ data: null, nextPrompt: "raw" }),
      }),
      turnEndCallback: ({ proposedNextPrompt }) => `wrapped(${proposedNextPrompt})`,
    });
    // Turn 1 sees "start", turn 2 sees the wrapped prompt, turn 3 sees wrapped again.
    expect(captured[0]).toBe("start");
    expect(captured[1]).toBe("wrapped(raw)");
    expect(captured[2]).toBe("wrapped(raw)");
  });

  it("turnEndCallback returning null terminates the loop early", async () => {
    const llm: LLMRunner = async () => ({
      toolCalls: [{ id: "1", toolName: "step", args: {} }],
    });
    const { reason } = await collectLoopEvents({
      userInput: "start",
      llm,
      dispatch: tableDispatcher({
        step: () => ({ data: null, nextPrompt: "again" }),
      }),
      turnEndCallback: () => null,
    });
    expect(reason).toBe("CURRENT_TASK_DONE");
  });

  it("observeTurn fires per-turn with full history entry", async () => {
    const observed: number[] = [];
    let turn = 0;
    const llm: LLMRunner = async () => {
      turn++;
      if (turn < 2) return { toolCalls: [{ id: "x", toolName: "step", args: {} }] };
      return { toolCalls: [] };
    };
    await collectLoopEvents({
      userInput: "start",
      llm,
      dispatch: tableDispatcher({
        step: () => ({ data: null, nextPrompt: "next" }),
      }),
      observeTurn: (entry) => observed.push(entry.turn),
    });
    expect(observed).toEqual([1, 2]);
  });

  it("history is passed to llm on every turn", async () => {
    const seenHistoryLengths: number[] = [];
    let turn = 0;
    const llm: LLMRunner = async ({ history }) => {
      seenHistoryLengths.push(history.length);
      turn++;
      if (turn < 3) return { toolCalls: [{ id: "x", toolName: "step", args: {} }] };
      return { toolCalls: [] };
    };
    await collectLoopEvents({
      userInput: "go",
      llm,
      dispatch: tableDispatcher({
        step: () => ({ data: null, nextPrompt: "next" }),
      }),
    });
    expect(seenHistoryLengths).toEqual([0, 1, 2]);
  });

  it("two concurrent loops do not share state (QB#7)", async () => {
    const events1: LoopEvent[] = [];
    const events2: LoopEvent[] = [];
    const llm: LLMRunner = async () => ({ toolCalls: [] });
    const dispatch = tableDispatcher({});
    const iter1 = runGeneratorAgentLoop({ userInput: "a", llm, dispatch });
    const iter2 = runGeneratorAgentLoop({ userInput: "b", llm, dispatch });
    for (let i = 0; i < 5; i++) {
      const r1 = await iter1.next();
      const r2 = await iter2.next();
      if (!r1.done) events1.push(r1.value);
      if (!r2.done) events2.push(r2.value);
      if (r1.done && r2.done) break;
    }
    // Both got their own turn_start.
    expect(events1.find((e) => e.kind === "turn_start")).toBeDefined();
    expect(events2.find((e) => e.kind === "turn_start")).toBeDefined();
  });
});
