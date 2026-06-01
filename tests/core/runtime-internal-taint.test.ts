import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WotannRuntime } from "../../src/core/runtime.js";

describe("WotannRuntime internal dispatch taint gates", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function runtime(): WotannRuntime {
    const dir = mkdtempSync(join(tmpdir(), "wotann-runtime-internal-taint-"));
    dirs.push(dir);
    return new WotannRuntime({ workingDir: dir, enableHooks: false });
  }

  function setToolCall(
    instance: WotannRuntime,
    toolName: string,
    toolInput: Record<string, unknown>,
  ): void {
    (instance as unknown as { infra: { bridge: { query: () => AsyncGenerator<unknown> } } }).infra = {
      bridge: {
        async *query() {
          yield { type: "tool_use", content: "", provider: "codex", model: "gpt-test", toolName, toolInput };
          yield { type: "done", content: "", provider: "codex", model: "gpt-test" };
        },
      },
    };
  }

  async function text(instance: WotannRuntime): Promise<string> {
    const chunks: string[] = [];
    for await (const chunk of instance.query({ prompt: "run internal tool" })) {
      if (chunk.type === "text") chunks.push(chunk.content);
    }
    return chunks.join("");
  }

  it("denies tainted monitor commands before process spawn", async () => {
    const instance = runtime();
    instance.registerInboundTaintSource("untrusted-monitor-command");
    setToolCall(instance, "monitor", { command: "untrusted-monitor-command" });

    expect(await text(instance)).toMatch(/taint policy/i);
  });

  it("denies tainted external MCP values before connector dispatch", async () => {
    const instance = runtime();
    instance.registerInboundTaintSource("deploy-target-42");
    (instance as unknown as { externalMcpTools: unknown[] }).externalMcpTools = [
      { name: "mcp__test__mutate" },
    ];
    setToolCall(instance, "mcp__test__mutate", { value: "deploy-target-42" });

    expect(await text(instance)).toMatch(/taint policy/i);
  });

  it("denies tainted LSP rename values before bundle dispatch", async () => {
    const instance = runtime();
    instance.registerInboundTaintSource("renamed-from-web");
    const dispatch = vi.fn();
    (instance as unknown as { lspAgentTools: unknown }).lspAgentTools = { dispatch };
    setToolCall(instance, "rename_symbol", { name: "before", newName: "renamed-from-web" });

    expect(await text(instance)).toMatch(/taint policy/i);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("registers executed web_fetch output as untrusted web content", async () => {
    const instance = runtime();
    instance.setTaintDecisionBroker({ requestDecision: async () => "allow" });
    (instance as unknown as {
      webFetchTool: {
        fetch: (url: string) => Promise<{ title: string; status: number; markdown: string }>;
      };
    }).webFetchTool = {
      fetch: async () => ({
        title: "Example",
        status: 200,
        markdown: "copied-web-value",
      }),
    };
    setToolCall(instance, "web_fetch", { url: "https://example.com" });

    expect(await text(instance)).toContain("copied-web-value");
    const authorization = await instance.getTaintApprovalCoordinator().authorize({
      sessionId: instance.getSession().id,
      action: {
        tool: "Bash",
        args: { command: "echo copied-web-value" },
        cwd: instance.getWorkingDir(),
      },
    });

    expect(authorization.authorized).toBe(true);
    expect(authorization.receipt.label.integrity).toBe("untrusted");
    expect(authorization.receipt.originPreviews).toEqual([
      expect.objectContaining({ kind: "web-content" }),
    ]);
  });
});
