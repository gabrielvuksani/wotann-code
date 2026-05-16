import { describe, it, expect, vi } from "vitest";
import { createSlashRouter, type SlashContext } from "../../../src/ui/slash-commands/index.js";
import {
  TERMINAL_COMMANDS,
  registerTerminalCommands,
  tuiHandler,
  terminalSetupHandler,
} from "../../../src/ui/slash-commands/handlers/terminal.js";

function makeCtx(overrides: Partial<SlashContext> = {}): SlashContext {
  const base: SlashContext = {
    sysMsg: vi.fn(),
    sessionId: undefined,
    getLastAssistantMessage: () => undefined,
    getLastEditedFile: () => undefined,
    env: {},
    setEnv: vi.fn(),
    setGoal: vi.fn(),
    getGoal: () => undefined,
    renameSession: vi.fn(() => true),
    forkSession: vi.fn(() => undefined),
    invokeReviewer: vi.fn(async () => {}),
  };
  return { ...base, ...overrides };
}

describe("/tui handler", () => {
  it("status with no env returns 'auto (default)' message", async () => {
    const router = createSlashRouter();
    registerTerminalCommands(router);
    const result = await router.dispatch("/tui", "", makeCtx({ env: {} }));
    expect(result?.ok).toBe(true);
    if (result?.ok && result.message) {
      expect(result.message).toMatch(/auto \(default\)/i);
    }
  });

  it("status with env set returns the current value", async () => {
    const router = createSlashRouter();
    registerTerminalCommands(router);
    const result = await router.dispatch(
      "/tui",
      "status",
      makeCtx({ env: { WOTANN_TUI_ALT_SCREEN: "always" } }),
    );
    expect(result?.ok).toBe(true);
    if (result?.ok && result.message) {
      expect(result.message).toContain("always");
    }
  });

  it("each valid arg (always|never|auto) calls setEnv with that value", async () => {
    const router = createSlashRouter();
    registerTerminalCommands(router);
    for (const value of ["always", "never", "auto"] as const) {
      const setEnv = vi.fn();
      const result = await router.dispatch("/tui", value, makeCtx({ setEnv }));
      expect(result?.ok).toBe(true);
      expect(setEnv).toHaveBeenCalledWith("WOTANN_TUI_ALT_SCREEN", value);
    }
  });

  it("rejects unknown arg with honest reason (QB#6)", async () => {
    const router = createSlashRouter();
    registerTerminalCommands(router);
    const result = await router.dispatch("/tui", "garbage", makeCtx());
    expect(result?.ok).toBe(false);
    if (result && !result.ok) {
      expect(result.reason).toMatch(/unknown.*garbage/i);
    }
  });

  it("does not mutate process.env at the test level (only ctx.setEnv)", async () => {
    const router = createSlashRouter();
    registerTerminalCommands(router);
    const before = process.env["WOTANN_TUI_ALT_SCREEN"];
    const setEnv = vi.fn();
    await router.dispatch("/tui", "always", makeCtx({ setEnv }));
    // The test-mock setEnv was called; production setEnv would mutate
    // process.env, but the unit test isolates via ctx.
    const after = process.env["WOTANN_TUI_ALT_SCREEN"];
    expect(after).toBe(before);
    expect(setEnv).toHaveBeenCalled();
  });

  it("is registered with category Terminal", () => {
    expect(tuiHandler.category).toBe("Terminal");
    expect(tuiHandler.id).toBe("/tui");
  });
});

describe("/terminal-setup handler", () => {
  it("default verb prints summary + next-step hint with config path", async () => {
    const router = createSlashRouter();
    registerTerminalCommands(router);
    const result = await router.dispatch("/terminal-setup", "", makeCtx({ env: { TERM: "xterm-256color" } }));
    expect(result?.ok).toBe(true);
    if (result?.ok && result.message) {
      expect(result.message).toMatch(/persist/i);
      expect(result.message).toMatch(/config path/i);
    }
  });

  it("'save' verb persists profile and reports the saved path", async () => {
    const router = createSlashRouter();
    registerTerminalCommands(router);
    const result = await router.dispatch("/terminal-setup", "save", makeCtx({ env: { TERM: "xterm-256color" } }));
    expect(result?.ok).toBe(true);
    if (result?.ok && result.message) {
      expect(result.message).toMatch(/saved profile to/i);
    }
  });

  it("is registered with category Terminal", () => {
    expect(terminalSetupHandler.category).toBe("Terminal");
    expect(terminalSetupHandler.id).toBe("/terminal-setup");
  });
});

describe("TERMINAL_COMMANDS list", () => {
  it("registers exactly 2 commands", () => {
    expect(TERMINAL_COMMANDS.length).toBe(2);
  });

  it("registerTerminalCommands installs both into a fresh router", () => {
    const router = createSlashRouter();
    registerTerminalCommands(router);
    expect(router.list().length).toBe(2);
    expect(router.resolve("/tui")).toBeDefined();
    expect(router.resolve("/terminal-setup")).toBeDefined();
  });
});
