import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { parse as yamlParse } from "yaml";

import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";
import { buildProbeEnv } from "./health-probe.js";
import type { McpToolCallResult, McpToolDefinition } from "./mcp-server.js";

export interface ExternalMcpServerConfig {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly transport: "stdio" | "http";
  readonly env?: Readonly<Record<string, string>>;
  readonly enabled: boolean;
}

export interface ExternalMcpRuntimeTool extends McpToolDefinition {
  readonly server: ExternalMcpServerConfig;
  readonly remoteName: string;
}

interface JsonRpcResponse {
  readonly id?: unknown;
  readonly result?: unknown;
  readonly error?: { readonly message?: string } | unknown;
}

interface McpClientOptions {
  readonly configPath?: string;
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const EMPTY_INPUT_SCHEMA: McpToolDefinition["inputSchema"] = { type: "object", properties: {} };

export function loadConfiguredMcpServers(
  configPath = resolveWotannHomeSubdir("wotann.yaml"),
): readonly ExternalMcpServerConfig[] {
  if (!existsSync(configPath)) return [];
  const parsed = yamlParse(readFileSync(configPath, "utf-8")) as Record<string, unknown> | null;
  const root = parsed ?? {};
  const serversBlock = (root["mcpServers"] ?? root["mcp_servers"]) as Record<string, unknown> | undefined;
  if (!serversBlock || typeof serversBlock !== "object") return [];

  const servers: ExternalMcpServerConfig[] = [];
  for (const [name, raw] of Object.entries(serversBlock)) {
    if (!raw || typeof raw !== "object") continue;
    const obj = raw as Record<string, unknown>;
    const command = typeof obj["command"] === "string" ? obj["command"] : "";
    if (command.length === 0) continue;
    const args = Array.isArray(obj["args"])
      ? obj["args"].filter((arg): arg is string => typeof arg === "string")
      : [];
    const transport = obj["transport"] === "http" ? "http" : "stdio";
    const env =
      obj["env"] && typeof obj["env"] === "object"
        ? Object.fromEntries(
            Object.entries(obj["env"] as Record<string, unknown>).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
          )
        : undefined;
    servers.push({
      name,
      command,
      args,
      transport,
      ...(env && Object.keys(env).length > 0 ? { env } : {}),
      enabled: obj["enabled"] === true,
    });
  }
  return servers;
}

export function toRuntimeMcpToolName(serverName: string, toolName: string): string {
  return `mcp__${sanitizeToolSegment(serverName)}__${sanitizeToolSegment(toolName)}`;
}

export async function loadEnabledMcpRuntimeTools(
  options: McpClientOptions = {},
): Promise<readonly ExternalMcpRuntimeTool[]> {
  const servers = loadConfiguredMcpServers(options.configPath).filter((server) => server.enabled);
  const toolSets = await Promise.all(
    servers.map(async (server) => {
      if (server.transport !== "stdio") return [];
      try {
        const tools = await listMcpTools(server, options);
        return tools.map((tool) => ({
          name: toRuntimeMcpToolName(server.name, tool.name),
          description: `[MCP:${server.name}] ${tool.description}`,
          inputSchema: tool.inputSchema,
          server,
          remoteName: tool.name,
        }));
      } catch (err) {
        console.warn(
          `[WOTANN] MCP server '${server.name}' tools/list failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return [];
      }
    }),
  );
  return Object.freeze(toolSets.flat());
}

export async function callMcpRuntimeTool(
  tool: ExternalMcpRuntimeTool,
  args: Record<string, unknown>,
  options: McpClientOptions = {},
): Promise<McpToolCallResult> {
  if (tool.server.transport !== "stdio") {
    return textResult(`MCP transport '${tool.server.transport}' is not supported by runtime dispatch`, true);
  }
  const result = await requestMcpServer(
    tool.server,
    { method: "tools/call", params: { name: tool.remoteName, arguments: args } },
    options,
  );
  const payload = result as Record<string, unknown>;
  const content = Array.isArray(payload["content"])
    ? (payload["content"] as McpToolCallResult["content"])
    : [{ type: "text" as const, text: JSON.stringify(payload) }];
  return {
    content,
    ...(payload["isError"] === true ? { isError: true } : {}),
  };
}

async function listMcpTools(
  server: ExternalMcpServerConfig,
  options: McpClientOptions,
): Promise<readonly McpToolDefinition[]> {
  const result = (await requestMcpServer(server, { method: "tools/list" }, options)) as Record<
    string,
    unknown
  >;
  const tools = result["tools"];
  if (!Array.isArray(tools)) return [];
  return tools
    .filter((raw): raw is Record<string, unknown> => Boolean(raw) && typeof raw === "object")
    .map((raw) => ({
      name: typeof raw["name"] === "string" ? raw["name"] : "",
      description: typeof raw["description"] === "string" ? raw["description"] : "",
      inputSchema:
        raw["inputSchema"] && typeof raw["inputSchema"] === "object"
          ? (raw["inputSchema"] as McpToolDefinition["inputSchema"])
          : EMPTY_INPUT_SCHEMA,
    }))
    .filter((tool) => tool.name.length > 0);
}

function requestMcpServer(
  server: ExternalMcpServerConfig,
  request: { readonly method: string; readonly params?: Record<string, unknown> },
  options: McpClientOptions,
): Promise<unknown> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const child = spawn(server.command, [...server.args], {
      stdio: ["pipe", "pipe", "pipe"],
      env: buildProbeEnv(process.env, server.env ?? {}),
    });
    let buffer = "";
    let initialized = false;
    let settled = false;
    let lastError = "";
    const finish = (err: Error | null, value?: unknown): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill();
      } catch {
        // Process may already be gone.
      }
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(() => {
      finish(new Error(lastError || `MCP request '${request.method}' timed out`));
    }, timeoutMs);

    child.on("error", (err) => finish(err));
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf-8").trim();
      if (text.length > 0) lastError = text.slice(0, 512);
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf-8");
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line.length === 0) continue;
        let msg: JsonRpcResponse;
        try {
          msg = JSON.parse(line) as JsonRpcResponse;
        } catch {
          continue;
        }
        if (msg.error) {
          const message =
            typeof msg.error === "object" &&
            msg.error !== null &&
            typeof (msg.error as { message?: unknown }).message === "string"
              ? ((msg.error as { message: string }).message)
              : JSON.stringify(msg.error);
          finish(new Error(message));
          return;
        }
        if (msg.id === 1 && msg.result !== undefined && !initialized) {
          initialized = true;
          child.stdin?.write(
            JSON.stringify({ jsonrpc: "2.0", id: 2, method: request.method, params: request.params }) +
              "\n",
          );
          continue;
        }
        if (msg.id === 2 && msg.result !== undefined) {
          finish(null, msg.result);
          return;
        }
      }
    });
    child.on("exit", (code) => {
      if (!settled) finish(new Error(lastError || `MCP server exited with code ${code}`));
    });

    child.stdin?.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          clientInfo: { name: "wotann-runtime", version: "1.0.0" },
        },
      }) + "\n",
    );
  });
}

function sanitizeToolSegment(value: string): string {
  const sanitized = value.replace(/[^A-Za-z0-9_-]/g, "_").replace(/_+/g, "_");
  return sanitized.length > 0 ? sanitized : "tool";
}

function textResult(text: string, isError: boolean): McpToolCallResult {
  return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) };
}
