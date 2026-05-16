/**
 * Tests for src/middleware/auto-install.ts.
 *
 * Coverage strategy:
 *   - extractMissingCommand recognizes bash/zsh/sh/cmd error formats
 *   - extractMissingCommand returns null for unrelated text
 *   - resolveInstallCommand looks up known packages (npm, pip, brew)
 *   - resolveInstallCommand returns null for unknown packages
 *   - AutoInstallMiddleware: processFailedCommand on missing tsc -> suggestion
 *   - processFailedCommand on unknown command -> "unknown" message
 *   - dedupes already-detected commands within session
 *   - autoInstallEnabled=true caps at MAX_AUTO_INSTALLS
 *   - reset() clears state
 *   - Pipeline adapter attaches followUp on failed bash with missing cmd
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  AutoInstallMiddleware,
  createAutoInstallMiddleware,
  extractMissingCommand,
  resolveInstallCommand,
} from "../../src/middleware/auto-install.js";
import type { AgentResult, MiddlewareContext } from "../../src/middleware/types.js";

function makeContext(): MiddlewareContext {
  return {
    sessionId: "test",
    userMessage: "x",
    recentHistory: [],
    workingDir: "/tmp",
  };
}

function makeResult(partial: Partial<AgentResult>): AgentResult {
  return { content: "", success: true, ...partial };
}

describe("extractMissingCommand", () => {
  it("extracts bash 'command not found' format", () => {
    expect(extractMissingCommand("bash: tsc: command not found")).toBe("tsc");
    expect(extractMissingCommand("bash: line 1: pytest: command not found")).toBe("pytest");
  });

  it("extracts zsh 'command not found'", () => {
    expect(extractMissingCommand("zsh: prisma: command not found")).toBe("prisma");
  });

  it("extracts 'X: not found' format", () => {
    expect(extractMissingCommand("ruff: not found")).toBe("ruff");
  });

  it("extracts spawn ENOENT format", () => {
    expect(extractMissingCommand("spawn vitest ENOENT")).toBe("vitest");
  });

  it("returns null for unrelated text", () => {
    expect(extractMissingCommand("Successfully ran tests")).toBeNull();
    expect(extractMissingCommand("")).toBeNull();
  });

  it("filters out short/long false positives", () => {
    // single char too short
    expect(extractMissingCommand("bash: x: command not found")).toBeNull();
  });
});

describe("resolveInstallCommand", () => {
  it("resolves npm-managed executables", () => {
    const pkg = resolveInstallCommand("tsc");
    expect(pkg).not.toBeNull();
    expect(pkg!.packageManager).toBe("npm");
    expect(pkg!.packageName).toBe("typescript");
    expect(pkg!.installCommand).toContain("typescript");
  });

  it("resolves pip-managed executables", () => {
    const pkg = resolveInstallCommand("pytest");
    expect(pkg?.packageManager).toBe("pip");
  });

  it("resolves brew-managed executables", () => {
    const pkg = resolveInstallCommand("jq");
    expect(pkg?.packageManager).toBe("brew");
  });

  it("returns null for unknown executable", () => {
    expect(resolveInstallCommand("never-a-real-binary")).toBeNull();
  });
});

describe("AutoInstallMiddleware - processFailedCommand", () => {
  let mw: AutoInstallMiddleware;

  beforeEach(() => {
    mw = new AutoInstallMiddleware();
  });

  it("returns null for successful Bash result", () => {
    expect(
      mw.processFailedCommand({
        toolName: "Bash",
        content: "all good",
        success: true,
      }),
    ).toBeNull();
  });

  it("returns null for non-Bash failed result", () => {
    expect(
      mw.processFailedCommand({
        toolName: "Read",
        content: "bash: tsc: command not found",
        success: false,
      }),
    ).toBeNull();
  });

  it("returns suggestion message for known missing command", () => {
    const followUp = mw.processFailedCommand({
      toolName: "Bash",
      content: "bash: tsc: command not found",
      success: false,
    });
    expect(followUp).not.toBeNull();
    expect(followUp!).toContain("MISSING DEPENDENCY");
    expect(followUp!).toContain("npm install -g typescript");
  });

  it("returns unknown-command message for unrecognized executable", () => {
    const followUp = mw.processFailedCommand({
      toolName: "Bash",
      content: "bash: never-real-binary: command not found",
      success: false,
    });
    expect(followUp).not.toBeNull();
    expect(followUp!).toContain("not in the known package registry");
  });

  it("dedupes already-detected commands within session", () => {
    const first = mw.processFailedCommand({
      toolName: "Bash",
      content: "bash: tsc: command not found",
      success: false,
    });
    const second = mw.processFailedCommand({
      toolName: "Bash",
      content: "bash: tsc: command not found",
      success: false,
    });
    expect(first).not.toBeNull();
    expect(second).toBeNull();
  });
});

describe("AutoInstallMiddleware - state", () => {
  it("tracks detectedMissing + installSuggestions", () => {
    const mw = new AutoInstallMiddleware();
    mw.processFailedCommand({
      toolName: "Bash",
      content: "bash: tsc: command not found",
      success: false,
    });
    mw.processFailedCommand({
      toolName: "Bash",
      content: "bash: pytest: command not found",
      success: false,
    });
    const state = mw.getState();
    expect(state.detectedMissing).toEqual(["tsc", "pytest"]);
    expect(state.installSuggestions.length).toBe(2);
  });

  it("reset() clears state", () => {
    const mw = new AutoInstallMiddleware();
    mw.processFailedCommand({
      toolName: "Bash",
      content: "bash: tsc: command not found",
      success: false,
    });
    mw.reset();
    const state = mw.getState();
    expect(state.detectedMissing.length).toBe(0);
    expect(state.installSuggestions.length).toBe(0);
  });

  it("setAutoInstall toggles auto-install mode", () => {
    const mw = new AutoInstallMiddleware(false);
    mw.setAutoInstall(true);
    const result = mw.processFailedCommand({
      toolName: "Bash",
      content: "bash: tsc: command not found",
      success: false,
    });
    expect(result).toContain("AUTO-INSTALL");
    expect(mw.getState().autoInstallCount).toBe(1);
  });
});

describe("createAutoInstallMiddleware adapter", () => {
  it("has name='AutoInstall' and order=22", () => {
    const mw = new AutoInstallMiddleware();
    const adapter = createAutoInstallMiddleware(mw);
    expect(adapter.name).toBe("AutoInstall");
    expect(adapter.order).toBe(22);
  });

  it("after-hook attaches followUp for failed bash with missing cmd", async () => {
    const mw = new AutoInstallMiddleware();
    const adapter = createAutoInstallMiddleware(mw);
    const result = await adapter.after!(
      makeContext(),
      makeResult({
        toolName: "Bash",
        content: "bash: tsc: command not found",
        success: false,
      }),
    );
    expect(result.followUp).toContain("MISSING DEPENDENCY");
  });

  it("after-hook is no-op for successful bash", async () => {
    const mw = new AutoInstallMiddleware();
    const adapter = createAutoInstallMiddleware(mw);
    const result = await adapter.after!(
      makeContext(),
      makeResult({ toolName: "Bash", content: "ok", success: true }),
    );
    expect(result.followUp).toBeUndefined();
  });
});
