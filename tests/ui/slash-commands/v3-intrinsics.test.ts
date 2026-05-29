import { describe, expect, it, vi } from "vitest";

import { createSlashRouter, type SlashContext } from "../../../src/ui/slash-commands/index.js";
import {
  buildV3IntrinsicCommands,
  type ShellStateAccessor,
} from "../../../src/ui/slash-commands/handlers/v3-intrinsics.js";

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

function makeRouter(state: ShellStateAccessor) {
  const router = createSlashRouter();
  for (const cmd of buildV3IntrinsicCommands(state)) router.register(cmd);
  return router;
}

describe("v3 intrinsic slash commands", () => {
  it("switches model through the shell accessor", async () => {
    const setModel = vi.fn();
    const router = makeRouter({
      getModel: () => "gpt-5",
      getProvider: () => "openai",
      getMode: () => "ask",
      listProviders: () => [{ name: "openai", available: true }],
      listCommands: () => [],
      setModel,
    });

    const result = await router.dispatch("/model", "gpt-4.1", makeCtx());
    expect(result?.ok).toBe(true);
    expect(setModel).toHaveBeenCalledWith("gpt-4.1");
    expect(result?.ok && result.message).toContain("Model switched");
  });

  it("switches only to available providers", async () => {
    const setProvider = vi.fn();
    const router = makeRouter({
      getModel: () => "gpt-5",
      getProvider: () => "openai",
      getMode: () => "ask",
      listProviders: () => [
        { name: "openai", available: true },
        { name: "gemini", available: false },
      ],
      listCommands: () => [],
      setProvider,
    });

    const unavailable = await router.dispatch("/provider", "gemini", makeCtx());
    expect(unavailable?.ok).toBe(false);
    expect(setProvider).not.toHaveBeenCalled();

    const switched = await router.dispatch("/provider", "openai", makeCtx());
    expect(switched?.ok).toBe(true);
    expect(setProvider).toHaveBeenCalledWith("openai");
  });

  function themeState(setTheme?: (name: string) => boolean): ShellStateAccessor {
    return {
      getModel: () => "gpt-5",
      getProvider: () => "openai",
      getMode: () => "ask",
      listProviders: () => [],
      listCommands: () => [],
      getTheme: () => "dark",
      listThemes: () => ["dark", "sepia"],
      ...(setTheme !== undefined ? { setTheme } : {}),
    };
  }

  it("switches the theme through the shell accessor", async () => {
    const setTheme = vi.fn((name: string) => name === "dark" || name === "sepia");
    const router = makeRouter(themeState(setTheme));

    const ok = await router.dispatch("/theme", "sepia", makeCtx());
    expect(setTheme).toHaveBeenCalledWith("sepia");
    expect(ok?.ok).toBe(true);
    expect(ok?.ok && ok.message).toContain("Theme switched");
  });

  it("lists themes with a current marker when /theme has no arg", async () => {
    const router = makeRouter(themeState(() => true));
    const listed = await router.dispatch("/theme", "", makeCtx());
    expect(listed?.ok).toBe(true);
    expect(listed?.ok && listed.message).toContain("* dark");
    expect(listed?.ok && listed.message).toContain("sepia");
  });

  it("rejects an unknown theme with the available list", async () => {
    const router = makeRouter(themeState(() => false));
    const bad = await router.dispatch("/theme", "neon", makeCtx());
    expect(bad?.ok).toBe(false);
    expect(bad && !bad.ok ? bad.reason : "").toContain("Unknown theme");
  });

  it("honestly reports when theme switching is not wired", async () => {
    const router = makeRouter(themeState(undefined));
    const unwired = await router.dispatch("/theme", "dark", makeCtx());
    expect(unwired?.ok).toBe(false);
    expect(unwired && !unwired.ok ? unwired.reason : "").toContain("not wired");
  });

  it("toggles Vim composer mode through the shell accessor", async () => {
    let enabled = false;
    const setVimMode = vi.fn((next: boolean) => {
      enabled = next;
    });
    const router = makeRouter({
      getModel: () => "gpt-5",
      getProvider: () => "openai",
      getMode: () => "ask",
      listProviders: () => [{ name: "openai", available: true }],
      listCommands: () => [],
      getVimMode: () => enabled,
      setVimMode,
    });

    const on = await router.dispatch("/vim", "on", makeCtx());
    expect(on?.ok).toBe(true);
    expect(setVimMode).toHaveBeenCalledWith(true);

    const status = await router.dispatch("/vim", "status", makeCtx());
    expect(status?.ok && status.message).toContain("ON");
  });
});
