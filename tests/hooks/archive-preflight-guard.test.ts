import { describe, expect, it } from "vitest";
import { archivePreflightGuard } from "../../src/hooks/built-in.js";

describe("ArchivePreflightGuard", () => {
  it("does not treat daemon start as tar extraction", () => {
    const result = archivePreflightGuard.handler({
      event: "PreToolUse",
      toolName: "Bash",
      toolInput: {
        command: "wotann daemon start",
        path: "/Users/gabrielvuksani/Desktop/agent-harness/wotann",
      },
      filePath: "/Users/gabrielvuksani/Desktop/agent-harness/wotann",
      content: JSON.stringify({
        command: "wotann daemon start",
        path: "/Users/gabrielvuksani/Desktop/agent-harness/wotann",
      }),
      timestamp: Date.now(),
    });

    expect(result.action).toBe("allow");
  });

  it("only runs archive validation for extraction commands with archive paths", () => {
    const result = archivePreflightGuard.handler({
      event: "PreToolUse",
      toolName: "Bash",
      toolInput: {
        command: "ls -la /tmp/example.tar.gz",
      },
      content: JSON.stringify({
        command: "ls -la /tmp/example.tar.gz",
      }),
      timestamp: Date.now(),
    });

    expect(result.action).toBe("allow");
  });
});
