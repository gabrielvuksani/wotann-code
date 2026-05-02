import { describe, expect, it } from "vitest";
import {
  formatProbeSummary,
  probeOne,
  probeMcpServers,
} from "../../src/mcp/health-probe.js";

describe("MCP health probe", () => {
  it("rejects empty command (honest stub per QB#3)", async () => {
    const result = await probeOne({ name: "x", command: "" }, { timeoutMs: 200 });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("command required");
  });

  it("times out on a process that never speaks the protocol", async () => {
    const result = await probeOne(
      { name: "sleeper", command: "sleep", args: ["1"] },
      { timeoutMs: 300 },
    );
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBeGreaterThanOrEqual(200);
    expect(result.latencyMs).toBeLessThan(2000);
  });

  it("reports an error when binary doesn't exist", async () => {
    const result = await probeOne(
      { name: "ghost", command: "wotann-test-nonexistent-binary-xyz" },
      { timeoutMs: 500 },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
    expect(result.toolCount).toBeNull();
  });

  it("probeMcpServers returns frozen map keyed by name", async () => {
    const result = await probeMcpServers(
      [{ name: "a", command: "wotann-test-fake" }],
      { timeoutMs: 200 },
    );
    expect(Object.isFrozen(result)).toBe(true);
    expect(result["a"]).toBeDefined();
    expect(result["a"]?.ok).toBe(false);
  });

  it("probeMcpServers handles parallel probes", async () => {
    const result = await probeMcpServers(
      [
        { name: "a", command: "wotann-test-fake-1" },
        { name: "b", command: "wotann-test-fake-2" },
        { name: "c", command: "wotann-test-fake-3" },
      ],
      { timeoutMs: 200 },
    );
    expect(Object.keys(result).length).toBe(3);
  });

  it("formatProbeSummary renders OK case", () => {
    const out = formatProbeSummary("fs", {
      ok: true,
      latencyMs: 245,
      toolCount: 4,
      serverInfo: { name: "filesystem", version: "1.0" },
      error: null,
    });
    expect(out).toContain("OK");
    expect(out).toContain("filesystem");
    expect(out).toContain("4 tools");
    expect(out).toContain("245ms");
  });

  it("formatProbeSummary renders FAIL case", () => {
    const out = formatProbeSummary("fs", {
      ok: false,
      latencyMs: 0,
      toolCount: null,
      serverInfo: null,
      error: "ENOENT",
    });
    expect(out).toContain("FAIL");
    expect(out).toContain("ENOENT");
  });
});
