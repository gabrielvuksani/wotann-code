/**
 * Unit tests for the statusline HUD renderer.
 *
 * Coverage:
 *   - Single-line output: mode, model, context %, cost in order.
 *   - Empty model renders "no model" sentinel.
 *   - Empty context total omits percent and shows raw used count.
 *   - Cost <0 omits the cost segment (honest stub).
 *   - Severity flips at the 70%/88% thresholds, matching context-meter.
 *   - Custom separator + provider hint render as expected.
 *   - Pure: same input produces identical output across calls.
 */

import { describe, expect, it } from "vitest";
import {
  renderStatusline,
  renderStatuslineParts,
  type StatuslineInput,
} from "../../src/ui/statusline.js";

describe("renderStatusline — happy path", () => {
  it("formats mode, model, context %, and cost in order", () => {
    const input: StatuslineInput = {
      mode: "interactive",
      model: "claude-sonnet-4-7",
      contextUsed: 50_000,
      contextTotal: 200_000,
      cost: 0.123,
    };
    const out = renderStatusline(input);
    expect(out).toContain("[interactive]");
    expect(out).toContain("claude-sonnet-4-7");
    expect(out).toContain("ctx 25%");
    expect(out).toContain("50,000/200,000");
    expect(out).toContain("$0.123");
    // Order must be mode → model → ctx → cost
    expect(out.indexOf("[interactive]")).toBeLessThan(out.indexOf("claude-sonnet-4-7"));
    expect(out.indexOf("claude-sonnet-4-7")).toBeLessThan(out.indexOf("ctx"));
    expect(out.indexOf("ctx")).toBeLessThan(out.indexOf("$0.123"));
  });

  it("uses the provider parenthetical when supplied", () => {
    const out = renderStatusline({
      mode: "plan",
      model: "gemma4:e4b",
      provider: "ollama",
      contextUsed: 0,
      contextTotal: 8000,
      cost: 0,
    });
    expect(out).toContain("gemma4:e4b (ollama)");
  });

  it("uses a custom separator when provided", () => {
    const out = renderStatusline({
      mode: "act",
      model: "gpt-5",
      contextUsed: 1000,
      contextTotal: 10_000,
      cost: 0.5,
      separator: " | ",
    });
    expect(out).toMatch(/\[act\] \| gpt-5 \| ctx 10%/);
  });
});

describe("renderStatusline — edge cases", () => {
  it("renders 'no model' when model is empty", () => {
    const out = renderStatusline({
      mode: "ready",
      model: "",
      contextUsed: 0,
      contextTotal: 0,
      cost: 0,
    });
    expect(out).toContain("no model");
  });

  it("omits percent when contextTotal is zero or negative", () => {
    const out = renderStatusline({
      mode: "ready",
      model: "ollama",
      contextUsed: 5_432,
      contextTotal: 0,
      cost: 0,
    });
    expect(out).toContain("ctx 5,432");
    expect(out).not.toMatch(/\d+%/);
  });

  it("omits cost segment entirely when cost is negative (honest stub)", () => {
    const parts = renderStatuslineParts({
      mode: "ready",
      model: "ollama",
      contextUsed: 0,
      contextTotal: 0,
      cost: -1,
    });
    expect(parts.find((p) => p.key === "cost")).toBeUndefined();
  });

  it("formats $0.00 explicitly when cost is exactly zero", () => {
    const out = renderStatusline({
      mode: "ready",
      model: "ollama",
      contextUsed: 0,
      contextTotal: 0,
      cost: 0,
    });
    expect(out).toContain("$0.00");
  });

  it("substitutes 'ready' when mode is empty whitespace", () => {
    const out = renderStatusline({
      mode: "   ",
      model: "ollama",
      contextUsed: 0,
      contextTotal: 1000,
      cost: 0,
    });
    expect(out).toContain("[ready]");
  });
});

describe("renderStatuslineParts — severity thresholds", () => {
  it("marks ok below 70%", () => {
    const parts = renderStatuslineParts({
      mode: "x", model: "y", contextUsed: 60, contextTotal: 100, cost: 0,
    });
    const ctx = parts.find((p) => p.key === "context");
    expect(ctx?.severity).toBe("ok");
  });

  it("marks warn at 70%", () => {
    const parts = renderStatuslineParts({
      mode: "x", model: "y", contextUsed: 70, contextTotal: 100, cost: 0,
    });
    const ctx = parts.find((p) => p.key === "context");
    expect(ctx?.severity).toBe("warn");
  });

  it("marks critical at 88%", () => {
    const parts = renderStatuslineParts({
      mode: "x", model: "y", contextUsed: 90, contextTotal: 100, cost: 0,
    });
    const ctx = parts.find((p) => p.key === "context");
    expect(ctx?.severity).toBe("critical");
  });
});

describe("renderStatusline — purity", () => {
  it("returns identical output for the same input across calls", () => {
    const input: StatuslineInput = {
      mode: "interactive",
      model: "claude-sonnet-4-7",
      provider: "anthropic",
      contextUsed: 12_345,
      contextTotal: 200_000,
      cost: 0.4242,
    };
    const a = renderStatusline(input);
    const b = renderStatusline(input);
    const c = renderStatusline(input);
    expect(a).toBe(b);
    expect(b).toBe(c);
  });

  it("truncates very long model names so the line stays readable", () => {
    const out = renderStatusline({
      mode: "x",
      model: "a-really-really-really-really-long-model-name-that-no-one-asked-for",
      contextUsed: 0,
      contextTotal: 0,
      cost: 0,
    });
    expect(out).toContain("…");
    expect(out.length).toBeLessThan(120);
  });
});
