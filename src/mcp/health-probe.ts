/**
 * MCP server health probe — answer "is my MCP server actually
 * working?" before the agent tries to invoke it.
 *
 * Pings each configured server, reports response time, list of
 * tools served, and any error encountered. Used at startup to render
 * the live MCP status badge in Desktop/iOS Settings, and on demand
 * via `wotann mcp health`.
 *
 * USAGE
 *
 *   import { probeMcpServers } from "./mcp/health-probe.js";
 *
 *   const report = await probeMcpServers([
 *     { name: "fs", command: "npx", args: ["-y", "fs-server"] },
 *   ]);
 *   //   {
 *   //     fs: { ok: true, latencyMs: 245, toolCount: 4, error: null },
 *   //   }
 *
 * QUALITY BARS
 *   - QB#1 No vendor bias — probes any stdio-based MCP server
 *   - QB#3 Honest stub — failure surfaces with `error?` field
 *   - QB#7 Per-call state — no cached results across calls
 */

import { spawn } from "node:child_process";

export interface McpProbeTarget {
  readonly name: string;
  readonly command: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

export interface McpProbeResult {
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly toolCount: number | null;
  readonly serverInfo: { readonly name: string; readonly version?: string } | null;
  readonly error: string | null;
}

interface ProbeOptions {
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const SAFE_ENV_KEYS = new Set([
  "PATH",
  "HOME",
  "TMPDIR",
  "TEMP",
  "TMP",
  "USER",
  "USERNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "SYSTEMROOT",
  "COMSPEC",
  "PATHEXT",
]);
const SECRET_ENV_PATTERN =
  /(?:TOKEN|SECRET|PASSWORD|PASSWD|API[_-]?KEY|ACCESS[_-]?KEY|PRIVATE[_-]?KEY|CREDENTIAL|AUTH)/i;

export function buildProbeEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  targetEnv: Readonly<Record<string, string>> = {},
): NodeJS.ProcessEnv {
  const safe: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    if (SAFE_ENV_KEYS.has(key) && !SECRET_ENV_PATTERN.test(key)) {
      safe[key] = value;
    }
  }
  for (const [key, value] of Object.entries(targetEnv)) {
    safe[key] = value;
  }
  return safe;
}

/**
 * Probe a single MCP server. Spawns it, sends an initialize message,
 * tools/list message, and shuts down. Returns timing + tool count.
 */
export async function probeOne(
  target: McpProbeTarget,
  options: ProbeOptions = {},
): Promise<McpProbeResult> {
  if (typeof target.command !== "string" || target.command.length === 0) {
    return {
      ok: false,
      latencyMs: 0,
      toolCount: null,
      serverInfo: null,
      error: "command required",
    };
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const start = Date.now();
  return new Promise<McpProbeResult>((resolve) => {
    let resolved = false;
    const finish = (r: McpProbeResult): void => {
      if (resolved) return;
      resolved = true;
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      resolve(r);
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(target.command, [...(target.args ?? [])], {
        stdio: ["pipe", "pipe", "pipe"],
        env: buildProbeEnv(process.env, target.env ?? {}),
      });
    } catch (err) {
      finish({
        ok: false,
        latencyMs: Date.now() - start,
        toolCount: null,
        serverInfo: null,
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    let buffer = "";
    let initResponseSeen = false;
    let toolsSeen = false;
    let toolCount: number | null = null;
    let serverInfo: { name: string; version?: string } | null = null;
    let lastError: string | null = null;

    const timer = setTimeout(() => {
      finish({
        ok: false,
        latencyMs: Date.now() - start,
        toolCount,
        serverInfo,
        error: lastError ?? "timeout",
      });
    }, timeoutMs);

    child.on("error", (err) => {
      lastError = err.message;
      clearTimeout(timer);
      finish({
        ok: false,
        latencyMs: Date.now() - start,
        toolCount: null,
        serverInfo: null,
        error: err.message,
      });
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      const txt = chunk.toString("utf-8");
      if (txt.trim().length > 0) {
        lastError = txt.trim().slice(0, 256);
      }
    });

    child.stdout?.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf-8");
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line.length === 0) continue;
        try {
          const msg = JSON.parse(line) as Record<string, unknown>;
          if (msg["id"] === 1 && msg["result"]) {
            initResponseSeen = true;
            const result = msg["result"] as Record<string, unknown>;
            const info = result["serverInfo"] as Record<string, unknown> | undefined;
            if (info && typeof info["name"] === "string") {
              serverInfo = {
                name: info["name"] as string,
                ...(typeof info["version"] === "string"
                  ? { version: info["version"] as string }
                  : {}),
              };
            }
            child.stdin?.write(
              JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n",
            );
          } else if (msg["id"] === 2 && msg["result"]) {
            toolsSeen = true;
            const result = msg["result"] as Record<string, unknown>;
            const tools = result["tools"];
            if (Array.isArray(tools)) {
              toolCount = tools.length;
            }
            clearTimeout(timer);
            finish({
              ok: initResponseSeen && toolsSeen,
              latencyMs: Date.now() - start,
              toolCount,
              serverInfo,
              error: null,
            });
          }
        } catch {
          /* not JSON — server might be writing logs to stdout, ignore */
        }
      }
    });

    child.on("exit", (code) => {
      if (resolved) return;
      clearTimeout(timer);
      finish({
        ok: false,
        latencyMs: Date.now() - start,
        toolCount,
        serverInfo,
        error: lastError ?? `server exited with code ${code}`,
      });
    });

    const initMsg = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        clientInfo: { name: "wotann-health-probe", version: "1.0" },
      },
    };
    try {
      child.stdin?.write(JSON.stringify(initMsg) + "\n");
    } catch (err) {
      finish({
        ok: false,
        latencyMs: Date.now() - start,
        toolCount: null,
        serverInfo: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

/**
 * Probe multiple MCP servers in parallel. Returns a frozen map keyed
 * by server name.
 */
export async function probeMcpServers(
  targets: readonly McpProbeTarget[],
  options: ProbeOptions = {},
): Promise<Readonly<Record<string, McpProbeResult>>> {
  const results = await Promise.all(
    targets.map(async (t) => [t.name, await probeOne(t, options)] as const),
  );
  return Object.freeze(Object.fromEntries(results));
}

/**
 * Summary line for a single probe result — used by CLI / status badges.
 */
export function formatProbeSummary(name: string, result: McpProbeResult): string {
  if (!result.ok) {
    return `${name}: FAIL (${result.error ?? "unknown error"})`;
  }
  const tools = result.toolCount === null ? "?" : `${result.toolCount}`;
  const info = result.serverInfo ? ` [${result.serverInfo.name}]` : "";
  return `${name}: OK${info} — ${tools} tools, ${result.latencyMs}ms`;
}
