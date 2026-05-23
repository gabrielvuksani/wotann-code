/**
 * Tests for the agentmemory event-taxonomy wire into HookEngine
 * (V9 ZW-5). The wire adds two helpers:
 *
 *   - `toCanonicalEvent(name)`  — maps WOTANN HookEvent (PascalCase) to
 *                                  agentmemory canonical (kebab-case)
 *                                  or null.
 *   - `isCanonicalEvent(payload)` — returns true when the payload's
 *                                  event field is canonical (either
 *                                  vocab).
 *
 * Backward compat invariants:
 *   - Custom / advisory event names that don't map return false.
 *   - The native kebab-case agentmemory names round-trip true.
 *   - WOTANN PascalCase names round-trip true via the mapping.
 */

import { describe, it, expect } from "vitest";

import {
  isCanonicalEvent,
  toCanonicalEvent,
  type HookPayload,
} from "../../src/hooks/engine.js";
import { AGENTMEMORY_EVENT_TYPES } from "../../src/hooks/agentmemory-event-taxonomy.js";

describe("isCanonicalEvent / toCanonicalEvent — V9 ZW-5 wire", () => {
  it("maps WOTANN PascalCase → agentmemory kebab-case", () => {
    expect(toCanonicalEvent("PreToolUse")).toBe("pre-tool-use");
    expect(toCanonicalEvent("PostToolUse")).toBe("post-tool-use");
    expect(toCanonicalEvent("PostToolUseFailure")).toBe("post-tool-failure");
    expect(toCanonicalEvent("PreCompact")).toBe("pre-compact");
    expect(toCanonicalEvent("UserPromptSubmit")).toBe("prompt-submit");
    expect(toCanonicalEvent("SessionStart")).toBe("session-start");
    expect(toCanonicalEvent("SessionEnd")).toBe("session-end");
    expect(toCanonicalEvent("Stop")).toBe("stop");
    expect(toCanonicalEvent("SubagentStart")).toBe("subagent-start");
    expect(toCanonicalEvent("SubagentStop")).toBe("subagent-stop");
    expect(toCanonicalEvent("TaskCompleted")).toBe("task-completed");
  });

  it("maps live WOTANN synonyms into the canonical vocabulary", () => {
    expect(toCanonicalEvent("ToolResultReceived")).toBe("post-tool-use");
    expect(toCanonicalEvent("PostToolFailure")).toBe("post-tool-failure");
    expect(toCanonicalEvent("Compact")).toBe("pre-compact");
    expect(toCanonicalEvent("Notification")).toBe("diagnostics");
    expect(toCanonicalEvent("PermissionRequest")).toBe("diagnostics");
    expect(toCanonicalEvent("ConfigChange")).toBe("diagnostics");
    expect(toCanonicalEvent("VerifierGate")).toBe("diagnostics");
  });

  it("returns null for unmapped advisory event names", () => {
    expect(toCanonicalEvent("PostCompact")).toBeNull();
    expect(toCanonicalEvent("CustomPluginEvent")).toBeNull();
  });

  it("isCanonicalEvent accepts WOTANN PascalCase canonical names", () => {
    const payload: HookPayload = {
      event: "PreToolUse",
      sessionId: "s1",
      toolName: "Read",
    };
    expect(isCanonicalEvent(payload)).toBe(true);
  });

  it("isCanonicalEvent accepts kebab-case canonical names directly", () => {
    for (const name of AGENTMEMORY_EVENT_TYPES) {
      const payload = {
        event: name,
        sessionId: "s1",
      } as unknown as HookPayload;
      expect(isCanonicalEvent(payload)).toBe(true);
    }
  });

  it("isCanonicalEvent rejects advisory/non-mapped names (backward compat)", () => {
    // Custom plugin events stay outside the taxonomy — hooks still fire,
    // but the agentmemory backend skips them.
    const payload = {
      event: "CustomPluginEvent",
      sessionId: "s1",
    } as unknown as HookPayload;
    expect(isCanonicalEvent(payload)).toBe(false);
  });

  it("isCanonicalEvent is defensive against malformed payloads", () => {
    expect(isCanonicalEvent({ event: 123 as unknown as string, sessionId: "s" } as HookPayload)).toBe(
      false,
    );
    expect(
      isCanonicalEvent({ event: "" as unknown as string, sessionId: "s" } as HookPayload),
    ).toBe(false);
  });
});
