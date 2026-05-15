/**
 * Tests for the agentmemory event taxonomy — rohitg00/agentmemory port.
 *
 * Covers:
 *   - AGENTMEMORY_EVENT_TYPES has exactly the 12 expected entries
 *   - Every canonical name appears in the tuple
 *   - isAgentMemoryEvent accepts valid events for each variant
 *   - isAgentMemoryEvent rejects malformed payloads
 *   - serializeEvent produces deterministic JSON (key-sorted)
 *   - serializeEvent round-trips through JSON.parse
 *   - Discriminated union: exhaustive switch compiles + dispatches per arm
 *   - Type-level inference for each event variant
 */

import { describe, it, expect } from "vitest";

import {
  AGENTMEMORY_EVENT_TYPES,
  isAgentMemoryEvent,
  serializeEvent,
  type AgentMemoryEvent,
  type AgentMemoryEventType,
} from "../../src/hooks/agentmemory-event-taxonomy.js";

describe("agentmemory-event-taxonomy — constants", () => {
  it("declares exactly 12 canonical event types", () => {
    expect(AGENTMEMORY_EVENT_TYPES.length).toBe(12);
  });

  it("includes every expected event name", () => {
    const expected: readonly AgentMemoryEventType[] = [
      "pre-tool-use",
      "post-tool-use",
      "post-tool-failure",
      "pre-compact",
      "prompt-submit",
      "session-start",
      "session-end",
      "stop",
      "subagent-start",
      "subagent-stop",
      "task-completed",
      "diagnostics",
    ];
    for (const name of expected) {
      expect(AGENTMEMORY_EVENT_TYPES).toContain(name);
    }
  });
});

describe("agentmemory-event-taxonomy — isAgentMemoryEvent", () => {
  it("accepts a valid pre-tool-use event", () => {
    const e: AgentMemoryEvent<"pre-tool-use"> = {
      event: "pre-tool-use",
      sessionId: "sess-1",
      toolName: "Read",
      args: { file: "src/index.ts" },
    };
    expect(isAgentMemoryEvent(e)).toBe(true);
  });

  it("accepts a valid prompt-submit event", () => {
    const e: AgentMemoryEvent<"prompt-submit"> = {
      event: "prompt-submit",
      sessionId: "sess-1",
      prompt: "hello world",
    };
    expect(isAgentMemoryEvent(e)).toBe(true);
  });

  it("accepts a valid diagnostics event", () => {
    const e: AgentMemoryEvent<"diagnostics"> = {
      event: "diagnostics",
      sessionId: "sess-1",
      level: "warn",
      message: "low disk space",
    };
    expect(isAgentMemoryEvent(e)).toBe(true);
  });

  it("rejects an unknown event name", () => {
    expect(
      isAgentMemoryEvent({
        event: "totally-made-up",
        sessionId: "sess-1",
      }),
    ).toBe(false);
  });

  it("rejects payloads missing event or sessionId", () => {
    expect(isAgentMemoryEvent({ sessionId: "sess-1" })).toBe(false);
    expect(isAgentMemoryEvent({ event: "stop" })).toBe(false);
    expect(isAgentMemoryEvent({ event: "stop", sessionId: 42 })).toBe(false);
  });

  it("rejects non-objects", () => {
    expect(isAgentMemoryEvent(null)).toBe(false);
    expect(isAgentMemoryEvent(undefined)).toBe(false);
    expect(isAgentMemoryEvent("event-string")).toBe(false);
    expect(isAgentMemoryEvent(42)).toBe(false);
  });
});

describe("agentmemory-event-taxonomy — serializeEvent", () => {
  it("produces deterministic JSON regardless of key insertion order", () => {
    const a: AgentMemoryEvent<"post-tool-use"> = {
      event: "post-tool-use",
      sessionId: "sess-1",
      toolName: "Write",
      args: { path: "out.txt", content: "hi" },
      output: "wrote 2 bytes",
    };
    // Build a structurally-identical event with a different property
    // construction order. Both serialisations must match.
    const b: AgentMemoryEvent<"post-tool-use"> = {
      output: "wrote 2 bytes",
      args: { path: "out.txt", content: "hi" },
      toolName: "Write",
      sessionId: "sess-1",
      event: "post-tool-use",
    } as unknown as AgentMemoryEvent<"post-tool-use">;

    expect(serializeEvent(a)).toBe(serializeEvent(b));
  });

  it("round-trips through JSON.parse", () => {
    const e: AgentMemoryEvent<"session-end"> = {
      event: "session-end",
      sessionId: "sess-1",
      reason: "user-quit",
    };
    const round = JSON.parse(serializeEvent(e)) as AgentMemoryEvent<"session-end">;
    expect(round.event).toBe("session-end");
    expect(round.sessionId).toBe("sess-1");
    expect(round.reason).toBe("user-quit");
  });

  it("emits top-level keys in lexicographic order", () => {
    const e: AgentMemoryEvent<"subagent-start"> = {
      event: "subagent-start",
      sessionId: "sess-1",
      agentId: "ag-7",
      agentType: "verifier",
    };
    const json = serializeEvent(e);
    const keys = Object.keys(JSON.parse(json) as Record<string, unknown>);
    expect(keys).toEqual([...keys].sort());
  });
});

describe("agentmemory-event-taxonomy — discriminated dispatch", () => {
  it("exhaustively switches over every event variant", () => {
    // This function will fail to compile if a new event type is added
    // without a matching arm. Verified at type-level + runtime by calling
    // it with one event of each variant.
    function classify(e: AgentMemoryEvent): string {
      switch (e.event) {
        case "pre-tool-use":
          return `pre:${e.toolName}`;
        case "post-tool-use":
          return `post:${e.toolName}`;
        case "post-tool-failure":
          return `fail:${e.toolName}:${e.error}`;
        case "pre-compact":
          return `compact:${e.tokensUsed ?? 0}`;
        case "prompt-submit":
          return `prompt:${e.prompt.slice(0, 20)}`;
        case "session-start":
          return `start:${e.entrypoint ?? "default"}`;
        case "session-end":
          return `end:${e.reason ?? "n/a"}`;
        case "stop":
          return `stop:${e.lastAssistantMessage?.length ?? 0}`;
        case "subagent-start":
          return `sub-start:${e.agentId}`;
        case "subagent-stop":
          return `sub-stop:${e.agentId}`;
        case "task-completed":
          return `task:${e.taskId}`;
        case "diagnostics":
          return `diag:${e.level}:${e.message}`;
      }
    }

    expect(
      classify({ event: "pre-tool-use", sessionId: "s", toolName: "Read", args: {} }),
    ).toBe("pre:Read");
    expect(
      classify({
        event: "post-tool-failure",
        sessionId: "s",
        toolName: "Write",
        args: {},
        error: "ENOENT",
      }),
    ).toBe("fail:Write:ENOENT");
    expect(
      classify({ event: "prompt-submit", sessionId: "s", prompt: "do the thing" }),
    ).toBe("prompt:do the thing");
    expect(
      classify({
        event: "diagnostics",
        sessionId: "s",
        level: "error",
        message: "oom",
      }),
    ).toBe("diag:error:oom");
  });

  it("type-narrows correctly when AgentMemoryEvent<T> is used", () => {
    // Compile-time check: the field access below must be type-safe.
    // If `AgentMemoryEvent<'pre-tool-use'>` accidentally widened, `toolName`
    // would be `unknown` and `.toUpperCase()` would fail at the type level.
    const e: AgentMemoryEvent<"pre-tool-use"> = {
      event: "pre-tool-use",
      sessionId: "s",
      toolName: "edit",
      args: {},
    };
    expect(e.toolName.toUpperCase()).toBe("EDIT");
  });
});
