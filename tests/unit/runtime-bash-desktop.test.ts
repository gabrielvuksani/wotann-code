import { describe, it, expect, vi, afterEach } from "vitest";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const executeDesktopActionMock = vi.hoisted(() => vi.fn());

vi.mock("../../src/computer-use/platform-bindings.js", () => ({
  executeDesktopAction: executeDesktopActionMock,
}));

import { WotannRuntime } from "../../src/core/runtime.js";

describe("WotannRuntime Bash desktop execution", () => {
  let tempDir = "";

  afterEach(() => {
    executeDesktopActionMock.mockReset();
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    tempDir = "";
  });

  it("executes safe Bash open commands through the desktop open-path route", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "wotann-runtime-bash-"));
    mkdirSync(join(tempDir, ".wotann"), { recursive: true });
    executeDesktopActionMock.mockReturnValue({
      success: true,
      output: "Opened /Users/test/Downloads",
    });

    const runtime = new WotannRuntime({ workingDir: tempDir });
    (runtime as unknown as {
      infra: {
        bridge: {
          query: () => AsyncGenerator<
            | {
                type: "tool_use";
                content: string;
                provider: "codex";
                model: "gpt-5.3-codex";
                toolName: "Bash";
                toolInput: { command: string; timeout: string };
              }
            | { type: "done"; content: string; provider: "codex"; model: "gpt-5.3-codex" }
          >;
        };
      };
    }).infra = {
      bridge: {
        async *query() {
          yield {
            type: "tool_use",
            content: "{\"command\":\"open ~/Downloads\",\"timeout\":\"120000\"}",
            provider: "codex" as const,
            model: "gpt-5.3-codex" as const,
            toolName: "Bash" as const,
            toolInput: { command: "open ~/Downloads", timeout: "120000" },
          };
          yield {
            type: "done",
            content: "",
            provider: "codex" as const,
            model: "gpt-5.3-codex" as const,
          };
        },
      },
    };

    const text: string[] = [];
    for await (const chunk of runtime.query({ prompt: "Open Downloads" })) {
      if (chunk.type === "text") text.push(chunk.content);
    }

    expect(executeDesktopActionMock).toHaveBeenCalledWith({
      action: "open-path",
      params: { path: "~/Downloads" },
    });
    expect(text.join("")).toContain("[Bash] Opened /Users/test/Downloads");
  });

  it("executes computer_use click actions through the desktop route table", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "wotann-runtime-computer-"));
    mkdirSync(join(tempDir, ".wotann"), { recursive: true });
    executeDesktopActionMock.mockReturnValue({
      success: true,
      output: "Clicked 42, 64",
    });

    const runtime = new WotannRuntime({ workingDir: tempDir });
    (runtime as unknown as {
      infra: {
        bridge: {
          query: () => AsyncGenerator<
            | {
                type: "tool_use";
                content: string;
                provider: "codex";
                model: "gpt-5.3-codex";
                toolName: "computer_use";
                toolInput: { action: string; x: number; y: number };
              }
            | { type: "done"; content: string; provider: "codex"; model: "gpt-5.3-codex" }
          >;
        };
      };
    }).infra = {
      bridge: {
        async *query() {
          yield {
            type: "tool_use",
            content: "{\"action\":\"click\",\"x\":42,\"y\":64}",
            provider: "codex" as const,
            model: "gpt-5.3-codex" as const,
            toolName: "computer_use" as const,
            toolInput: { action: "click", x: 42, y: 64 },
          };
          yield {
            type: "done",
            content: "",
            provider: "codex" as const,
            model: "gpt-5.3-codex" as const,
          };
        },
      },
    };

    const text: string[] = [];
    for await (const chunk of runtime.query({ prompt: "Click the button" })) {
      if (chunk.type === "text") text.push(chunk.content);
    }

    expect(executeDesktopActionMock).toHaveBeenCalledWith({
      action: "click",
      params: { x: "42", y: "64" },
    });
    expect(text.join("")).toContain("[computer_use] Clicked 42, 64");
  });
});
