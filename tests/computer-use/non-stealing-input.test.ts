/**
 * Tests for src/computer-use/non-stealing-input.ts.
 *
 * Verifies the WOTANN_NON_STEALING gate + macOS preflight + AppleScript
 * argv-only construction:
 *   - non-darwin platforms always return platform:not-macos
 *   - darwin + disabled gate returns disabled:not-enabled
 *   - darwin + enabled gate runs the script via osascript -e <body>
 *   - app names with shell metachars are rejected
 *   - non-finite click coords rejected
 *   - oversized type text rejected
 *   - invalid modifiers rejected
 *   - osascript non-zero exit folded into ok=false
 *   - osascript throws folded into ok=false (osascript:throw:...)
 */
import { describe, expect, it, vi } from "vitest";
import {
  type NonStealingRunner,
  nonStealingClick,
  nonStealingKey,
  nonStealingType,
} from "../../src/computer-use/non-stealing-input.js";

interface Recorded {
  args: readonly string[];
}

function makeRunner(overrides: Partial<NonStealingRunner> = {}): {
  runner: NonStealingRunner;
  recorded: Recorded[];
} {
  const recorded: Recorded[] = [];
  const runner: NonStealingRunner = {
    osascript: vi.fn().mockImplementation(async (args: readonly string[]) => {
      recorded.push({ args });
      return { exitCode: 0, stdout: "", stderr: "" };
    }),
    platform: () => "darwin",
    enabled: () => true,
    ...overrides,
  };
  return { runner, recorded };
}

describe("preflight gate", () => {
  it("returns platform:not-macos on linux", async () => {
    const { runner } = makeRunner({ platform: () => "linux" });
    const r = await nonStealingClick(runner, { app: "Notes", x: 10, y: 20 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("platform:not-macos");
  });

  it("returns disabled:not-enabled when WOTANN_NON_STEALING gate is off", async () => {
    const { runner } = makeRunner({ enabled: () => false });
    const r = await nonStealingClick(runner, { app: "Notes", x: 10, y: 20 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("disabled:not-enabled");
  });

  it("never runs osascript when gate fails", async () => {
    const osa = vi.fn();
    const { runner } = makeRunner({ enabled: () => false, osascript: osa });
    await nonStealingClick(runner, { app: "Notes", x: 10, y: 20 });
    await nonStealingType(runner, { app: "Notes", text: "x" });
    await nonStealingKey(runner, { app: "Notes", key: "tab" });
    expect(osa).not.toHaveBeenCalled();
  });
});

describe("nonStealingClick", () => {
  it("dispatches click via -e argv on happy path", async () => {
    const { runner, recorded } = makeRunner();
    const r = await nonStealingClick(runner, { app: "Notes", x: 100, y: 200 });
    expect(r.ok).toBe(true);
    expect(recorded[0]?.args[0]).toBe("-e");
    expect(recorded[0]?.args[1]).toContain('process "Notes"');
    expect(recorded[0]?.args[1]).toContain("click at {100, 200}");
  });

  it("rejects app with shell metachars", async () => {
    const { runner } = makeRunner();
    const r = await nonStealingClick(runner, { app: "Bad;rm", x: 0, y: 0 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("app:invalid-format");
  });

  it("rejects non-finite coords", async () => {
    const { runner } = makeRunner();
    const r = await nonStealingClick(runner, { app: "Notes", x: Number.NaN, y: 0 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("click:non-finite-coords");
  });
});

describe("nonStealingType", () => {
  it("escapes embedded quotes in text", async () => {
    const { runner, recorded } = makeRunner();
    const r = await nonStealingType(runner, { app: "Notes", text: 'hello "world"' });
    expect(r.ok).toBe(true);
    expect(recorded[0]?.args[1]).toContain('keystroke "hello \\"world\\""');
  });

  it("rejects oversized text", async () => {
    const { runner } = makeRunner();
    const huge = "a".repeat(5000);
    const r = await nonStealingType(runner, { app: "Notes", text: huge });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("type:text-too-long");
  });

  it("folds osascript non-zero exit into ok=false", async () => {
    const { runner } = makeRunner({
      osascript: vi
        .fn()
        .mockResolvedValue({ exitCode: 1, stdout: "", stderr: "permission denied" }),
    });
    const r = await nonStealingType(runner, { app: "Notes", text: "x" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("osascript:exit=1");
  });

  it("folds osascript throw into ok=false", async () => {
    const { runner } = makeRunner({
      osascript: vi.fn().mockRejectedValue(new Error("ENOENT")),
    });
    const r = await nonStealingType(runner, { app: "Notes", text: "x" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("osascript:throw:ENOENT");
  });
});

describe("nonStealingKey", () => {
  it("builds modifier `using` clause correctly", async () => {
    const { runner, recorded } = makeRunner();
    const r = await nonStealingKey(runner, {
      app: "Notes",
      key: "s",
      modifiers: ["command", "shift"],
    });
    expect(r.ok).toBe(true);
    expect(recorded[0]?.args[1]).toContain("using {command down, shift down}");
  });

  it("rejects invalid modifier names", async () => {
    const { runner } = makeRunner();
    const r = await nonStealingKey(runner, {
      app: "Notes",
      key: "s",
      modifiers: ["meta" as never],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("key:invalid-modifier");
  });

  it("rejects oversized key string", async () => {
    const { runner } = makeRunner();
    const r = await nonStealingKey(runner, {
      app: "Notes",
      key: "a".repeat(64),
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("key:invalid-length");
  });
});
