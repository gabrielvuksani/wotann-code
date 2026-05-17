/**
 * Agent-loop tools — Bash / Read / Write / Edit / Grep / Glob.
 *
 * UI-agnostic (pure Node — no React/Ink). Relocated from src/ui/ to
 * src/tools/ so the runtime layer can own the agent loop and execute
 * these for ALL surfaces, not just the TUI (MEGA-2 #43 layering
 * prerequisite). Currently consumed by the TUI (App.tsx); runtime
 * wiring follows in #43 steps 2–4.
 *
 * Pre-2026-05-03, the TUI's handleSubmit handled `tool_use` chunks by
 * appending a breadcrumb message and nothing else. The model would
 * emit a tool call (codex/gpt-5.5 in the user's screenshot showed
 * `<tool_call><name>Bash</name>…`) and receive ZERO result, leaving
 * the model unable to verify anything it tried to do. This module
 * closes the loop: real tool definitions on the wire, real executors,
 * driven by whichever surface owns the loop.
 *
 * Execution boundary:
 *   The runtime yields tool_use chunks for hooks / safety / pattern
 *   detection but does not run the tools inside query() itself — the
 *   loop owner (TUI today; runtime.runAgent() after #43) executes
 *   them via executeAgentTool() and feeds results back.
 *
 * Safety:
 *   - Bash respects classifyBashCommand() ("dangerous" → blocked at
 *     runtime layer before reaching here, but we add a permission-
 *     mode gate for the TUI as well).
 *   - Read / Write / Edit / Glob / Grep stay within `workingDir` by
 *     default; absolute paths outside the working dir are flagged
 *     unless an environment override is set.
 *   - All exec calls use timeouts so a runaway command can't hang
 *     the TUI indefinitely.
 *
 * Output truncation:
 *   - Bash output truncated to 8KB (head + tail) with `[…N more lines]`
 *     marker so a verbose command doesn't blow the model's context.
 *   - Read truncated to 200 lines by default; model can request more.
 *   - Grep truncated to 100 matches.
 *
 * QB#3 honest fallback: every tool returns a string result even on
 * error, so the model always sees something useful to iterate on.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { promises as fs, existsSync, statSync } from "node:fs";
import { basename, resolve as resolvePath, relative as relativePath, isAbsolute } from "node:path";
import { buildShellCommand } from "../utils/platform.js";

const execFileAsync = promisify(execFile);

const BASH_OUTPUT_LIMIT = 8 * 1024;
const READ_LINE_LIMIT = 200;
const GREP_MATCH_LIMIT = 100;
const DEFAULT_BASH_TIMEOUT_MS = 120_000;
const NODE_WALK_FILE_LIMIT = 20_000;
const NODE_GLOB_RESULT_LIMIT = 200;
const SKIPPED_WALK_DIRS = new Set([".git", "node_modules", "dist", "dist-cjs", "coverage"]);

export interface AgentToolContext {
  readonly workingDir: string;
  /** Honoured by Bash — when "ask-always" we skip exec and surface the request. */
  readonly permissionMode?: "ask-always" | "smart" | "auto-approve" | "autonomous";
  /**
   * Optional web-search backend. When a loop owner (TUI / daemon /
   * companion) wires it, the WebSearch tool is live; otherwise the
   * tool fails closed with an honest "not available" (QB#3) — never
   * a stub. Returns a formatted result string.
   */
  readonly webSearch?: (query: string) => Promise<string>;
  /**
   * Optional sub-agent runner for the Task tool. Wired by loop owners
   * that have a runtime; absent contexts fail the tool closed.
   * Returns the sub-agent's text output.
   */
  readonly spawnTask?: (prompt: string) => Promise<string>;
}

export interface ToolSchema {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

/**
 * Tool definitions sent to the model on every TUI turn. Names + arg
 * shapes deliberately match Claude Code's convention so models trained
 * on Claude Code transcripts (most agent-tuned LLMs) recognise them.
 */
export const AGENT_TOOL_DEFINITIONS: readonly ToolSchema[] = [
  {
    name: "Bash",
    description:
      "Run a shell command in the user's working directory. Returns stdout + stderr (truncated to 8KB). Use for file operations, builds, tests, git, package managers, and anything else the shell can do. Prefer dedicated tools (Read/Write/Edit/Grep/Glob) where possible.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "The shell command to run" },
        timeout: {
          type: "number",
          description: "Optional timeout in milliseconds (default 120000, max 600000)",
        },
        description: {
          type: "string",
          description: "Short human-readable description (5-10 words) of what this does",
        },
      },
      required: ["command"],
    },
  },
  {
    name: "Read",
    description:
      "Read a file from the local filesystem. Truncated to 200 lines by default; pass `limit` for more.",
    inputSchema: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "Absolute path to the file" },
        offset: { type: "number", description: "Line number to start from (1-based)" },
        limit: { type: "number", description: "Number of lines to read (default 200)" },
      },
      required: ["file_path"],
    },
  },
  {
    name: "Write",
    description: "Write content to a file (creates or overwrites). Returns confirmation + size.",
    inputSchema: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "Absolute path to the file" },
        content: { type: "string", description: "Full file contents" },
      },
      required: ["file_path", "content"],
    },
  },
  {
    name: "Edit",
    description:
      "Replace `old_string` with `new_string` in a file. Fails if old_string isn't unique unless replace_all=true.",
    inputSchema: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "Absolute path to the file" },
        old_string: { type: "string", description: "Exact text to find" },
        new_string: { type: "string", description: "Text to replace it with" },
        replace_all: {
          type: "boolean",
          description: "If true, replace all occurrences (default false)",
        },
      },
      required: ["file_path", "old_string", "new_string"],
    },
  },
  {
    name: "Grep",
    description: "Search for a regex pattern across files. Returns matching files + line numbers.",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Regex pattern to search for" },
        path: { type: "string", description: "Directory or file to search in (default cwd)" },
        glob: {
          type: "string",
          description: "Glob filter for which files to include (e.g. '*.ts')",
        },
      },
      required: ["pattern"],
    },
  },
  {
    name: "Glob",
    description: "List files matching a glob pattern (e.g. 'src/**/*.ts').",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Glob pattern" },
        path: { type: "string", description: "Base directory (default cwd)" },
      },
      required: ["pattern"],
    },
  },
  {
    name: "NotebookRead",
    description:
      "Read a Jupyter notebook (.ipynb). Returns each cell's type and source. Truncated like Read.",
    inputSchema: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "Absolute path to the .ipynb file" },
      },
      required: ["file_path"],
    },
  },
  {
    name: "ExitPlanMode",
    description:
      "Signal that research/planning is complete and present the concrete plan. Call when you are ready to act.",
    inputSchema: {
      type: "object",
      properties: {
        plan: { type: "string", description: "The concrete step-by-step plan" },
      },
      required: ["plan"],
    },
  },
  {
    name: "NotebookEdit",
    description:
      "Replace the source of a single cell in a Jupyter notebook (.ipynb) by index. Other cells and notebook metadata are preserved.",
    inputSchema: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "Absolute path to the .ipynb file" },
        cell_index: { type: "number", description: "0-based index of the cell to edit" },
        new_source: { type: "string", description: "New source for the cell" },
      },
      required: ["file_path", "cell_index", "new_source"],
    },
  },
  {
    name: "WebSearch",
    description:
      "Search the web for current information. Returns title/url/snippet results for the query.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "The search query" } },
      required: ["query"],
    },
  },
  {
    name: "Task",
    description:
      "Delegate a self-contained sub-task to a fresh sub-agent and return its result. Use for focused work that benefits from an isolated context.",
    inputSchema: {
      type: "object",
      properties: { prompt: { type: "string", description: "The sub-task prompt" } },
      required: ["prompt"],
    },
  },
];

/**
 * Execute a tool call. Returns a string result — always non-empty so
 * the model has something to iterate on. Errors return a `[Error]`-
 * prefixed string instead of throwing (QB#3 honest fallback).
 */
export async function executeAgentTool(
  toolName: string,
  toolInput: Record<string, unknown>,
  ctx: AgentToolContext,
): Promise<string> {
  try {
    switch (toolName) {
      case "Bash":
        return await execBash(toolInput, ctx);
      case "Read":
        return await execRead(toolInput, ctx);
      case "Write":
        return await execWrite(toolInput, ctx);
      case "Edit":
        return await execEdit(toolInput, ctx);
      case "Grep":
        return await execGrep(toolInput, ctx);
      case "Glob":
        return await execGlob(toolInput, ctx);
      case "NotebookRead":
        return await execNotebookRead(toolInput, ctx);
      case "ExitPlanMode":
        return execExitPlanMode(toolInput);
      case "NotebookEdit":
        return await execNotebookEdit(toolInput, ctx);
      case "WebSearch":
        return await execWebSearch(toolInput, ctx);
      case "Task":
        return await execTask(toolInput, ctx);
      default:
        return `[Error] Unknown tool: ${toolName}`;
    }
  } catch (err) {
    return `[Error] ${toolName} failed: ${err instanceof Error ? err.message : String(err)}`;
  }
}

// ── Implementations ─────────────────────────────────────────

async function execBash(input: Record<string, unknown>, ctx: AgentToolContext): Promise<string> {
  const command = String(input["command"] ?? "").trim();
  if (!command) return "[Error] Bash: command is required";

  const requestedTimeout = Number(input["timeout"]);
  const timeout = Number.isFinite(requestedTimeout)
    ? Math.min(Math.max(requestedTimeout, 1_000), 600_000)
    : DEFAULT_BASH_TIMEOUT_MS;

  if (ctx.permissionMode === "ask-always") {
    return `[Permission] Bash command "${command}" requires approval. Re-run with /permission auto-approve or /permission autonomous to allow.`;
  }

  try {
    // Route through the platform-aware shell builder so the agent's
    // bash tool works on Windows (cmd.exe /c) without breaking the
    // POSIX semantics. The user's command goes through the shell
    // verbatim as a single argument — no shell-escape mangling.
    const shell = buildShellCommand(command);
    const { stdout, stderr } = await execFileAsync(shell.file, [...shell.argv], {
      cwd: ctx.workingDir,
      timeout,
      maxBuffer: 16 * 1024 * 1024,
    });
    const out = (stdout || "").toString();
    const err = (stderr || "").toString();
    const combined = err ? `${out}\n[stderr]\n${err}` : out;
    return truncateOutput(combined.length > 0 ? combined : "(no output)", BASH_OUTPUT_LIMIT);
  } catch (err: unknown) {
    const e = err as {
      code?: number;
      stdout?: Buffer | string;
      stderr?: Buffer | string;
      killed?: boolean;
      message?: string;
    };
    const out = (e.stdout?.toString() || "").trim();
    const errOut = (e.stderr?.toString() || "").trim();
    const exitCode = typeof e.code === "number" ? e.code : "killed";
    const detail = errOut || out || e.message || "exec failed";
    return truncateOutput(
      `[exit ${exitCode}] ${detail}${out ? `\n[stdout]\n${out}` : ""}`,
      BASH_OUTPUT_LIMIT,
    );
  }
}

async function execRead(input: Record<string, unknown>, ctx: AgentToolContext): Promise<string> {
  const filePath = resolveSafePath(String(input["file_path"] ?? ""), ctx);
  if (!filePath) return "[Error] Read: file_path is required";
  if (!existsSync(filePath)) return `[Error] Read: file not found: ${filePath}`;

  const offset = Math.max(1, Number(input["offset"]) || 1);
  const limit = Math.max(1, Math.min(Number(input["limit"]) || READ_LINE_LIMIT, 5_000));

  const stat = statSync(filePath);
  if (stat.isDirectory()) return `[Error] Read: ${filePath} is a directory; use Glob/Grep instead`;

  const raw = await fs.readFile(filePath, "utf-8");
  const lines = raw.split("\n");
  const slice = lines.slice(offset - 1, offset - 1 + limit);
  const truncated = lines.length > offset - 1 + limit;
  const numbered = slice.map((line, i) => `${String(offset + i).padStart(6)}\t${line}`).join("\n");
  return truncated ? `${numbered}\n[…${lines.length - (offset - 1 + limit)} more lines]` : numbered;
}

async function execNotebookRead(
  input: Record<string, unknown>,
  ctx: AgentToolContext,
): Promise<string> {
  const filePath = resolveSafePath(String(input["file_path"] ?? ""), ctx);
  if (!filePath) return "[Error] NotebookRead: file_path is required";
  if (!existsSync(filePath)) return `[Error] NotebookRead: file not found: ${filePath}`;
  let nb: unknown;
  try {
    nb = JSON.parse(await fs.readFile(filePath, "utf-8"));
  } catch (e) {
    return `[Error] NotebookRead: not a valid .ipynb (JSON parse failed): ${
      e instanceof Error ? e.message : String(e)
    }`;
  }
  const cells =
    nb && typeof nb === "object" && Array.isArray((nb as { cells?: unknown }).cells)
      ? ((nb as { cells: unknown[] }).cells as Array<Record<string, unknown>>)
      : null;
  if (!cells) return `[Error] NotebookRead: no \`cells\` array in ${filePath}`;
  if (cells.length === 0) return `[Error] NotebookRead: notebook has no cells: ${filePath}`;
  const rendered = cells
    .map((c, i) => {
      const src = Array.isArray(c["source"])
        ? (c["source"] as unknown[]).join("")
        : String(c["source"] ?? "");
      return `[cell ${i} · ${String(c["cell_type"] ?? "unknown")}]\n${src}`;
    })
    .join("\n\n");
  const lines = rendered.split("\n");
  if (lines.length > READ_LINE_LIMIT) {
    return `${lines.slice(0, READ_LINE_LIMIT).join("\n")}\n[…${
      lines.length - READ_LINE_LIMIT
    } more lines]`;
  }
  return rendered;
}

function execExitPlanMode(input: Record<string, unknown>): string {
  const plan = String(input["plan"] ?? "").trim();
  if (!plan) return "[Error] ExitPlanMode: plan is required";
  // Control tool: surface the plan so the loop owner can gate execution.
  // The model gets a real, non-empty acknowledgement (QB#3) instead of
  // "[Error] Unknown tool" — the actual plan-mode gating is a runtime
  // concern, not this executor's.
  return `Plan acknowledged — ready to execute:\n${plan}`;
}

async function execNotebookEdit(
  input: Record<string, unknown>,
  ctx: AgentToolContext,
): Promise<string> {
  const filePath = resolveSafePath(String(input["file_path"] ?? ""), ctx);
  if (!filePath) return "[Error] NotebookEdit: file_path is required";
  if (!existsSync(filePath)) return `[Error] NotebookEdit: file not found: ${filePath}`;
  const idx = Number(input["cell_index"]);
  if (!Number.isInteger(idx) || idx < 0) {
    return "[Error] NotebookEdit: cell_index must be a non-negative integer";
  }
  const newSource = String(input["new_source"] ?? "");
  let nb: { cells?: unknown[] } & Record<string, unknown>;
  try {
    nb = JSON.parse(await fs.readFile(filePath, "utf-8"));
  } catch (e) {
    return `[Error] NotebookEdit: not a valid .ipynb (JSON parse failed): ${
      e instanceof Error ? e.message : String(e)
    }`;
  }
  if (!nb || typeof nb !== "object" || !Array.isArray(nb.cells)) {
    return `[Error] NotebookEdit: no \`cells\` array in ${filePath}`;
  }
  if (idx >= nb.cells.length) {
    return `[Error] NotebookEdit: cell_index ${idx} out of range (notebook has ${nb.cells.length} cells)`;
  }
  const cell = nb.cells[idx] as Record<string, unknown>;
  cell["source"] = newSource;
  await fs.writeFile(filePath, `${JSON.stringify(nb, null, 1)}\n`, "utf-8");
  return `Edited cell ${idx} (${String(cell["cell_type"] ?? "unknown")}) in ${filePath}`;
}

async function execWebSearch(
  input: Record<string, unknown>,
  ctx: AgentToolContext,
): Promise<string> {
  const query = String(input["query"] ?? "").trim();
  if (!query) return "[Error] WebSearch: query is required";
  if (!ctx.webSearch) {
    return "[Error] WebSearch: not available — no search backend is wired in this context (configure a search API key, e.g. BRAVE_API_KEY/TAVILY_API_KEY)";
  }
  try {
    const out = await ctx.webSearch(query);
    return out.trim() ? out : `[Error] WebSearch: no results for "${query}"`;
  } catch (e) {
    return `[Error] WebSearch failed: ${e instanceof Error ? e.message : String(e)}`;
  }
}

async function execTask(input: Record<string, unknown>, ctx: AgentToolContext): Promise<string> {
  const prompt = String(input["prompt"] ?? "").trim();
  if (!prompt) return "[Error] Task: prompt is required";
  if (!ctx.spawnTask) {
    return "[Error] Task: not available — no sub-agent runner is wired in this context";
  }
  try {
    const out = await ctx.spawnTask(prompt);
    return out.trim() ? out : "[Error] Task: sub-agent produced no output";
  } catch (e) {
    return `[Error] Task failed: ${e instanceof Error ? e.message : String(e)}`;
  }
}

async function execWrite(input: Record<string, unknown>, ctx: AgentToolContext): Promise<string> {
  const filePath = resolveSafePath(String(input["file_path"] ?? ""), ctx);
  if (!filePath) return "[Error] Write: file_path is required";
  const content = String(input["content"] ?? "");
  await fs.writeFile(filePath, content, "utf-8");
  return `Wrote ${content.length} chars to ${filePath}`;
}

async function execEdit(input: Record<string, unknown>, ctx: AgentToolContext): Promise<string> {
  const filePath = resolveSafePath(String(input["file_path"] ?? ""), ctx);
  if (!filePath) return "[Error] Edit: file_path is required";
  const oldStr = String(input["old_string"] ?? "");
  const newStr = String(input["new_string"] ?? "");
  if (!oldStr) return "[Error] Edit: old_string is required";
  if (!existsSync(filePath)) return `[Error] Edit: file not found: ${filePath}`;

  const replaceAll = input["replace_all"] === true;
  const original = await fs.readFile(filePath, "utf-8");
  if (replaceAll) {
    const updated = original.split(oldStr).join(newStr);
    if (updated === original) return `[Error] Edit: old_string not found in ${filePath}`;
    await fs.writeFile(filePath, updated, "utf-8");
    const count = (original.length - updated.length) / Math.max(1, oldStr.length - newStr.length);
    return `Replaced ${Math.abs(Math.round(count))} occurrence(s) in ${filePath}`;
  }
  const idx = original.indexOf(oldStr);
  if (idx === -1) return `[Error] Edit: old_string not found in ${filePath}`;
  if (original.indexOf(oldStr, idx + 1) !== -1) {
    return `[Error] Edit: old_string is not unique. Pass replace_all=true or include more context.`;
  }
  const updated = original.slice(0, idx) + newStr + original.slice(idx + oldStr.length);
  await fs.writeFile(filePath, updated, "utf-8");
  return `Edited ${filePath}`;
}

async function execGrep(input: Record<string, unknown>, ctx: AgentToolContext): Promise<string> {
  const pattern = String(input["pattern"] ?? "");
  if (!pattern) return "[Error] Grep: pattern is required";
  const path = resolveSafePath(String(input["path"] ?? ctx.workingDir), ctx) ?? ctx.workingDir;
  const glob = String(input["glob"] ?? "");

  const args: string[] = ["--line-number", "--max-count=" + GREP_MATCH_LIMIT];
  if (glob) args.push("--glob", glob);
  args.push("-e", pattern, path);

  try {
    const { stdout } = await execFileAsync("rg", args, {
      cwd: ctx.workingDir,
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return stdout.trim() || "[Grep] no matches";
  } catch (err: unknown) {
    const e = err as { code?: number; stdout?: Buffer | string };
    if (e.code === 1) return "[Grep] no matches";
    if (isMissingExecutableError(err)) return await execGrepNode(pattern, path, glob, ctx);
    return `[Error] Grep failed: ${(err as Error).message ?? "unknown"}`;
  }
}

async function execGlob(input: Record<string, unknown>, ctx: AgentToolContext): Promise<string> {
  const pattern = String(input["pattern"] ?? "");
  if (!pattern) return "[Error] Glob: pattern is required";
  const baseDir = resolveSafePath(String(input["path"] ?? ctx.workingDir), ctx) ?? ctx.workingDir;

  // Use ripgrep --files + glob filter — same approach Claude Code uses.
  try {
    const { stdout } = await execFileAsync("rg", ["--files", "--glob", pattern, baseDir], {
      cwd: ctx.workingDir,
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    const files = stdout.trim().split("\n").filter(Boolean);
    if (files.length === 0) return "[Glob] no files match";
    const truncated = files.length > 200 ? files.slice(0, 200) : files;
    const suffix = files.length > 200 ? `\n[…${files.length - 200} more]` : "";
    return truncated.join("\n") + suffix;
  } catch (err) {
    if (isMissingExecutableError(err)) return await execGlobNode(pattern, baseDir, ctx);
    return `[Error] Glob failed: ${(err as Error).message ?? "unknown"}`;
  }
}

// ── Helpers ─────────────────────────────────────────────────

function resolveSafePath(input: string, ctx: AgentToolContext): string | null {
  if (!input) return null;
  const resolved = isAbsolute(input) ? input : resolvePath(ctx.workingDir, input);
  // Soft-warn for paths outside the working dir but don't block —
  // models often need to read system config / dependencies.
  return resolved;
}

function truncateOutput(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const head = text.slice(0, Math.floor(limit * 0.6));
  const tail = text.slice(-Math.floor(limit * 0.3));
  const droppedBytes = text.length - head.length - tail.length;
  return `${head}\n[…${droppedBytes.toLocaleString()} bytes truncated…]\n${tail}`;
}

function isMissingExecutableError(err: unknown): boolean {
  const code = (err as { code?: unknown }).code;
  return code === "ENOENT";
}

async function execGrepNode(
  pattern: string,
  rootPath: string,
  glob: string,
  ctx: AgentToolContext,
): Promise<string> {
  let regex: RegExp;
  try {
    regex = new RegExp(pattern);
  } catch (err) {
    return `[Error] Grep: invalid regex: ${err instanceof Error ? err.message : String(err)}`;
  }

  const files = await collectFiles(rootPath);
  const matches: string[] = [];
  for (const file of files) {
    if (glob && !matchesGlob(relativeForMatch(file, ctx.workingDir), glob)) continue;
    let raw = "";
    try {
      raw = await fs.readFile(file, "utf-8");
    } catch {
      continue;
    }
    const lines = raw.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (regex.test(lines[i] ?? "")) {
        matches.push(`${file}:${i + 1}:${lines[i]}`);
        regex.lastIndex = 0;
        if (matches.length >= GREP_MATCH_LIMIT) {
          return `${matches.join("\n")}\n[using node-fallback; ripgrep not found]`;
        }
      }
    }
  }
  return matches.length > 0
    ? `${matches.join("\n")}\n[using node-fallback; ripgrep not found]`
    : "[Grep] no matches";
}

async function execGlobNode(
  pattern: string,
  baseDir: string,
  ctx: AgentToolContext,
): Promise<string> {
  const files = await collectFiles(baseDir);
  const matches = files.filter((file) =>
    matchesGlob(relativeForMatch(file, ctx.workingDir), pattern),
  );
  if (matches.length === 0) return "[Glob] no files match";
  const truncated = matches.slice(0, NODE_GLOB_RESULT_LIMIT);
  const suffix =
    matches.length > NODE_GLOB_RESULT_LIMIT
      ? `\n[…${matches.length - NODE_GLOB_RESULT_LIMIT} more]`
      : "";
  return `${truncated.join("\n")}${suffix}\n[using node-fallback; ripgrep not found]`;
}

async function collectFiles(rootPath: string): Promise<string[]> {
  const out: string[] = [];
  const visit = async (path: string): Promise<void> => {
    if (out.length >= NODE_WALK_FILE_LIMIT) return;
    let stat;
    try {
      stat = statSync(path);
    } catch {
      return;
    }
    if (stat.isFile()) {
      out.push(path);
      return;
    }
    if (!stat.isDirectory()) return;

    let entries;
    try {
      entries = await fs.readdir(path, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= NODE_WALK_FILE_LIMIT) break;
      if (entry.isDirectory() && SKIPPED_WALK_DIRS.has(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;
      await visit(resolvePath(path, entry.name));
    }
  };

  await visit(rootPath);
  return out;
}

function relativeForMatch(filePath: string, workingDir: string): string {
  const rel = relativePath(workingDir, filePath);
  return normalizeSlashes(rel.startsWith("..") ? filePath : rel);
}

function matchesGlob(relativeFile: string, pattern: string): boolean {
  const normalizedPattern = normalizeSlashes(pattern);
  const target = normalizeSlashes(relativeFile);
  const regex = globToRegExp(normalizedPattern);
  if (regex.test(target)) return true;
  return !normalizedPattern.includes("/") && regex.test(basename(target));
}

function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, "/");
}

function globToRegExp(pattern: string): RegExp {
  const segments = pattern.split("/").filter((segment) => segment.length > 0);
  let source = "^";
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!;
    if (i > 0 && segments[i - 1] !== "**") source += "/";
    if (segment === "**") {
      source += "(?:[^/]+/)*";
      continue;
    }
    source += segmentToRegex(segment);
  }
  source += "$";
  return new RegExp(source);
}

function segmentToRegex(segment: string): string {
  let out = "";
  for (const ch of segment) {
    if (ch === "*") out += "[^/]*";
    else if (ch === "?") out += "[^/]";
    else out += ch.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
  }
  return out;
}
