/**
 * P0 — stable transcript message ids (the Ink <Static> committed-history
 * prerequisite). `toTranscriptMessages` must preserve each message's own
 * stable id (AgentMessage.id) and fall back to a positional id ONLY for
 * legacy/id-less messages, so the upcoming <Static> split keys rows by a
 * stable identity rather than array position.
 *
 * Regression guard: before this fix the mapper unconditionally returned
 * `msg-${i}`, discarding the assistant's real `assistantId` and re-keying
 * every row by position (which would make <Static> mis-detect emitted
 * rows on any mid-array insert).
 */
import { describe, it, expect } from "vitest";
import type { AgentMessage } from "../../../../src/core/types.js";
import { toTranscriptMessages } from "../../../../src/ui/components/v3/AppV3.js";

describe("toTranscriptMessages — stable ids (P0)", () => {
  it("preserves a message's own stable id", () => {
    const msgs: readonly AgentMessage[] = [{ id: "assistant-abc", role: "assistant", content: "hi" }];
    expect(toTranscriptMessages(msgs)[0]?.id).toBe("assistant-abc");
  });

  it("falls back to a positional id only when none is present", () => {
    const msgs: readonly AgentMessage[] = [{ role: "user", content: "q" }];
    expect(toTranscriptMessages(msgs)[0]?.id).toBe("msg-0");
  });

  it("keeps earlier rows' ids stable when a new message is appended", () => {
    const first: readonly AgentMessage[] = [{ id: "assistant-1", role: "assistant", content: "a" }];
    const grown: readonly AgentMessage[] = [...first, { id: "user-2", role: "user", content: "b" }];
    const before = toTranscriptMessages(first).map((m) => m.id);
    const after = toTranscriptMessages(grown).map((m) => m.id);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after).toEqual(["assistant-1", "user-2"]);
  });

  it("keeps the assistant's identity stable as its streamed content grows", () => {
    // Mirrors appendAssistantDelta: same id, growing content, same slot.
    const t1: readonly AgentMessage[] = [{ id: "assistant-x", role: "assistant", content: "Hel" }];
    const t2: readonly AgentMessage[] = [{ id: "assistant-x", role: "assistant", content: "Hello" }];
    expect(toTranscriptMessages(t1)[0]?.id).toBe("assistant-x");
    expect(toTranscriptMessages(t2)[0]?.id).toBe("assistant-x");
  });

  it("coerces unknown roles to system while preserving the id", () => {
    const msgs: readonly AgentMessage[] = [{ id: "dev-1", role: "developer" as AgentMessage["role"], content: "x" }];
    const [row] = toTranscriptMessages(msgs);
    expect(row?.id).toBe("dev-1");
    expect(row?.role).toBe("system");
  });
});
