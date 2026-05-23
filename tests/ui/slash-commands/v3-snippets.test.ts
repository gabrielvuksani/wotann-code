import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { createSlashRouter, type SlashContext } from "../../../src/ui/slash-commands/index.js";
import { registerV3SnippetCommands } from "../../../src/ui/slash-commands/handlers/v3-snippets.js";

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

describe("/snippets v3 handler", () => {
  it("saves, lists, renders into the composer, and reports missing variables", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-snippets-handler-"));
    const dbPath = join(dir, "snippets.db");
    const setDraft = vi.fn();
    const router = createSlashRouter();
    registerV3SnippetCommands(router, { getDbPath: () => dbPath, setDraft });

    try {
      const save = await router.dispatch(
        "/snippets",
        'save "Review Prompt" "Review {{file}} for correctness"',
        makeCtx(),
      );
      expect(save?.ok).toBe(true);
      expect(save?.ok && save.message).toMatch(/Saved snip-/);

      const list = await router.dispatch("/snippets", "list", makeCtx());
      expect(list?.ok).toBe(true);
      expect(list?.ok && list.message).toContain("Review Prompt");

      const message = save?.ok ? save.message ?? "" : "";
      const id = message.match(/Saved (snip-[^\s]+)/)?.[1];
      expect(id).toBeDefined();

      const use = await router.dispatch("/snippets", `use ${id} file=AppV3.tsx`, makeCtx());
      expect(use?.ok).toBe(true);
      expect(setDraft).toHaveBeenCalledWith("Review AppV3.tsx for correctness");

      const missing = await router.dispatch("/snippets", `use ${id}`, makeCtx());
      expect(missing?.ok).toBe(true);
      expect(missing?.ok && missing.message).toContain("Missing variables: file");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects unsupported shell operators instead of interpreting them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-snippets-handler-"));
    const router = createSlashRouter();
    registerV3SnippetCommands(router, { getDbPath: () => join(dir, "snippets.db") });
    try {
      const result = await router.dispatch("/snippets", "list && rm -rf /", makeCtx());
      expect(result?.ok).toBe(false);
      expect(!result?.ok && result?.reason).toMatch(/Shell operators/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
