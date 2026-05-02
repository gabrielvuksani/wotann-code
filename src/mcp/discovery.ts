/**
 * MCP server discovery — scan known upstream tool config paths to
 * find pre-configured MCP servers the user can import into WOTANN.
 *
 * Closes a fresh-install UX gap: users coming from Claude Desktop,
 * Cursor, Windsurf, or other MCP-aware tools have already gone
 * through the pain of authoring `mcpServers` blocks. WOTANN should
 * read those, present them as options, and let the user opt-in
 * with a single click instead of re-authoring everything.
 *
 * USAGE
 *
 *   import { discoverMcpServers } from "./mcp/discovery.js";
 *
 *   const sources = await discoverMcpServers();
 *   //   [
 *   //     { source: "claude-desktop", servers: { ... }, path: "..." },
 *   //     { source: "cursor", servers: { ... }, path: "..." },
 *   //   ]
 *
 * QUALITY BARS
 *   - QB#1 No vendor bias — every known source is probed equally
 *   - QB#3 Honest stub — paths that don't exist or fail to parse are
 *     reported with `error?` rather than silently dropped
 *   - QB#7 Per-call state — each call re-scans paths fresh
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir, platform } from "node:os";

/**
 * The shape MCP servers use in upstream config files. Mirrors the
 * Anthropic-published schema in `claude_desktop_config.json`.
 */
export interface DiscoveredMcpServer {
  readonly command: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly transport?: "stdio" | "sse" | "http";
}

export interface DiscoveredSource {
  readonly source: string;
  /** Absolute path to the config file (or null if file doesn't exist). */
  readonly path: string | null;
  /** Found when the file exists and parsed successfully. */
  readonly servers: Readonly<Record<string, DiscoveredMcpServer>>;
  /** Set when probe failed (path exists but unreadable / unparseable). */
  readonly error: string | null;
}

interface SourceProbe {
  readonly id: string;
  readonly displayName: string;
  /** Resolves to the absolute config path. Returns null if the
   *  upstream tool isn't installed (e.g. wrong OS). */
  readonly resolvePath: () => string | null;
  /** Reads the config and extracts the mcpServers object. */
  readonly extract: (raw: unknown) => Readonly<Record<string, DiscoveredMcpServer>>;
}

const SOURCE_PROBES: ReadonlyArray<SourceProbe> = Object.freeze([
  {
    id: "claude-desktop",
    displayName: "Claude Desktop",
    resolvePath: () => {
      if (platform() === "darwin") {
        return join(
          homedir(),
          "Library",
          "Application Support",
          "Claude",
          "claude_desktop_config.json",
        );
      }
      if (platform() === "win32") {
        const appdata = process.env["APPDATA"];
        return appdata ? join(appdata, "Claude", "claude_desktop_config.json") : null;
      }
      return join(homedir(), ".config", "Claude", "claude_desktop_config.json");
    },
    extract: (raw: unknown) => extractMcpServersField(raw, "mcpServers"),
  },
  {
    id: "cursor-global",
    displayName: "Cursor (global)",
    resolvePath: () => join(homedir(), ".cursor", "mcp.json"),
    extract: (raw: unknown) => extractMcpServersField(raw, "mcpServers"),
  },
  {
    id: "windsurf",
    displayName: "Windsurf",
    resolvePath: () => join(homedir(), ".codeium", "windsurf", "mcp_config.json"),
    extract: (raw: unknown) => extractMcpServersField(raw, "mcpServers"),
  },
  {
    id: "claude-code",
    displayName: "Claude Code (CLI)",
    resolvePath: () => {
      const candidate = join(homedir(), ".claude", "settings.json");
      return existsSync(candidate) ? candidate : null;
    },
    extract: (raw: unknown) => extractMcpServersField(raw, "mcpServers"),
  },
  {
    id: "vscode-codeium",
    displayName: "VSCode (Codeium MCP)",
    resolvePath: () => {
      if (platform() === "darwin") {
        return join(
          homedir(),
          "Library",
          "Application Support",
          "Code",
          "User",
          "globalStorage",
          "codeium.codeium",
          "mcp_config.json",
        );
      }
      return null;
    },
    extract: (raw: unknown) => extractMcpServersField(raw, "mcpServers"),
  },
] as const);

/**
 * Probe every known source in parallel. Returns a list of results,
 * one per source. Sources with no config installed return `servers:
 * {}` and `path: null`. Sources with parse errors return the path
 * plus an `error` message.
 */
export async function discoverMcpServers(): Promise<readonly DiscoveredSource[]> {
  const results = await Promise.all(SOURCE_PROBES.map(probeSource));
  return Object.freeze(results);
}

/**
 * Total server count across all discovered sources, deduplicated by
 * server name. When two sources declare the same name (e.g. both
 * Cursor and Claude Desktop have a `filesystem` server), the first-
 * seen wins (probe order: Claude Desktop -> Cursor -> Windsurf -> ...)
 */
export function totalUniqueServers(sources: readonly DiscoveredSource[]): number {
  const seen = new Set<string>();
  for (const src of sources) {
    for (const name of Object.keys(src.servers)) {
      seen.add(name);
    }
  }
  return seen.size;
}

/**
 * Flatten + dedupe across sources. Caller can pass this directly to
 * the import flow to register all discovered servers in wotann.yaml.
 */
export function flattenDiscovered(
  sources: readonly DiscoveredSource[],
): Readonly<Record<string, DiscoveredMcpServer & { readonly source: string }>> {
  const out: Record<string, DiscoveredMcpServer & { source: string }> = {};
  for (const src of sources) {
    for (const [name, server] of Object.entries(src.servers)) {
      if (out[name]) continue;
      out[name] = { ...server, source: src.source };
    }
  }
  return Object.freeze(out);
}

async function probeSource(probe: SourceProbe): Promise<DiscoveredSource> {
  const path = probe.resolvePath();
  if (!path) {
    return {
      source: probe.id,
      path: null,
      servers: Object.freeze({}),
      error: null,
    };
  }
  if (!existsSync(path)) {
    return {
      source: probe.id,
      path,
      servers: Object.freeze({}),
      error: null,
    };
  }
  try {
    const raw = readFileSync(path, "utf-8");
    const parsed = JSON.parse(raw) as unknown;
    return {
      source: probe.id,
      path,
      servers: probe.extract(parsed),
      error: null,
    };
  } catch (err) {
    return {
      source: probe.id,
      path,
      servers: Object.freeze({}),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function extractMcpServersField(
  raw: unknown,
  key: string,
): Readonly<Record<string, DiscoveredMcpServer>> {
  if (!raw || typeof raw !== "object") return Object.freeze({});
  const obj = (raw as Record<string, unknown>)[key];
  if (!obj || typeof obj !== "object") return Object.freeze({});
  const out: Record<string, DiscoveredMcpServer> = {};
  for (const [name, val] of Object.entries(obj as Record<string, unknown>)) {
    if (!val || typeof val !== "object") continue;
    const v = val as Record<string, unknown>;
    const command = typeof v["command"] === "string" ? (v["command"] as string) : null;
    if (!command) continue;
    const args = Array.isArray(v["args"])
      ? (v["args"] as unknown[]).filter((a): a is string => typeof a === "string")
      : undefined;
    const env: Record<string, string> | undefined =
      v["env"] && typeof v["env"] === "object"
        ? Object.fromEntries(
            Object.entries(v["env"] as Record<string, unknown>).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
          )
        : undefined;
    const transport =
      v["transport"] === "sse" || v["transport"] === "http" || v["transport"] === "stdio"
        ? (v["transport"] as "stdio" | "sse" | "http")
        : undefined;
    out[name] = Object.freeze({
      command,
      ...(args && args.length > 0 ? { args } : {}),
      ...(env && Object.keys(env).length > 0 ? { env } : {}),
      ...(transport ? { transport } : {}),
    });
  }
  return Object.freeze(out);
}
