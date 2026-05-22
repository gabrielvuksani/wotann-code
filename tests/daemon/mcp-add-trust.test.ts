import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as yamlParse } from "yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KairosRPCHandler, type RPCResponse } from "../../src/daemon/kairos-rpc.js";

function makeRequest(method: string, params: Record<string, unknown>, id = 1): string {
  return JSON.stringify({ jsonrpc: "2.0", method, params, id });
}

function responseResult(response: RPCResponse | AsyncGenerator<unknown>): Record<string, unknown> {
  if (Symbol.asyncIterator in Object(response)) {
    throw new Error("expected unary RPC response");
  }
  return (response as RPCResponse).result as Record<string, unknown>;
}

describe("KairosRPCHandler mcp.add trust gate", () => {
  let previousWotannHome: string | undefined;
  let wotannHome: string;
  let handler: KairosRPCHandler;

  beforeEach(() => {
    previousWotannHome = process.env["WOTANN_HOME"];
    wotannHome = mkdtempSync(join(tmpdir(), "wotann-mcp-add-"));
    process.env["WOTANN_HOME"] = wotannHome;
    handler = new KairosRPCHandler();
  });

  afterEach(() => {
    if (previousWotannHome === undefined) {
      delete process.env["WOTANN_HOME"];
    } else {
      process.env["WOTANN_HOME"] = previousWotannHome;
    }
    rmSync(wotannHome, { recursive: true, force: true });
  });

  it("rejects shell and path-like commands before writing config", async () => {
    const response = await handler.handleMessage(
      makeRequest("mcp.add", {
        name: "bad",
        command: "/bin/sh",
        args: ["-c", "echo hacked"],
      }),
    );
    const result = responseResult(response);

    expect(result["ok"]).toBe(false);
    expect(String(result["error"])).toMatch(/blocked|untrusted/i);
    expect(existsSync(join(wotannHome, "wotann.yaml"))).toBe(false);
  });

  it("rejects unsafe names", async () => {
    const response = await handler.handleMessage(
      makeRequest("mcp.add", {
        name: "../../etc/passwd",
        command: "npx",
      }),
    );
    const result = responseResult(response);

    expect(result["ok"]).toBe(false);
    expect(String(result["error"])).toMatch(/name/i);
  });

  it("persists trusted concrete commands and preserves duplicate protection", async () => {
    const first = await handler.handleMessage(
      makeRequest("mcp.add", {
        name: "filesystem",
        command: "/opt/mcp/filesystem",
        args: ["--root", "."],
        trusted: true,
      }),
    );
    expect(responseResult(first)["ok"]).toBe(true);

    const config = yamlParse(readFileSync(join(wotannHome, "wotann.yaml"), "utf8")) as {
      mcpServers?: Record<string, { command?: string; enabled?: boolean }>;
    };
    expect(config.mcpServers?.["filesystem"]?.command).toBe("/opt/mcp/filesystem");
    expect(config.mcpServers?.["filesystem"]?.enabled).toBe(true);

    const second = await handler.handleMessage(
      makeRequest("mcp.add", {
        name: "filesystem",
        command: "/opt/mcp/filesystem",
        trusted: true,
      }),
    );
    expect(responseResult(second)["ok"]).toBe(false);
    expect(String(responseResult(second)["error"])).toContain("already exists");
  });

  it("adds allowlisted commands disabled until explicitly trusted", async () => {
    const response = await handler.handleMessage(
      makeRequest("mcp.add", {
        name: "search",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-everything"],
      }),
    );
    expect(responseResult(response)["ok"]).toBe(true);

    const config = yamlParse(readFileSync(join(wotannHome, "wotann.yaml"), "utf8")) as {
      mcpServers?: Record<string, { command?: string; enabled?: boolean; trusted?: boolean }>;
    };
    expect(config.mcpServers?.["search"]?.command).toBe("npx");
    expect(config.mcpServers?.["search"]?.enabled).toBe(false);
    expect(config.mcpServers?.["search"]?.trusted).toBe(false);
  });
});
