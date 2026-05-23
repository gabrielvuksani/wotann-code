import { describe, it, expect, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSlashRouter, type SlashContext } from "../../../src/ui/slash-commands/index.js";
import {
  CODEX_PARITY_COMMANDS,
  buildOsc52,
  registerCodexParityCommands,
  FAST_MODE_ENV,
} from "../../../src/ui/slash-commands/handlers/codex-parity.js";

function makeCtx(overrides: Partial<SlashContext> = {}): SlashContext {
  const base: SlashContext = {
    sysMsg: vi.fn(),
    sessionId: "session-1234",
    getLastAssistantMessage: () => "Hello, world.",
    getLastEditedFile: () => "src/example.ts",
    env: { ...process.env },
    setEnv: vi.fn(),
    setGoal: vi.fn(),
    getGoal: () => undefined,
    renameSession: vi.fn(() => true),
    forkSession: vi.fn(() => "session-5678"),
    invokeReviewer: vi.fn(async () => {}),
  };
  return { ...base, ...overrides };
}

describe("buildOsc52", () => {
  it("returns a base64-encoded OSC 52 payload bracketed by ESC ]52;c; and BEL", () => {
    const payload = buildOsc52("hi");
    expect(payload.startsWith("\x1b]52;c;")).toBe(true);
    expect(payload.endsWith("\x07")).toBe(true);
    // Base64 of "hi" is "aGk=" — verify the middle bytes match.
    expect(payload).toBe("\x1b]52;c;aGk=\x07");
  });

  it("handles empty input without throwing", () => {
    expect(() => buildOsc52("")).not.toThrow();
  });

  it("handles unicode payloads (preserves UTF-8 bytes through base64)", () => {
    const payload = buildOsc52("héllo");
    const b64 = payload.slice("\x1b]52;c;".length, -1);
    const decoded = Buffer.from(b64, "base64").toString("utf-8");
    expect(decoded).toBe("héllo");
  });
});

describe("/copy handler", () => {
  it("returns ok:false honestly when there is no assistant message", async () => {
    const router = createSlashRouter();
    registerCodexParityCommands(router);
    const ctx = makeCtx({ getLastAssistantMessage: () => undefined });
    const result = await router.dispatch("/copy", "", ctx);
    expect(result?.ok).toBe(false);
    if (result && !result.ok) {
      expect(result.reason).toMatch(/nothing to copy/i);
    }
  });
});

describe("/diff handler", () => {
  it("returns ok:false outside a git workspace", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-diff-no-git-"));
    try {
      const router = createSlashRouter();
      registerCodexParityCommands(router);
      const ctx = makeCtx({ getLastEditedFile: () => undefined, getWorkingDirectory: () => dir });
      const result = await router.dispatch("/diff", "", ctx);
      expect(result?.ok).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns the real git diff text for a tracked file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-diff-git-"));
    try {
      execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
      execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir });
      writeFileSync(join(dir, "file.txt"), "before\n", "utf-8");
      execFileSync("git", ["add", "file.txt"], { cwd: dir });
      execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
      writeFileSync(join(dir, "file.txt"), "after\n", "utf-8");

      const router = createSlashRouter();
      registerCodexParityCommands(router);
      const ctx = makeCtx({ getLastEditedFile: () => "file.txt", getWorkingDirectory: () => dir });
      const result = await router.dispatch("/diff", "", ctx);
      expect(result?.ok).toBe(true);
      if (result?.ok) {
        expect(result.message).toContain("-before");
        expect(result.message).toContain("+after");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses an explicit /diff path over the last-edited tracker", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wotann-diff-path-"));
    try {
      execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
      execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir });
      writeFileSync(join(dir, "chosen.txt"), "old\n", "utf-8");
      writeFileSync(join(dir, "ignored.txt"), "old\n", "utf-8");
      execFileSync("git", ["add", "."], { cwd: dir });
      execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
      writeFileSync(join(dir, "chosen.txt"), "new\n", "utf-8");
      writeFileSync(join(dir, "ignored.txt"), "changed\n", "utf-8");

      const router = createSlashRouter();
      registerCodexParityCommands(router);
      const ctx = makeCtx({ getLastEditedFile: () => "ignored.txt", getWorkingDirectory: () => dir });
      const result = await router.dispatch("/diff", "chosen.txt", ctx);
      expect(result?.ok).toBe(true);
      if (result?.ok) {
        expect(result.message).toContain("chosen.txt");
        expect(result.message).not.toContain("ignored.txt");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("/keymap handler", () => {
  it("always returns a keybindings-editor overlay request", async () => {
    const router = createSlashRouter();
    registerCodexParityCommands(router);
    const result = await router.dispatch("/keymap", "", makeCtx());
    expect(result?.ok).toBe(true);
    if (result?.ok) {
      expect(result.mountOverlay?.kind).toBe("keybindings-editor");
    }
  });
});

describe("/fork handler", () => {
  it("returns ok:false when no session", async () => {
    const router = createSlashRouter();
    registerCodexParityCommands(router);
    const ctx = makeCtx({ sessionId: undefined });
    const result = await router.dispatch("/fork", "", ctx);
    expect(result?.ok).toBe(false);
  });

  it("returns ok:true with a fork message when forkSession returns a new id", async () => {
    const router = createSlashRouter();
    registerCodexParityCommands(router);
    const ctx = makeCtx({ forkSession: () => "session-AAAA" });
    const result = await router.dispatch("/fork", "", ctx);
    expect(result?.ok).toBe(true);
    if (result?.ok) {
      expect(result.message).toMatch(/forked/i);
    }
  });

  it("returns ok:false when forkSession returns undefined (honest)", async () => {
    const router = createSlashRouter();
    registerCodexParityCommands(router);
    const ctx = makeCtx({ forkSession: () => undefined });
    const result = await router.dispatch("/fork", "", ctx);
    expect(result?.ok).toBe(false);
  });
});

describe("/rename handler", () => {
  it("rejects empty arg with usage message", async () => {
    const router = createSlashRouter();
    registerCodexParityCommands(router);
    const result = await router.dispatch("/rename", "", makeCtx());
    expect(result?.ok).toBe(false);
    if (result && !result.ok) {
      expect(result.reason).toMatch(/usage/i);
    }
  });

  it("returns ok:true on successful rename", async () => {
    const router = createSlashRouter();
    registerCodexParityCommands(router);
    const result = await router.dispatch("/rename", "MyTask", makeCtx());
    expect(result?.ok).toBe(true);
  });

  it("returns ok:false when runtime rename declined", async () => {
    const router = createSlashRouter();
    registerCodexParityCommands(router);
    const ctx = makeCtx({ renameSession: () => false });
    const result = await router.dispatch("/rename", "MyTask", ctx);
    expect(result?.ok).toBe(false);
  });
});

describe("/fast handler", () => {
  it("toggles env to '1' when previously off; setEnv called", async () => {
    const router = createSlashRouter();
    registerCodexParityCommands(router);
    const setEnv = vi.fn();
    const ctx = makeCtx({ env: { [FAST_MODE_ENV]: "0" }, setEnv });
    const result = await router.dispatch("/fast", "", ctx);
    expect(result?.ok).toBe(true);
    expect(setEnv).toHaveBeenCalledWith(FAST_MODE_ENV, "1");
  });

  it("toggles env to off when previously on", async () => {
    const router = createSlashRouter();
    registerCodexParityCommands(router);
    const setEnv = vi.fn();
    const ctx = makeCtx({ env: { [FAST_MODE_ENV]: "1" }, setEnv });
    const result = await router.dispatch("/fast", "", ctx);
    expect(result?.ok).toBe(true);
    expect(setEnv).toHaveBeenCalledWith(FAST_MODE_ENV, undefined);
  });

  it("honors explicit 'on' / 'off' args", async () => {
    const router = createSlashRouter();
    registerCodexParityCommands(router);
    const setEnv = vi.fn();
    const ctx = makeCtx({ env: { [FAST_MODE_ENV]: "1" }, setEnv });
    await router.dispatch("/fast", "on", ctx);
    expect(setEnv).toHaveBeenLastCalledWith(FAST_MODE_ENV, "1");
    await router.dispatch("/fast", "off", ctx);
    expect(setEnv).toHaveBeenLastCalledWith(FAST_MODE_ENV, undefined);
  });
});

describe("/goal handler", () => {
  it("with no arg and no current goal returns the 'no goal set' message", async () => {
    const router = createSlashRouter();
    registerCodexParityCommands(router);
    const result = await router.dispatch("/goal", "", makeCtx({ getGoal: () => undefined }));
    expect(result?.ok).toBe(true);
    if (result?.ok && result.message) {
      expect(result.message.toLowerCase()).toContain("no goal");
    }
  });

  it("with arg sets the goal via ctx.setGoal", async () => {
    const router = createSlashRouter();
    registerCodexParityCommands(router);
    const setGoal = vi.fn();
    const result = await router.dispatch("/goal", "Ship the demo", makeCtx({ setGoal }));
    expect(result?.ok).toBe(true);
    expect(setGoal).toHaveBeenCalledWith("Ship the demo");
  });

  it("'/goal clear' clears the goal", async () => {
    const router = createSlashRouter();
    registerCodexParityCommands(router);
    const setGoal = vi.fn();
    const result = await router.dispatch("/goal", "clear", makeCtx({ setGoal }));
    expect(result?.ok).toBe(true);
    expect(setGoal).toHaveBeenCalledWith(undefined);
  });
});

describe("/review handler", () => {
  it("returns ok:false when no last-edited file", async () => {
    const router = createSlashRouter();
    registerCodexParityCommands(router);
    const ctx = makeCtx({ getLastEditedFile: () => undefined });
    const result = await router.dispatch("/review", "", ctx);
    expect(result?.ok).toBe(false);
  });

  it("dispatches invokeReviewer with the file path", async () => {
    const router = createSlashRouter();
    registerCodexParityCommands(router);
    const invokeReviewer = vi.fn(async () => {});
    const ctx = makeCtx({ getLastEditedFile: () => "src/example.ts", invokeReviewer });
    const result = await router.dispatch("/review", "", ctx);
    expect(result?.ok).toBe(true);
    expect(invokeReviewer).toHaveBeenCalledWith("src/example.ts");
  });

  it("returns ok:false when invokeReviewer throws", async () => {
    const router = createSlashRouter();
    registerCodexParityCommands(router);
    const ctx = makeCtx({
      getLastEditedFile: () => "src/example.ts",
      invokeReviewer: vi.fn(async () => {
        throw new Error("reviewer down");
      }),
    });
    const result = await router.dispatch("/review", "", ctx);
    expect(result?.ok).toBe(false);
    if (result && !result.ok) {
      expect(result.reason).toMatch(/reviewer/i);
    }
  });
});

describe("CODEX_PARITY_COMMANDS list", () => {
  it("registers exactly 8 commands", () => {
    expect(CODEX_PARITY_COMMANDS.length).toBe(8);
  });

  it("every command has a /-prefixed id, a non-empty description, and a category", () => {
    for (const cmd of CODEX_PARITY_COMMANDS) {
      expect(cmd.id.startsWith("/")).toBe(true);
      expect(cmd.description.length).toBeGreaterThan(0);
      expect(cmd.category).toBeTruthy();
    }
  });

  it("registerCodexParityCommands adds all 8 to a fresh router", () => {
    const router = createSlashRouter();
    registerCodexParityCommands(router);
    expect(router.list().length).toBe(8);
  });
});
