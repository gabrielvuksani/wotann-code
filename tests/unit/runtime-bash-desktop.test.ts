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
    const requestDecision = vi.fn(async () => "allow" as const);
    runtime.setTaintDecisionBroker({ requestDecision });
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
    expect(requestDecision).toHaveBeenCalledOnce();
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

  it("denies tainted inline Bash before the desktop route executes", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "wotann-runtime-bash-taint-"));
    mkdirSync(join(tempDir, ".wotann"), { recursive: true });
    const runtime = new WotannRuntime({ workingDir: tempDir });
    runtime.registerInboundTaintSource("https://example.com/untrusted-target");
    (runtime as unknown as { infra: { bridge: { query: () => AsyncGenerator<unknown> } } }).infra = {
      bridge: {
        async *query() {
          yield {
            type: "tool_use",
            content: "",
            provider: "codex",
            model: "gpt-5.3-codex",
            toolName: "bash",
            toolInput: { command: "open https://example.com/untrusted-target" },
          };
          yield { type: "done", content: "", provider: "codex", model: "gpt-5.3-codex" };
        },
      },
    };

    const text: string[] = [];
    for await (const chunk of runtime.query({ prompt: "open the target" })) {
      if (chunk.type === "text") text.push(chunk.content);
    }

    expect(executeDesktopActionMock).not.toHaveBeenCalled();
    expect(text.join("")).toMatch(/taint policy/i);
  });

  it("denies tainted computer-use typing before the desktop route executes", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "wotann-runtime-computer-taint-"));
    mkdirSync(join(tempDir, ".wotann"), { recursive: true });
    const runtime = new WotannRuntime({ workingDir: tempDir });
    runtime.registerInboundTaintSource("deploy-target-42");
    (runtime as unknown as { infra: { bridge: { query: () => AsyncGenerator<unknown> } } }).infra = {
      bridge: {
        async *query() {
          yield {
            type: "tool_use",
            content: "",
            provider: "codex",
            model: "gpt-5.3-codex",
            toolName: "computer_use",
            toolInput: { action: "type", text: "deploy-target-42" },
          };
          yield { type: "done", content: "", provider: "codex", model: "gpt-5.3-codex" };
        },
      },
    };

    const text: string[] = [];
    for await (const chunk of runtime.query({ prompt: "type the target" })) {
      if (chunk.type === "text") text.push(chunk.content);
    }

    expect(executeDesktopActionMock).not.toHaveBeenCalled();
    expect(text.join("")).toMatch(/taint policy/i);
  });

  it("blocks private web_fetch arguments before network dispatch", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "wotann-runtime-fetch-taint-"));
    mkdirSync(join(tempDir, ".wotann"), { recursive: true });
    const runtime = new WotannRuntime({ workingDir: tempDir, enableHooks: false });
    const fetch = vi.fn();
    (runtime as unknown as { webFetchTool: { fetch: typeof fetch } }).webFetchTool = { fetch };
    (runtime as unknown as { infra: { bridge: { query: () => AsyncGenerator<unknown> } } }).infra = {
      bridge: {
        async *query() {
          yield {
            type: "tool_use",
            content: "",
            provider: "codex",
            model: "gpt-5.3-codex",
            toolName: "web_fetch",
            toolInput: { url: "https://example.com/sk-abcdefghijklmnopqrstuvwxyz12345678" },
          };
          yield { type: "done", content: "", provider: "codex", model: "gpt-5.3-codex" };
        },
      },
    };

    const text: string[] = [];
    for await (const chunk of runtime.query({ prompt: "fetch the url" })) {
      if (chunk.type === "text") text.push(chunk.content);
    }

    expect(fetch).not.toHaveBeenCalled();
    expect(text.join("")).toMatch(/taint policy/i);
  });
});
