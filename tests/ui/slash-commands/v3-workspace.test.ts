import { describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createWorkspace } from "../../../src/core/workspace.js";
import { createSlashRouter, type SlashContext } from "../../../src/ui/slash-commands/index.js";
import { registerV3WorkspaceCommands } from "../../../src/ui/slash-commands/handlers/v3-workspace.js";

function makeCtx(overrides: Partial<SlashContext> = {}): SlashContext {
  const base: SlashContext = {
    sysMsg: vi.fn(),
    sessionId: "session-test",
    getLastAssistantMessage: () => undefined,
    getTranscriptMessages: () => [
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Hi there" },
    ],
    getDraft: () => "",
    setDraft: vi.fn(),
    getLastEditedFile: () => undefined,
    env: { ...process.env },
    setEnv: vi.fn(),
    setGoal: vi.fn(),
    getGoal: () => undefined,
    renameSession: vi.fn(() => true),
    forkSession: vi.fn(() => undefined),
    invokeReviewer: vi.fn(async () => {}),
    openFileInEditor: vi.fn(() => ({ ok: true, editor: "test-editor" })),
  };
  return { ...base, ...overrides };
}

describe("v3 workspace slash commands", () => {
  it("/init repairs a missing AGENTS.md without resetting existing workspace files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-init-slash-"));
    try {
      createWorkspace({ targetDir: dir });
      rmSync(join(dir, ".wotann", "AGENTS.md"), { force: true });
      writeFileSync(join(dir, ".wotann", "USER.md"), "custom user profile\n", "utf-8");

      const router = createSlashRouter();
      registerV3WorkspaceCommands(router);
      const result = await router.dispatch("/init", "", makeCtx({ getWorkingDirectory: () => dir }));

      expect(result?.ok).toBe(true);
      expect(existsSync(join(dir, ".wotann", "AGENTS.md"))).toBe(true);
      expect(readFileSync(join(dir, ".wotann", "USER.md"), "utf-8")).toBe("custom user profile\n");
      if (result?.ok) {
        expect(result.message).toContain("repaired");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("/export writes transcript markdown and opens the generated file via the editor hook", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-export-slash-"));
    const openFileInEditor = vi.fn(() => ({ ok: true as const, editor: "true" }));
    try {
      const router = createSlashRouter();
      registerV3WorkspaceCommands(router, {
        getExportDir: () => dir,
        now: () => new Date("2026-05-18T12:00:00.000Z"),
        randomSuffix: () => "abc123",
      });

      const result = await router.dispatch(
        "/export",
        "",
        makeCtx({ getWorkingDirectory: () => dir, openFileInEditor }),
      );

      expect(result?.ok).toBe(true);
      const outPath = join(dir, "session-test-2026-05-18T12-00-00-000Z-abc123.md");
      expect(existsSync(outPath)).toBe(true);
      expect(readFileSync(outPath, "utf-8")).toContain("## assistant\n\nHi there");
      expect(openFileInEditor).toHaveBeenCalledWith(outPath);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("/import fetches text through the injected fetcher and appends untrusted URL context to the draft", async () => {
    const setDraft = vi.fn();
    const fetcher = vi.fn(async () =>
      new Response("<html><body><h1>Title</h1><script>secret()</script><p>Body</p></body></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    );
    const router = createSlashRouter();
    registerV3WorkspaceCommands(router, { fetcher });

    const result = await router.dispatch(
      "/import",
      "https://example.com/doc",
      makeCtx({ getDraft: () => "Existing prompt", setDraft }),
    );

    expect(result?.ok).toBe(true);
    expect(fetcher).toHaveBeenCalledWith(
      "https://example.com/doc",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    const draft = setDraft.mock.calls[0]?.[0] as string;
    expect(draft).toContain("Existing prompt");
    expect(draft).toContain("Source: https://example.com/doc");
    expect(draft).toContain("Title Body");
    expect(draft).not.toContain("secret()");
  });

  it("/import rejects non-text responses", async () => {
    const router = createSlashRouter();
    registerV3WorkspaceCommands(router, {
      fetcher: async () =>
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        }),
    });

    const result = await router.dispatch("/import", "https://example.com/bin", makeCtx());
    expect(result?.ok).toBe(false);
    if (result && !result.ok) {
      expect(result.reason).toContain("non-text");
    }
  });
});
