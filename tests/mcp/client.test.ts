import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  callMcpRuntimeTool,
  loadConfiguredMcpServers,
  loadEnabledMcpRuntimeTools,
} from "../../src/mcp/client.js";

describe("external MCP runtime client", () => {
  let dir: string;
  let serverPath: string;
  let configPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "wotann-mcp-client-"));
    serverPath = join(dir, "fake-mcp-server.mjs");
    configPath = join(dir, "wotann.yaml");
    writeFileSync(
      serverPath,
      `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
function send(id, result) { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n"); }
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send(msg.id, { protocolVersion: "2024-11-05", serverInfo: { name: "fake", version: "1.0.0" } });
  } else if (msg.method === "tools/list") {
    send(msg.id, { tools: [{ name: "echo.value", description: "Echo a value", inputSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] } }] });
  } else if (msg.method === "tools/call") {
    send(msg.id, { content: [{ type: "text", text: "echo:" + msg.params.arguments.value }] });
  }
});
`,
      "utf-8",
    );
    chmodSync(serverPath, 0o755);
    writeFileSync(
      configPath,
      [
        "mcpServers:",
        "  fake:",
        `    command: ${JSON.stringify(process.execPath)}`,
        "    args:",
        `      - ${JSON.stringify(serverPath)}`,
        "    transport: stdio",
        "    enabled: true",
        "  disabled:",
        `    command: ${JSON.stringify(process.execPath)}`,
        "    args:",
        `      - ${JSON.stringify(serverPath)}`,
        "    transport: stdio",
        "    enabled: false",
        "",
      ].join("\n"),
      "utf-8",
    );
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("loads only enabled stdio server tools into runtime-safe tool names", async () => {
    const configured = loadConfiguredMcpServers(configPath);
    expect(configured).toHaveLength(2);

    const tools = await loadEnabledMcpRuntimeTools({ configPath, timeoutMs: 2000 });
    expect(tools).toHaveLength(1);
    expect(tools[0]?.name).toBe("mcp__fake__echo_value");
    expect(tools[0]?.description).toContain("[MCP:fake]");
  });

  it("calls the backing MCP server tool over JSON-RPC stdio", async () => {
    const tools = await loadEnabledMcpRuntimeTools({ configPath, timeoutMs: 2000 });
    const result = await callMcpRuntimeTool(tools[0]!, { value: "hello" }, { timeoutMs: 2000 });

    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toBe("echo:hello");
  });
});
