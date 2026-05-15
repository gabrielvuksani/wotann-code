/**
 * Tests for TTSREngine.observeToken / observeAll / getInjectionBody.
 *
 * These are the per-token scope-aware proxies that the Anthropic SSE
 * stream decoder consults to decide whether to abort a stream.
 * Without these, the decoder would need to know about TTSRRunner
 * directly (a layering violation). The TTSREngine becomes the single
 * orchestrator-facing seam.
 *
 * Contract verified here:
 *   1. Engine constructed without a runner returns null/[] for the
 *      observe* methods so legacy callers that built engines via
 *      `new TTSREngine()` stay safe.
 *   2. Engine constructed with `withScopedRules` returns triggers
 *      matching the runner's behaviour (delegation correctness).
 *   3. `getInjectionBody(trigger)` returns the rule body.
 *   4. `acknowledgeFired(id)` prevents re-fire for one-shot rules.
 *   5. Buffers are scope-isolated — a 'text'-scoped rule does not
 *      fire on a 'thinking'-context token.
 */

import { describe, it, expect } from "vitest";
import { TTSREngine } from "../../src/middleware/ttsr.js";
import { createTTSRRule } from "../../src/runtime-hooks/ttsr-rule.js";

describe("TTSREngine — per-token observation wire (Gap 1)", () => {
  describe("when no runner is attached", () => {
    it("returns null from observeToken", () => {
      const engine = new TTSREngine();
      const trigger = engine.observeToken("anything", { kind: "text" });
      expect(trigger).toBeNull();
    });

    it("returns [] from observeAll", () => {
      const engine = new TTSREngine();
      const triggers = engine.observeAll("anything", { kind: "text" });
      expect(triggers).toEqual([]);
    });
  });

  describe("when a runner is attached via withScopedRules", () => {
    const noTodos = createTTSRRule({
      id: "no-todos",
      condition: /TODO/,
      scope: "text",
      body: "Stop writing TODOs.",
    });

    it("fires the rule when a text token matches", () => {
      const engine = TTSREngine.withScopedRules([noTodos], { legacyRules: false });
      const trigger = engine.observeToken("// TODO: x", { kind: "text" });
      expect(trigger).not.toBeNull();
      expect(trigger?.rule.id).toBe("no-todos");
    });

    it("does NOT fire when the context scope mismatches (thinking vs text)", () => {
      const engine = TTSREngine.withScopedRules([noTodos], { legacyRules: false });
      const trigger = engine.observeToken("// TODO: x", { kind: "thinking" });
      expect(trigger).toBeNull();
    });

    it("does not re-fire after acknowledgeFired (one-shot)", () => {
      const engine = TTSREngine.withScopedRules([noTodos], { legacyRules: false });
      const first = engine.observeToken("// TODO: x", { kind: "text" });
      expect(first).not.toBeNull();
      engine.acknowledgeFired(first!.rule.id);
      // Re-feed something matching — should be ignored.
      const second = engine.observeToken("// TODO: y", { kind: "text" });
      expect(second).toBeNull();
    });

    it("returns the rule body via getInjectionBody", () => {
      const engine = TTSREngine.withScopedRules([noTodos], { legacyRules: false });
      const trigger = engine.observeToken("// TODO: x", { kind: "text" });
      expect(trigger).not.toBeNull();
      const body = engine.getInjectionBody(trigger!);
      expect(body).toBe("Stop writing TODOs.");
    });

    it("isolates buffers across scopes (no bleed)", () => {
      const engine = TTSREngine.withScopedRules([noTodos], { legacyRules: false });
      // Feed a text-context token that doesn't match (no TODO).
      const a = engine.observeToken("plain text", { kind: "text" });
      expect(a).toBeNull();
      // Feed a thinking-context token that contains TODO — the rule
      // is scoped to text, so this must not fire.
      const b = engine.observeToken("TODO: in thinking", { kind: "thinking" });
      expect(b).toBeNull();
      // Then a text-context token that actually has TODO — fires.
      const c = engine.observeToken("TODO: here", { kind: "text" });
      expect(c).not.toBeNull();
      expect(c?.rule.id).toBe("no-todos");
    });
  });

  describe("observeAll returns multiple triggers", () => {
    const noTodos = createTTSRRule({
      id: "no-todos",
      condition: /TODO/,
      scope: "text",
      body: "Stop writing TODOs.",
    });
    const noConsoleLog = createTTSRRule({
      id: "no-console-log",
      condition: /console\.log/,
      scope: "text",
      body: "Stop using console.log.",
    });

    it("returns all matching triggers from a single token", () => {
      const engine = TTSREngine.withScopedRules([noTodos, noConsoleLog], {
        legacyRules: false,
      });
      const triggers = engine.observeAll("// TODO: console.log('x')", {
        kind: "text",
      });
      expect(triggers.length).toBe(2);
      const ids = triggers.map((t) => t.rule.id).sort();
      expect(ids).toEqual(["no-console-log", "no-todos"]);
    });
  });

  describe("getRunner exposure", () => {
    it("returns undefined when no runner is attached", () => {
      const engine = new TTSREngine();
      expect(engine.getRunner()).toBeUndefined();
    });

    it("returns the runner when attached via withScopedRules", () => {
      const rule = createTTSRRule({
        id: "x",
        condition: /x/,
        scope: "text",
        body: "x",
      });
      const engine = TTSREngine.withScopedRules([rule], { legacyRules: false });
      const runner = engine.getRunner();
      expect(runner).toBeDefined();
      // The runner's state matches what we'd expect.
      const state = runner!.getState();
      expect(state.registeredRuleIds).toContain("x");
    });
  });
});
