import { describe, it, expect } from "vitest";
import {
  InMemoryRedirectChannel,
  runAgent,
  type AgentEvent,
  type RedirectChannel,
} from "../../src/core/runtime-agent-loop.js";
import { defineInputGuardrail, defineToolGuardrail } from "../../src/guardrails/tripwire.js";
import type { StreamChunk } from "../../src/providers/types.js";
import type { WotannQueryOptions } from "../../src/core/types.js";

/**
 * Scripted fake query() — yields one pre-canned StreamChunk[] per
 * iteration. Real async-generator behavior (no mocking framework):
 * exercises runAgent's actual control flow.
 */
function fakeQuery(turns: StreamChunk[][]) {
  let call = 0;
  const seen: WotannQueryOptions[] = [];
  async function* query(opts: WotannQueryOptions): AsyncGenerator<StreamChunk> {
    seen.push(opts);
    const turn = turns[call] ?? [{ type: "done", content: "" }];
    call++;
    for (const c of turn) yield c;
  }
  return { query, callCount: () => call, seen: () => seen };
}

describe("runtime-agent-loop runAgent", () => {
  it("passes chunks through and stops after one iteration when no tool_use", async () => {
    const fq = fakeQuery([
      [
        { type: "text", content: "hello world" },
        { type: "done", content: "" },
      ],
    ]);

    const out: AgentEvent[] = [];
    for await (const ev of runAgent({
      prompt: "hi",
      context: [],
      query: fq.query,
      executeTool: async () => "unused",
    })) {
      out.push(ev);
    }

    expect(fq.callCount()).toBe(1);
    expect(
      out.some((c) => "type" in c && c.type === "text" && c.content === "hello world"),
    ).toBe(true);
  });

  it("executes the requested tool and re-queries until no tool_use", async () => {
    const fq = fakeQuery([
      [
        { type: "text", content: "checking" },
        {
          type: "tool_use",
          content: "",
          toolName: "Bash",
          toolCallId: "call_1",
          toolInput: { command: "ls" },
        },
        { type: "done", content: "" },
      ],
      [
        { type: "text", content: "done: file.txt" },
        { type: "done", content: "" },
      ],
    ]);
    const executed: Array<{ name: string; input: Record<string, unknown> }> = [];

    const out: AgentEvent[] = [];
    for await (const ev of runAgent({
      prompt: "list files",
      context: [],
      query: fq.query,
      executeTool: async (name, input) => {
        executed.push({ name, input });
        return "file.txt";
      },
    })) {
      out.push(ev);
    }

    expect(fq.callCount()).toBe(2);
    expect(executed).toEqual([{ name: "Bash", input: { command: "ls" } }]);
    expect(
      out.some((c) => "type" in c && c.type === "text" && c.content === "done: file.txt"),
    ).toBe(true);
    // The second query() must see the grown context: assistant text +
    // assistant tool-call + tool result (codex function_call round-trip).
    const secondCtx = fq.seen()[1]?.context ?? [];
    expect(secondCtx.some((m) => m.role === "user" && m.content === "list files")).toBe(true);
    expect(secondCtx.some((m) => m.role === "tool" && m.toolCallId === "call_1")).toBe(true);
    expect(
      secondCtx.some((m) => m.role === "assistant" && m.toolCallId === "call_1"),
    ).toBe(true);
  });

  it("stops at maxIterations even if the model keeps requesting tools", async () => {
    // Every turn asks for a tool again — without the cap this loops forever.
    const infiniteToolTurn: StreamChunk[] = [
      { type: "tool_use", content: "", toolName: "Bash", toolCallId: "c", toolInput: {} },
      { type: "done", content: "" },
    ];
    const fq = fakeQuery(Array.from({ length: 50 }, () => infiniteToolTurn));

    for await (const _ev of runAgent({
      prompt: "loop",
      context: [],
      maxIterations: 3,
      query: fq.query,
      executeTool: async () => "again",
    })) {
      void _ev;
    }

    expect(fq.callCount()).toBe(3);
  });

  it("stops mid-loop when the AbortSignal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const fq = fakeQuery([
      [
        { type: "tool_use", content: "", toolName: "Bash", toolCallId: "c", toolInput: {} },
        { type: "done", content: "" },
      ],
      [{ type: "text", content: "should not reach" }],
    ]);

    const out: AgentEvent[] = [];
    for await (const ev of runAgent({
      prompt: "x",
      context: [],
      signal: controller.signal,
      query: fq.query,
      executeTool: async () => "nope",
    })) {
      out.push(ev);
    }

    // First query() runs but the loop must not re-query after abort.
    expect(fq.callCount()).toBe(1);
    expect(out.some((c) => "content" in c && c.content === "should not reach")).toBe(false);
  });

  it("emits an iteration_start control event before each model turn", async () => {
    const fq = fakeQuery([
      [
        { type: "tool_use", content: "", toolName: "Bash", toolCallId: "c", toolInput: {} },
        { type: "done", content: "" },
      ],
      [
        { type: "text", content: "final" },
        { type: "done", content: "" },
      ],
    ]);

    const events: Array<Record<string, unknown>> = [];
    for await (const ev of runAgent({
      prompt: "x",
      context: [],
      query: fq.query,
      executeTool: async () => "r",
    })) {
      events.push(ev as unknown as Record<string, unknown>);
    }

    const starts = events.filter((e) => e.kind === "iteration_start");
    expect(starts.length).toBe(2);
    expect(starts[0]).toMatchObject({ kind: "iteration_start", iteration: 1 });
    expect(starts[1]).toMatchObject({ kind: "iteration_start", iteration: 2 });
    // Passthrough StreamChunks must still flow (they have `type`, not `kind`).
    expect(events.some((e) => e.type === "text" && e.content === "final")).toBe(true);
  });

  it("emits a tool_result control event after each tool execution", async () => {
    const fq = fakeQuery([
      [
        { type: "tool_use", content: "", toolName: "Bash", toolCallId: "c1", toolInput: { cmd: "ls" } },
        { type: "done", content: "" },
      ],
      [
        { type: "text", content: "ok" },
        { type: "done", content: "" },
      ],
    ]);

    const events: Array<Record<string, unknown>> = [];
    for await (const ev of runAgent({
      prompt: "x",
      context: [],
      query: fq.query,
      executeTool: async () => "RESULT-XYZ",
    })) {
      events.push(ev as unknown as Record<string, unknown>);
    }

    const results = events.filter((e) => e.kind === "tool_result");
    expect(results.length).toBe(1);
    expect(results[0]).toMatchObject({
      kind: "tool_result",
      toolCallId: "c1",
      toolName: "Bash",
      result: "RESULT-XYZ",
    });
    // tool_result must be emitted AFTER the originating tool_use chunk.
    const useIdx = events.findIndex((e) => e.type === "tool_use");
    const resIdx = events.findIndex((e) => e.kind === "tool_result");
    expect(useIdx).toBeGreaterThanOrEqual(0);
    expect(resIdx).toBeGreaterThan(useIdx);
  });

  it("corrects common malformed tool inputs before guardrails and execution", async () => {
    const fq = fakeQuery([
      [
        { type: "tool_use", content: "", toolName: "Bash", toolCallId: "c1", toolInput: { cmd: "pwd" } },
        { type: "done", content: "" },
      ],
      [{ type: "done", content: "" }],
    ]);
    const executed: Record<string, unknown>[] = [];

    for await (const _ev of runAgent({
      prompt: "run pwd",
      context: [],
      query: fq.query,
      executeTool: async (_name, input) => {
        executed.push(input);
        return "ok";
      },
    })) {
      void _ev;
    }

    expect(executed).toEqual([{ command: "pwd" }]);
  });

  it("breaks repeated identical tool-call doom loops", async () => {
    const repeatedTurn: StreamChunk[] = [
      { type: "tool_use", content: "", toolName: "Bash", toolCallId: "c", toolInput: { command: "npm test" } },
      { type: "done", content: "" },
    ];
    const fq = fakeQuery([repeatedTurn, repeatedTurn, repeatedTurn, repeatedTurn]);
    const events: AgentEvent[] = [];

    for await (const ev of runAgent({
      prompt: "fix tests",
      context: [],
      maxIterations: 8,
      query: fq.query,
      executeTool: async () => "same failure",
    })) {
      events.push(ev);
    }

    expect(fq.callCount()).toBe(3);
    expect(
      events.some(
        (event) => "type" in event && event.type === "error" && event.content.includes("Doom-loop"),
      ),
    ).toBe(true);
  });

  it("generates a stable per-turn tool id when an adapter omits toolCallId", async () => {
    const fq = fakeQuery([
      [
        { type: "tool_use", content: "", toolName: "Read", toolInput: { file_path: "x" } },
        { type: "done", content: "" },
      ],
      [{ type: "done", content: "" }],
    ]);

    const events: Array<Record<string, unknown>> = [];
    for await (const ev of runAgent({
      prompt: "x",
      context: [],
      query: fq.query,
      executeTool: async () => "ok",
    })) {
      events.push(ev as unknown as Record<string, unknown>);
    }

    expect(events.some((e) => e.kind === "tool_result" && e.toolCallId === "tool_1_1")).toBe(
      true,
    );
    const secondCtx = fq.seen()[1]?.context ?? [];
    expect(secondCtx.some((m) => m.role === "tool" && m.toolCallId === "tool_1_1")).toBe(true);
  });

  it("blocks an input guardrail before calling the model", async () => {
    const fq = fakeQuery([[{ type: "text", content: "should not run" }]]);
    const events: AgentEvent[] = [];

    for await (const ev of runAgent({
      prompt: "contains sk-secret",
      context: [],
      query: fq.query,
      executeTool: async () => "unused",
      guardrails: [
        defineInputGuardrail({
          name: "no-secrets",
          evaluate: (target) => ({
            tripwireTriggered: target.scope === "input" && target.prompt.includes("sk-"),
            message: "secret-like prompt",
          }),
        }),
      ],
    })) {
      events.push(ev);
    }

    expect(fq.callCount()).toBe(0);
    expect(events).toEqual([
      { type: "error", content: "[Guardrail] secret-like prompt", stopReason: "error" },
    ]);
  });

  it("returns a guardrail tool result without executing the blocked tool", async () => {
    const fq = fakeQuery([
      [
        {
          type: "tool_use",
          content: "",
          toolName: "Bash",
          toolCallId: "danger",
          toolInput: { command: "git push --force origin main" },
        },
        { type: "done", content: "" },
      ],
      [{ type: "done", content: "" }],
    ]);
    let executed = false;
    const events: AgentEvent[] = [];

    for await (const ev of runAgent({
      prompt: "ship it",
      context: [],
      query: fq.query,
      executeTool: async () => {
        executed = true;
        return "ran";
      },
      guardrails: [
        defineToolGuardrail({
          name: "no-force-push",
          evaluate: (target) => ({
            tripwireTriggered:
              target.scope === "tool" &&
              target.toolName === "Bash" &&
              String(target.args["command"]).includes("push --force"),
            message: "force push blocked",
          }),
        }),
      ],
    })) {
      events.push(ev);
    }

    expect(executed).toBe(false);
    expect(
      events.some(
        (event) =>
          "kind" in event &&
          event.kind === "tool_result" &&
          event.result === "[Guardrail] force push blocked",
      ),
    ).toBe(true);
    expect(fq.seen()[1]?.context.some((message) => message.content === "[Guardrail] force push blocked")).toBe(
      true,
    );
  });
});

// ── Hermes Gap 2 — interrupt-and-redirect channel ───────────────────

describe("InMemoryRedirectChannel", () => {
  it("starts empty and drains to an empty array", () => {
    const ch = new InMemoryRedirectChannel();
    expect(ch.pending).toBe(0);
    expect(ch.drain()).toEqual([]);
  });

  it("queues a non-empty message and drains it once", () => {
    const ch = new InMemoryRedirectChannel();
    ch.push("look at file X first");
    expect(ch.pending).toBe(1);
    const drained = ch.drain();
    expect(drained).toEqual(["look at file X first"]);
    expect(ch.pending).toBe(0);
    // Second drain produces nothing — channel is empty.
    expect(ch.drain()).toEqual([]);
  });

  it("trims whitespace and ignores empty / whitespace-only pushes", () => {
    const ch = new InMemoryRedirectChannel();
    ch.push("");
    ch.push("   ");
    ch.push("  use bun  ");
    expect(ch.pending).toBe(1);
    expect(ch.drain()).toEqual(["use bun"]);
  });

  it("preserves FIFO order across multiple pushes", () => {
    const ch = new InMemoryRedirectChannel();
    ch.push("a");
    ch.push("b");
    ch.push("c");
    expect(ch.drain()).toEqual(["a", "b", "c"]);
  });
});

describe("runAgent — redirect channel integration", () => {
  it("drains the channel at the iteration boundary and emits redirect_received", async () => {
    const ch = new InMemoryRedirectChannel();
    ch.push("actually, use jq instead of grep");

    const fq = fakeQuery([
      [
        { type: "text", content: "checking" },
        { type: "done", content: "" },
      ],
    ]);

    const events: AgentEvent[] = [];
    for await (const ev of runAgent({
      prompt: "find foo in the logs",
      context: [],
      redirectChannel: ch,
      query: fq.query,
      executeTool: async () => "unused",
    })) {
      events.push(ev);
    }

    const redirectEvent = events.find(
      (event) => "kind" in event && event.kind === "redirect_received",
    );
    expect(redirectEvent).toBeDefined();
    if (redirectEvent !== undefined && "kind" in redirectEvent && redirectEvent.kind === "redirect_received") {
      expect(redirectEvent.count).toBe(1);
      expect(redirectEvent.messages).toEqual(["actually, use jq instead of grep"]);
    }

    // Channel must be empty after the drain.
    expect(ch.pending).toBe(0);
  });

  it("does NOT emit redirect_received when nothing was queued", async () => {
    const ch = new InMemoryRedirectChannel();
    const fq = fakeQuery([
      [
        { type: "text", content: "hi" },
        { type: "done", content: "" },
      ],
    ]);

    const events: AgentEvent[] = [];
    for await (const ev of runAgent({
      prompt: "hi",
      context: [],
      redirectChannel: ch,
      query: fq.query,
      executeTool: async () => "unused",
    })) {
      events.push(ev);
    }
    expect(
      events.some((event) => "kind" in event && event.kind === "redirect_received"),
    ).toBe(false);
  });

  it("absorbs a mid-stream redirect by appending it as a new user turn for the NEXT query", async () => {
    // First turn requests a tool; second turn the loop drains a redirect
    // and the third turn (after tool) sees the redirect in the context.
    const fq = fakeQuery([
      [
        { type: "text", content: "" },
        {
          type: "tool_use",
          content: "",
          toolName: "Bash",
          toolCallId: "call_1",
          toolInput: { command: "echo first" },
        },
        { type: "done", content: "" },
      ],
      [
        { type: "text", content: "okay redirecting" },
        { type: "done", content: "" },
      ],
    ]);

    // Push a redirect AFTER the first iteration starts but before the
    // second iteration drains. We simulate this by pushing before the
    // generator starts and letting the second iteration's drain pick it
    // up (the channel is drained at every iteration boundary, including
    // the first — so to test the "absorbs mid-stream" case we push
    // after the first iteration has begun via a custom channel impl).
    const seen: string[] = [];
    const channel: RedirectChannel = {
      drain(): readonly string[] {
        if (seen.length === 0) {
          // First call (iteration 1): nothing queued yet.
          seen.push("call_1");
          return [];
        }
        // Second call (iteration 2): user pressed Ctrl+R mid-stream.
        seen.push("call_2");
        return ["please also check the staging env"];
      },
    };

    const events: AgentEvent[] = [];
    for await (const ev of runAgent({
      prompt: "investigate the bug",
      context: [],
      redirectChannel: channel,
      query: fq.query,
      executeTool: async () => "no output",
    })) {
      events.push(ev);
    }

    // The redirect was drained on iteration 2 (so by the SECOND model
    // query the context has the new user turn).
    expect(seen).toEqual(["call_1", "call_2"]);
    // The second query MUST have the redirect message as a user turn
    // in its context.
    const secondQueryContext = fq.seen()[1]?.context ?? [];
    expect(
      secondQueryContext.some(
        (m) => m.role === "user" && m.content === "please also check the staging env",
      ),
    ).toBe(true);
  });
});
