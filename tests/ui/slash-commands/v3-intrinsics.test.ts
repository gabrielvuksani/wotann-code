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
