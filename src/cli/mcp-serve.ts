import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import type { MemoryEntry, MemoryLayer, MemoryStore } from "../memory/store.js";
import type { MemoryStoreLike } from "../mcp/memory-tool-shim.js";

const execFileAsync = promisify(execFile);

const MEMORY_LAYERS: readonly MemoryLayer[] = [
  "auto_capture",
  "core_blocks",
  "working",
  "knowledge_graph",
  "archival",
  "recall",
  "team",
  "proactive",
];

export type McpServeWorkspaceSource =
  | "option"
  | "WOTANN_PROJECT_DIR"
  | "CLAUDE_PROJECT_DIR"
  | "cwd";

export type McpServeWorkspaceResolution =
  | {
      readonly ok: true;
      readonly workspaceDir: string;
      readonly source: McpServeWorkspaceSource;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export function resolveMcpServeWorkspaceDir(input: {
  readonly workspace?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
}): McpServeWorkspaceResolution {
  const env = input.env ?? process.env;
  const cwd = input.cwd ?? process.cwd();
  const candidates: readonly { raw: string | undefined; source: McpServeWorkspaceSource }[] = [
    { raw: input.workspace, source: "option" },
    { raw: env["WOTANN_PROJECT_DIR"], source: "WOTANN_PROJECT_DIR" },
    { raw: env["CLAUDE_PROJECT_DIR"], source: "CLAUDE_PROJECT_DIR" },
    { raw: cwd, source: "cwd" },
  ];

  const selected = candidates.find((candidate) => {
    return typeof candidate.raw === "string" && candidate.raw.trim().length > 0;
  });
  const raw = selected?.raw ?? cwd;
  const source = selected?.source ?? "cwd";
  const workspaceDir = resolve(cwd, raw);

  if (!existsSync(workspaceDir)) {
    return { ok: false, error: `MCP workspace does not exist: ${workspaceDir}` };
  }
  if (!statSync(workspaceDir).isDirectory()) {
    return { ok: false, error: `MCP workspace is not a directory: ${workspaceDir}` };
  }
  return { ok: true, workspaceDir, source };
}

export interface McpServeSkillRoot {
  readonly path: string;
  readonly source: "WOTANN_PLUGIN_ROOT" | "CLAUDE_PLUGIN_ROOT";
}

export function resolveMcpServeSkillRoots(input: {
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
}): readonly McpServeSkillRoot[] {
  const env = input.env ?? process.env;
  const cwd = input.cwd ?? process.cwd();
  const roots: McpServeSkillRoot[] = [];
  const seen = new Set<string>();
  const sources: readonly McpServeSkillRoot["source"][] = [
    "WOTANN_PLUGIN_ROOT",
    "CLAUDE_PLUGIN_ROOT",
  ];

  for (const source of sources) {
    const raw = env[source];
    if (typeof raw !== "string" || raw.trim().length === 0) continue;
    const root = resolve(cwd, raw);
    for (const candidate of [root, resolve(root, "skills")]) {
      if (seen.has(candidate)) continue;
      if (!existsSync(candidate) || !statSync(candidate).isDirectory()) continue;
      roots.push({ path: candidate, source });
      seen.add(candidate);
    }
  }

  return roots;
}

export interface WorkspaceDelta {
  readonly modified: readonly string[];
  readonly added: readonly string[];
  readonly deleted: readonly string[];
}

export async function readWorkspaceGitDelta(workspaceDir: string): Promise<WorkspaceDelta> {
  try {
    const { stdout } = await execFileAsync("git", ["status", "--porcelain=v1"], {
      cwd: workspaceDir,
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
    });
    const modified: string[] = [];
    const added: string[] = [];
    const deleted: string[] = [];

    for (const rawLine of stdout.split("\n")) {
      if (rawLine.trim().length === 0) continue;
      const xy = rawLine.slice(0, 2);
      const file = parsePorcelainPath(rawLine);
      if (file.length === 0) continue;
      if (xy.includes("D")) {
        deleted.push(file);
      } else if (xy.includes("A") || xy === "??") {
        added.push(file);
      } else {
        modified.push(file);
      }
    }

    return {
      modified: Object.freeze(modified),
      added: Object.freeze(added),
      deleted: Object.freeze(deleted),
    };
  } catch {
    return { modified: [], added: [], deleted: [] };
  }
}

function parsePorcelainPath(line: string): string {
  const raw = line.slice(3).trim();
  const renameArrow = " -> ";
  const renameIndex = raw.indexOf(renameArrow);
  const path = renameIndex >= 0 ? raw.slice(renameIndex + renameArrow.length) : raw;
  return path.replace(/^"|"$/g, "");
}

export function createMemoryStoreLike(store: MemoryStore): MemoryStoreLike {
  return {
    list(prefix: string) {
      return Object.freeze(
        MEMORY_LAYERS.flatMap((layer) => store.getByLayer(layer))
          .filter((entry) => entry.key.startsWith(prefix))
          .map(toMemoryStoreLikeEntry),
      );
    },
    get(id: string) {
      const entry = store.getById(id);
      return entry ? toMemoryStoreLikeEntry(entry) : null;
    },
    insert(entry) {
      const id = randomUUID();
      store.insert({
        id,
        layer: "core_blocks",
        blockType: "reference",
        key: entry.key,
        value: entry.value,
        ...(entry.sessionId !== undefined ? { sessionId: entry.sessionId } : {}),
        verified: false,
        confidence: 1,
        freshnessScore: 1,
        confidenceLevel: 1,
        verificationStatus: "unverified",
      });
      return { id };
    },
    updateValue(id: string, newValue: string) {
      const existing = store.getById(id);
      if (!existing) return false;
      store.update(id, { value: newValue });
      return true;
    },
    remove(id: string) {
      const existing = store.getById(id);
      if (!existing) return false;
      store.delete(id);
      return true;
    },
  };
}

function toMemoryStoreLikeEntry(entry: MemoryEntry): { id: string; key: string; value: string } {
  return { id: entry.id, key: entry.key, value: entry.value };
}
