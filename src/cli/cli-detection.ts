/**
 * CLI auto-detection — discover which AI coding CLIs are installed
 * locally so WOTANN can offer to delegate, share workspaces, or route
 * specific commands.
 *
 * Port of multica's `multica-app/lib/cli-detection.ts` pattern. Useful
 * for users with multiple AI CLIs installed who want WOTANN as the
 * gateway. No vendor bias — every supported CLI is checked equally;
 * the result reports presence/absence with the discovered version.
 *
 * Uses node:child_process `execFile` (NOT shell `exec`) so binary
 * names go directly to the OS spawn primitive — no injection surface
 * because we never construct a shell command line.
 *
 * QUALITY BARS
 *   - QB#1 No vendor bias — uniformly probes every CLI in the registry
 *   - QB#3 Honest stub — `installed: false` is returned for missing
 *     binaries; never silently coerces missing -> "not detected"
 *   - QB#7 Per-call state — each call walks PATH + spawns probes
 *     fresh; no cached map
 */

import { execFile as nodeExecFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(nodeExecFile);

export interface CLIDetectionResult {
  readonly installed: boolean;
  readonly version: string | null;
  readonly path: string | null;
  readonly error: string | null;
}

export interface CLIDefinition {
  readonly id: string;
  readonly displayName: string;
  readonly binaryNames: readonly string[];
  readonly versionArgs?: readonly string[];
  readonly versionRegex?: RegExp;
  readonly url?: string;
}

export const CLI_REGISTRY: ReadonlyArray<CLIDefinition> = Object.freeze([
  {
    id: "claude-code",
    displayName: "Claude Code",
    binaryNames: ["claude-code", "claude"],
    versionRegex: /(\d+\.\d+\.\d+)/,
    url: "https://claude.com/claude-code",
  },
  {
    id: "codex",
    displayName: "OpenAI Codex CLI",
    binaryNames: ["codex"],
    versionRegex: /(\d+\.\d+\.\d+)/,
    url: "https://github.com/openai/codex",
  },
  {
    id: "hermes",
    displayName: "Hermes Agent",
    binaryNames: ["hermes"],
    versionRegex: /(\d+\.\d+\.\d+)/,
    url: "https://github.com/NousResearch/hermes-agent",
  },
  {
    id: "openclaw",
    displayName: "OpenClaw",
    binaryNames: ["openclaw"],
    versionRegex: /(\d+\.\d+\.\d+)/,
    url: "https://github.com/openclaw/openclaw",
  },
  {
    id: "opencode",
    displayName: "OpenCode",
    binaryNames: ["opencode"],
    versionRegex: /(\d+\.\d+\.\d+)/,
    url: "https://opencode.ai",
  },
  {
    id: "gemini-cli",
    displayName: "Gemini CLI",
    binaryNames: ["gemini"],
    versionRegex: /(\d+\.\d+\.\d+)/,
    url: "https://github.com/google-gemini/gemini-cli",
  },
  {
    id: "ollama",
    displayName: "Ollama",
    binaryNames: ["ollama"],
    versionArgs: ["--version"],
    versionRegex: /version is (\d+\.\d+\.\d+)/,
    url: "https://ollama.ai",
  },
  {
    id: "aider",
    displayName: "Aider",
    binaryNames: ["aider"],
    versionRegex: /(\d+\.\d+\.\d+)/,
    url: "https://aider.chat",
  },
  {
    id: "gh-cli",
    displayName: "GitHub CLI",
    binaryNames: ["gh"],
    versionRegex: /version (\d+\.\d+\.\d+)/,
    url: "https://cli.github.com",
  },
] as const);

export async function detectInstalledCLIs(
  options: { readonly timeoutMs?: number } = {},
): Promise<Readonly<Record<string, CLIDetectionResult>>> {
  const timeoutMs = options.timeoutMs ?? 5_000;
  const entries = await Promise.all(
    CLI_REGISTRY.map(async (def) => [def.id, await detectOne(def, timeoutMs)] as const),
  );
  return Object.freeze(Object.fromEntries(entries));
}

export async function detectOne(
  def: CLIDefinition,
  timeoutMs = 5_000,
): Promise<CLIDetectionResult> {
  for (const bin of def.binaryNames) {
    const path = await whichPath(bin);
    if (!path) continue;
    const versionArgs = def.versionArgs ?? ["--version"];
    try {
      const { stdout, stderr } = await execFileAsync(path, [...versionArgs], {
        timeout: timeoutMs,
        maxBuffer: 1024 * 16,
      });
      const text = (stdout || stderr || "").trim();
      const version = extractVersion(text, def.versionRegex);
      return { installed: true, version, path, error: null };
    } catch (err) {
      return {
        installed: true,
        version: null,
        path,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
  return { installed: false, version: null, path: null, error: null };
}

async function whichPath(binary: string): Promise<string | null> {
  if (typeof binary !== "string" || binary.length === 0) return null;
  const cmd = process.platform === "win32" ? "where" : "which";
  try {
    const { stdout } = await execFileAsync(cmd, [binary], {
      timeout: 2_000,
      maxBuffer: 1024 * 4,
    });
    const first = stdout.split(/\r?\n/).find((line) => line.trim().length > 0);
    return first?.trim() ?? null;
  } catch {
    return null;
  }
}

function extractVersion(text: string, regex?: RegExp): string | null {
  if (typeof text !== "string" || text.length === 0) return null;
  if (regex) {
    const m = regex.exec(text);
    return m && m[1] ? m[1] : null;
  }
  const firstLine = text.split(/\r?\n/)[0]?.trim();
  return firstLine && firstLine.length > 0 ? firstLine : null;
}
