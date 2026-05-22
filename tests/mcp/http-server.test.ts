import { afterEach, describe, expect, it } from "vitest";
import { startMcpHttpServer, type McpHttpServerHandle } from "../../src/mcp/http-server.js";
import type { ToolHostAdapter } from "../../src/mcp/mcp-server.js";

const adapter: ToolHostAdapter = {
  listTools: () => [
    {
      name: "echo",
      description: "Echo input",
      inputSchema: { type: "object", properties: { text: { type: "string" } } },
    },
  ],
  async callTool(_name, args) {
    return { content: [{ type: "text", text: String(args["text"] ?? "") }] };
  },
};

describe("MCP Streamable HTTP server", () => {
  let handle: McpHttpServerHandle | undefined;

  afterEach(async () => {
    await handle?.close();
    handle = undefined;
  });

  it("creates an HTTP session on initialize and requires it for later calls", async () => {
    handle = await startMcpHttpServer({
      info: { name: "wotann-test", version: "0.0.0" },
      adapter,
    });

    const init = await fetch(handle.url, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1:9999" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25" },
      }),
    });
    expect(init.status).toBe(200);
    const sessionId = init.headers.get("mcp-session-id");
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);

    const missing = await fetch(handle.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    expect(missing.status).toBe(400);

    const tools = await fetch(handle.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "mcp-session-id": sessionId!,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} }),
    });
    expect(tools.status).toBe(200);
    await expect(tools.json()).resolves.toMatchObject({
      jsonrpc: "2.0",
      id: 3,
      result: { tools: [{ name: "echo" }] },
    });
  });

  it("blocks disallowed browser origins", async () => {
    handle = await startMcpHttpServer({
      info: { name: "wotann-test", version: "0.0.0" },
      adapter,
      allowedOrigins: ["http://allowed.local"],
    });

    const response = await fetch(handle.url, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://evil.local" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    expect(response.status).toBe(403);
  });
});
