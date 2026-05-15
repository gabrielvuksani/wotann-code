import { describe, it, expect } from "vitest";
import { TTSRRunner } from "../../src/runtime-hooks/ttsr-runner.js";
import { createTTSRRule } from "../../src/runtime-hooks/ttsr-rule.js";
import type { StreamContext } from "../../src/runtime-hooks/ttsr-scope.js";

const textCtx: StreamContext = { kind: "text" };
const thinkingCtx: StreamContext = { kind: "thinking" };
const editToolCtx: StreamContext = {
  kind: "tool",
  toolName: "edit",
  toolInput: { path: "src/foo.ts" },
};

describe("TTSRRunner.observeToken", () => {
  it("fires when condition + scope match", () => {
    const rule = createTTSRRule({
      id: "no-secret-echo",
      condition: /api_key/,
      scope: "any",
      body: "Don't echo api_key in text.",
    });
    const runner = new TTSRRunner({ rules: [rule] });
    const trigger = runner.observeToken("running api_key=foo", textCtx);
    expect(trigger).not.toBeNull();
    expect(trigger?.rule.id).toBe("no-secret-echo");
  });

  it("does not fire when scope mismatches", () => {
    const rule = createTTSRRule({
      id: "text-only",
      condition: /xyz/,
      scope: "text",
      body: "block xyz",
    });
    const runner = new TTSRRunner({ rules: [rule] });
    const trigger = runner.observeToken("xyz", thinkingCtx);
    expect(trigger).toBeNull();
  });

  it("fires on thinking when scope=thinking", () => {
    const rule = createTTSRRule({
      id: "thinking-rule",
      condition: /target/,
      scope: "thinking",
      body: "stop",
    });
    const runner = new TTSRRunner({ rules: [rule] });
    const trigger = runner.observeToken("target", thinkingCtx);
    expect(trigger).not.toBeNull();
  });

  it("fires on tool when scope=tool:edit", () => {
    const rule = createTTSRRule({
      id: "edit-rule",
      condition: /\.ts$/,
      scope: "tool:edit",
      body: "block ts edits",
    });
    const runner = new TTSRRunner({ rules: [rule] });
    const trigger = runner.observeToken("src/foo.ts", editToolCtx);
    expect(trigger).not.toBeNull();
  });

  it("returns null when no rules match", () => {
    const rule = createTTSRRule({
      id: "no-match",
      condition: /no-match/,
      scope: "any",
      body: "x",
    });
    const runner = new TTSRRunner({ rules: [rule] });
    expect(runner.observeToken("hello world", textCtx)).toBeNull();
  });

  it("returns the first matching rule when multiple match", () => {
    const a = createTTSRRule({ id: "a", condition: /foo/, scope: "any", body: "a" });
    const b = createTTSRRule({ id: "b", condition: /foo/, scope: "any", body: "b" });
    const runner = new TTSRRunner({ rules: [a, b] });
    const trigger = runner.observeToken("foo", textCtx);
    expect(trigger?.rule.id).toBe("a");
  });
});

describe("TTSRRunner one-shot semantics", () => {
  it("oneShot rule does not refire after acknowledgement", () => {
    const rule = createTTSRRule({
      id: "once",
      condition: /trigger/,
      scope: "any",
      body: "x",
      oneShot: true,
    });
    const runner = new TTSRRunner({ rules: [rule] });
    const first = runner.observeToken("trigger", textCtx);
    expect(first).not.toBeNull();
    runner.acknowledgeFired("once");
    const second = runner.observeToken("trigger", textCtx);
    expect(second).toBeNull();
  });

  it("non-oneShot rule refires repeatedly", () => {
    const rule = createTTSRRule({
      id: "repeat",
      condition: /trigger/,
      scope: "any",
      body: "x",
      oneShot: false,
    });
    const runner = new TTSRRunner({ rules: [rule] });
    expect(runner.observeToken("trigger", textCtx)).not.toBeNull();
    runner.acknowledgeFired("repeat");
    expect(runner.observeToken("trigger", textCtx)).not.toBeNull();
  });

  it("acknowledgeFired for unknown id is a no-op", () => {
    const rule = createTTSRRule({
      id: "real",
      condition: /x/,
      scope: "any",
      body: "x",
    });
    const runner = new TTSRRunner({ rules: [rule] });
    expect(() => runner.acknowledgeFired("not-real")).not.toThrow();
  });
});

describe("TTSRRunner.getInjectionBody", () => {
  it("returns the rule body for a trigger", () => {
    const rule = createTTSRRule({
      id: "x",
      condition: /x/,
      scope: "any",
      body: "BODY-CONTENT",
    });
    const runner = new TTSRRunner({ rules: [rule] });
    const trigger = runner.observeToken("x", textCtx);
    expect(trigger).not.toBeNull();
    if (trigger !== null) {
      expect(runner.getInjectionBody(trigger)).toBe("BODY-CONTENT");
    }
  });
});
