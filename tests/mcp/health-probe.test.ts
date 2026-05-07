import { describe, expect, it } from "vitest";
import {
  buildProbeEnv,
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

  it("strips secret-shaped inherited env while preserving explicit target env", () => {
    const env = buildProbeEnv(
      {
        PATH: "/usr/bin",
        HOME: "/Users/wotann",
        OPENAI_API_KEY: "secret",
        GITHUB_TOKEN: "secret",
        WOTANN_SESSION_SECRET: "secret",
      },
      {
        MCP_SERVER_MODE: "test",
        OPENAI_API_KEY: "explicit-target-value",
      },
    );

    expect(env["PATH"]).toBe("/usr/bin");
    expect(env["HOME"]).toBe("/Users/wotann");
    expect(env["GITHUB_TOKEN"]).toBeUndefined();
    expect(env["WOTANN_SESSION_SECRET"]).toBeUndefined();
    expect(env["MCP_SERVER_MODE"]).toBe("test");
    expect(env["OPENAI_API_KEY"]).toBe("explicit-target-value");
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
