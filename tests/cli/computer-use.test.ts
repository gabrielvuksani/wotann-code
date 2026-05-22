/**
 * Tests for `wotann computer-use <subcommand> [args...]`.
 *
 * Verifies parsing + normalization for each subcommand AND the
 * dry-run safety contract (--execute defaults off; the verb does NOT
 * fire host input by default).
 */

import { describe, it, expect } from "vitest";
import {
  runComputerUseCommand,
  formatComputerUseResult,
} from "../../src/cli/commands/computer-use.js";

describe("runComputerUseCommand — parse + normalize", () => {
  it("click x y produces a typed click action", async () => {
    const r = await runComputerUseCommand({ subcommand: "click", args: ["100", "200"] });
    expect(r.ok).toBe(true);
    expect(r.dryRun).toBe(true);
    expect(r.action).toEqual({ type: "click", x: 100, y: 200, button: "left" });
  });

  it("click with non-numeric args returns a typed error", async () => {
    const r = await runComputerUseCommand({ subcommand: "click", args: ["foo", "bar"] });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("numeric");
  });

  it("type joins args and emits a `type` action", async () => {
    const r = await runComputerUseCommand({
      subcommand: "type",
      args: ["hello", "world"],
    });
    expect(r.ok).toBe(true);
    expect(r.action).toEqual({ type: "type", text: "hello world" });
  });

  it("type with empty arg list errors honestly", async () => {
    const r = await runComputerUseCommand({ subcommand: "type", args: [] });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("type needs");
  });

  it("key cmd+c splits the combo on '+' into keypress.keys", async () => {
    const r = await runComputerUseCommand({ subcommand: "key", args: ["cmd+c"] });
    expect(r.ok).toBe(true);
    expect(r.action).toEqual({ type: "keypress", keys: ["cmd", "c"] });
  });

  it("screenshot emits the bare action", async () => {
    const r = await runComputerUseCommand({ subcommand: "screenshot", args: [] });
    expect(r.ok).toBe(true);
    expect(r.action).toEqual({ type: "screenshot" });
  });

  it("wait ms emits a wait action with the parsed number", async () => {
    const r = await runComputerUseCommand({ subcommand: "wait", args: ["250"] });
    expect(r.ok).toBe(true);
    expect(r.action).toEqual({ type: "wait", ms: 250 });
  });

  it("wait with negative ms errors", async () => {
    const r = await runComputerUseCommand({ subcommand: "wait", args: ["-5"] });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("non-negative");
  });

  it("scroll maps a signed delta to direction+amount (down)", async () => {
    const r = await runComputerUseCommand({
      subcommand: "scroll",
      args: ["100", "200", "10"],
    });
    expect(r.ok).toBe(true);
    expect(r.action).toEqual({
      type: "scroll_at",
      x: 100,
      y: 200,
      direction: "down",
      amount: 10,
    });
  });

  it("scroll maps a negative delta to up", async () => {
    const r = await runComputerUseCommand({
      subcommand: "scroll",
      args: ["100", "200", "-5"],
    });
    expect(r.ok).toBe(true);
    expect(r.action).toEqual({
      type: "scroll_at",
      x: 100,
      y: 200,
      direction: "up",
      amount: 5,
    });
  });
});

describe("runComputerUseCommand — safety contract", () => {
  it("defaults to dry-run (no host input fires without --execute)", async () => {
    const r = await runComputerUseCommand({ subcommand: "click", args: ["10", "10"] });
    expect(r.dryRun).toBe(true);
  });

  it("--execute returns an honest cua-driver unavailable error when no backend is installed", async () => {
    const r = await runComputerUseCommand({
      subcommand: "click",
      args: ["10", "10"],
      execute: true,
      isComputerDriverAvailable: () => false,
    });
    expect(r.ok).toBe(false);
    expect(r.dryRun).toBe(false);
    expect(r.error).toContain("cua-driver unavailable");
  });

  it("--execute dispatches through the CUA computer driver when available", async () => {
    let closed = false;
    const r = await runComputerUseCommand({
      subcommand: "click",
      args: ["10", "10"],
      execute: true,
      isComputerDriverAvailable: () => true,
      makeComputerDriver: () => ({
        execute: async (action) => ({
          ok: true,
          action,
          route: null,
          output: "clicked through cua-driver",
          durationMs: 1,
          changed: true,
        }),
        close: async () => {
          closed = true;
        },
      }),
    });
    expect(r.ok).toBe(true);
    expect(r.execution?.output).toBe("clicked through cua-driver");
    expect(closed).toBe(true);
  });
});

describe("formatComputerUseResult", () => {
  it("formats dry-run success with the JSON action shape", async () => {
    const r = await runComputerUseCommand({ subcommand: "click", args: ["1", "2"] });
    const line = formatComputerUseResult(r);
    expect(line).toContain("dry-run");
    expect(line).toContain("\"type\":\"click\"");
  });

  it("formats failures with the error reason", () => {
    const line = formatComputerUseResult({
      ok: false,
      subcommand: "click",
      dryRun: true,
      error: "click coords must be numeric",
    });
    expect(line).toContain("error: click coords");
  });
});
