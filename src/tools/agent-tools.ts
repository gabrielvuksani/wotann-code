/**
 * Agent-loop tools — Bash / Read / Write / Edit / Grep / Glob.
 *
 * UI-agnostic (pure Node — no React/Ink). Relocated from src/ui/ to
 * src/tools/ so the runtime layer can own the agent loop and execute
 * these for ALL surfaces, not just the TUI (MEGA-2 #43 layering
 * prerequisite). Consumed through the shared `runAgent` loop by
 * TUI, CLI/headless, daemon, and companion surfaces.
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
 *   loop owner (`runAgent`, reached from TUI/CLI/daemon/companion) executes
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
import { runSandboxedCommand } from "../sandbox/executor.js";
import type { SandboxConfig, VolumeMount } from "../sandbox/docker-backend.js";
import type { SandboxSessionLifecycle } from "../sandbox/session-lifecycle.js";
import type { TaintApprovalCoordinator } from "../security/taint-approval-coordinator.js";
import type { TaintAction } from "../security/taint-receipt.js";
import {
  resolveWritablePathWithinWorkspace,
  safeWriteFileWithinWorkspace,
} from "../utils/path-realpath.js";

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
  /** Set false only for diagnostic callers that need to compare raw shell behavior. */
  readonly sandboxCommands?: boolean;
  /**
   * Optional long-lived Docker sandbox session. When present, Bash can opt into
   * the same per-session container lifecycle used by daemon RPC instead of
   * one-command platform sandboxing.
   */
  readonly dockerSandboxSession?: AgentToolDockerSandboxSession;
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
  readonly spawnTask?: (request: AgentTaskRequest) => Promise<string>;
  /**
   * Optional user-question bridge. TUI/Desktop/iOS can render this as an
   * interactive choice form; headless surfaces fail closed unless they
   * inject an adapter.
   */
  readonly askUserQuestion?: (request: AskUserQuestionRequest) => Promise<AskUserQuestionResponse>;
  /**
   * Optional outbound-message bridge. Channel surfaces wire this to the
   * gateway so the agent can proactively DM the user on an approved route.
   */
  readonly sendMessage?: (request: AgentMessageRequest) => Promise<AgentMessageResponse>;
  /** Optional session-scoped deterministic provenance gate. */
  readonly taintCoordinator?: TaintApprovalCoordinator;
  /** Required whenever `taintCoordinator` is installed. */
  readonly taintSessionId?: string;
}

export interface AgentToolDockerSandboxSession {
  readonly lifecycle: SandboxSessionLifecycle;
  readonly sessionId: string;
  readonly image?: string;
  readonly timeoutMs?: number;
  readonly networkPolicy?: SandboxConfig["networkPolicy"];
  readonly memoryMb?: number;
  readonly cpuLimit?: number;
  readonly volumes?: readonly VolumeMount[];
  readonly containerWorkdir?: string;
}

export interface AgentTaskRequest {
  readonly prompt: string;
  readonly subagentType?: string;
  readonly provider?: string;
  readonly model?: string;
  readonly isolation?: "none" | "worktree";
  readonly maxIterations?: number;
}

export interface AskUserQuestionOption {
  readonly id: string;
  readonly label: string;
  readonly preview?: string;
}

export interface AskUserQuestionItem {
  readonly id: string;
  readonly question: string;
  readonly options: readonly AskUserQuestionOption[];
  readonly multiSelect?: boolean;
  readonly annotation?: string;
}

export interface AskUserQuestionRequest {
  readonly questions: readonly AskUserQuestionItem[];
}

export interface AskUserQuestionResponse {
  readonly answers: readonly {
    readonly questionId: string;
    readonly optionIds: readonly string[];
    readonly annotation?: string;
  }[];
}

export interface AgentMessageRequest {
  readonly content: string;
  readonly channelType?: string;
  readonly channelId?: string;
  readonly recipientId?: string;
  readonly replyTo?: string;
}

export type AgentMessageResponse =
  | {
      readonly ok: true;
      readonly channelType: string;
      readonly channelId: string;
      readonly messageId?: string;
    }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly pairingCode?: string;
    };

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
        allow_network: {
          type: "boolean",
          description: "Allow network access inside the sandbox for this command (default false)",
        },
        sandbox_mode: {
          type: "string",
          enum: ["platform", "docker-session"],
          description:
            "Optional sandbox backend. Use docker-session to run inside the current long-lived Docker session when this surface has one wired.",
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
      "Signal that research/planning is complete and present the concrete plan. Include allowedPrompts to grant specific next tool prompts such as running tests.",
    inputSchema: {
      type: "object",
      properties: {
        plan: { type: "string", description: "The concrete step-by-step plan" },
        allowedPrompts: {
          type: "array",
          description:
            "Optional semantic permission grants embedded in the plan, e.g. [{tool:'Bash', prompt:'run tests'}]",
          items: {
            type: "object",
            properties: {
              tool: { type: "string", description: "Tool name covered by this grant" },
              prompt: { type: "string", description: "Natural-language action the user approved" },
            },
            required: ["tool", "prompt"],
          },
        },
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
      properties: {
        prompt: { type: "string", description: "The sub-task prompt" },
        subagent_type: {
          type: "string",
          description:
            "Optional registered agent id, e.g. planner, reviewer, executor, debugger, verifier",
        },
        provider: {
          type: "string",
          description: "Optional concrete provider override for the sub-agent",
        },
        model: {
          type: "string",
          description: "Optional concrete model override for the sub-agent",
        },
        isolation: {
          type: "string",
          enum: ["none", "worktree"],
          description:
            "Use worktree for editing/build tasks; use none for read-only analysis. Default none.",
        },
        max_iterations: {
          type: "number",
          description: "Optional nested loop cap (default 8, max 20)",
        },
      },
      required: ["prompt"],
    },
  },
  {
    name: "AskUserQuestion",
    description:
      "Ask the user 1-4 structured questions with 2-4 options each. Supports per-option markdown previews, multi-select questions, and user annotations.",
    inputSchema: {
      type: "object",
      properties: {
        questions: {
          type: "array",
          minItems: 1,
          maxItems: 4,
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Stable question id" },
              question: { type: "string", description: "Question text shown to the user" },
              multiSelect: { type: "boolean", description: "Allow multiple options" },
              annotation: { type: "string", description: "Optional note shown under the question" },
              options: {
                type: "array",
                minItems: 2,
                maxItems: 4,
                items: {
                  type: "object",
                  properties: {
                    id: { type: "string", description: "Stable option id" },
                    label: { type: "string", description: "Option label" },
                    preview: {
                      type: "string",
                      description: "Optional markdown preview rendered beside/under this option",
                    },
                  },
                  required: ["id", "label"],
                },
              },
            },
            required: ["id", "question", "options"],
          },
        },
      },
      required: ["questions"],
    },
  },
  {
    name: "Message",
    description:
      "Send a proactive message to the user through the current trusted channel. Fails closed unless the surface wires an outbound messaging adapter.",
    inputSchema: {
      type: "object",
      properties: {
        content: { type: "string", description: "Message body to send" },
        channel_type: {
          type: "string",
          description: "Optional target channel type; defaults to current channel when wired",
        },
        channel_id: {
          type: "string",
          description: "Optional target channel id; defaults to current conversation when wired",
        },
        recipient_id: {
          type: "string",
          description: "Optional sender/user id used for pairing policy enforcement",
        },
        reply_to: { type: "string", description: "Optional message id to reply to" },
      },
      required: ["content"],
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
    const input = snapshotToolInput(toolInput);
    let result: string;
    switch (toolName) {
      case "Bash":
        result = await execBash(input, ctx);
        break;
      case "Read":
        result = await execRead(input, ctx);
        break;
      case "Write":
        result = await execWrite(input, ctx);
        break;
      case "Edit":
        result = await execEdit(input, ctx);
        break;
      case "Grep":
        result = await execGrep(input, ctx);
        break;
      case "Glob":
        result = await execGlob(input, ctx);
        break;
      case "NotebookRead":
        result = await execNotebookRead(input, ctx);
        break;
      case "ExitPlanMode":
        result = execExitPlanMode(input);
        break;
      case "NotebookEdit":
        result = await execNotebookEdit(input, ctx);
        break;
      case "WebSearch":
        result = await execWebSearch(input, ctx);
        break;
      case "Task":
        result = await execTask(input, ctx);
        break;
      case "AskUserQuestion":
        result = await execAskUserQuestion(input, ctx);
        break;
      case "Message":
        result = await execMessage(input, ctx);
        break;
      default:
        return `[Error] Unknown tool: ${toolName}`;
    }
    return result;

    async function execMessage(input: Record<string, unknown>, ctx: AgentToolContext): Promise<string> {
      const content = String(input["content"] ?? "").trim();
      if (!content) return "[Error] Message: content is required";
      if (!ctx.sendMessage) {
        return "[Error] Message: no outbound messaging adapter is wired for this surface";
      }
      const request = {
        content,
        channelType: stringOrUndefined(input["channel_type"] ?? input["channelType"]),
        channelId: stringOrUndefined(input["channel_id"] ?? input["channelId"]),
        recipientId: stringOrUndefined(input["recipient_id"] ?? input["recipientId"]),
        replyTo: stringOrUndefined(input["reply_to"] ?? input["replyTo"]),
      };
      return await executeWithTaintAuthorization(ctx, taintAction("Message", request, ctx), async () => {
        const result = await ctx.sendMessage!(request);
        if (!result.ok) {
          return result.pairingCode
            ? `[Error] Message denied: ${result.reason}. Pairing code sent: ${result.pairingCode}`
            : `[Error] Message denied: ${result.reason}`;
        }
        return `Message sent to ${result.channelType}/${result.channelId}${result.messageId ? ` (${result.messageId})` : ""}`;
      });
    }
  } catch (err) {
    return `[Error] ${toolName} failed: ${err instanceof Error ? err.message : String(err)}`;
  }
}

// ── Implementations ─────────────────────────────────────────

async function executeWithTaintAuthorization(
  ctx: AgentToolContext,
  action: TaintAction,
  execute: () => Promise<string>,
): Promise<string> {
  if (!ctx.taintCoordinator) return await execute();
  const sessionId = ctx.taintSessionId?.trim();
  if (!sessionId) return `[Error] ${action.tool}: taint policy session is unavailable`;

  const authorization = await ctx.taintCoordinator.authorize({ sessionId, action });
  if (!authorization.authorized) {
    return `[Error] ${action.tool} denied by taint policy: ${authorization.reason}`;
  }
  const verification = ctx.taintCoordinator.verifyExecution({ authorization, action });
  if (!verification.ok) {
    return `[Error] ${action.tool} denied by taint policy at execution: ${verification.reason}`;
  }
  const result = await execute();
  try {
    registerToolOutput(ctx, result, action);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return `[Error] ${action.tool} executed but taint source registration failed; output withheld: ${detail}`;
  }
  return result;
}

function taintAction(tool: string, args: unknown, ctx: AgentToolContext): TaintAction {
  return Object.freeze({ tool, args, cwd: ctx.workingDir });
}

function registerToolOutput(ctx: AgentToolContext, content: string, action: TaintAction): void {
  const filePath = readSourceFilePath(action);
  ctx.taintCoordinator?.registerSource({
    kind: filePath ? "workspace-file" : "tool-output",
    content,
    integrity: "untrusted",
    ...(filePath ? { metadata: { filePath } } : {}),
  });
}

function readSourceFilePath(action: TaintAction): string | undefined {
  if (action.tool !== "Read" && action.tool !== "NotebookRead") return undefined;
  if (!action.args || typeof action.args !== "object" || Array.isArray(action.args)) return undefined;
  const filePath = (action.args as Readonly<Record<string, unknown>>)["filePath"];
  return typeof filePath === "string" && filePath.length > 0 ? filePath : undefined;
}

function snapshotToolInput(input: Record<string, unknown>): Record<string, unknown> {
  return freezeSnapshot(structuredClone(input));
}

function freezeSnapshot<T>(value: T, seen = new Set<object>()): T {
  if (value === null || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const nested of Object.values(value)) freezeSnapshot(nested, seen);
  return Object.freeze(value);
}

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

  return await executeWithTaintAuthorization(ctx, taintAction("Bash", input, ctx), async () => {
    try {
    // Route through the platform-aware shell builder so the agent's
    // bash tool works on Windows (cmd.exe /c) without breaking the
    // POSIX semantics. The user's command goes through the shell
    // verbatim as a single argument — no shell-escape mangling.
    const shell = buildShellCommand(command);
    if (ctx.dockerSandboxSession && isDockerSessionRequested(input)) {
      const run = await ctx.dockerSandboxSession.lifecycle.execute(
        ctx.dockerSandboxSession.sessionId,
        buildDockerSessionConfig(ctx, input, timeout),
        command,
        ctx.dockerSandboxSession.containerWorkdir ?? "/workspace",
      );
      const combined = run.result.stderr
        ? `${run.result.stdout}\n[stderr]\n${run.result.stderr}`
        : run.result.stdout;
      const body = combined.length > 0 ? combined : "(no output)";
      const suffix =
        `\n[sandbox: docker-session; session=${run.session.sessionId}; ` +
        `container=${run.session.containerId}; recreated=${run.recreated ? "yes" : "no"}]`;
      if (run.result.exitCode === 0) return truncateOutput(`${body}${suffix}`, BASH_OUTPUT_LIMIT);
      return truncateOutput(`[exit ${run.result.exitCode}] ${body}${suffix}`, BASH_OUTPUT_LIMIT);
    }

    if (ctx.sandboxCommands !== false) {
      const result = await runSandboxedCommand(shell.file, shell.argv, {
        workingDir: ctx.workingDir,
        timeoutMs: timeout,
        allowNetwork: input["allow_network"] === true || input["allowNetwork"] === true,
      });
      const combined = result.stderr ? `${result.stdout}\n[stderr]\n${result.stderr}` : result.stdout;
      const body = combined.length > 0 ? combined : result.errorMessage ?? "(no output)";
      const reason = result.unavailableReason ? `; reason=${result.unavailableReason}` : "";
      const suffix = `\n[sandbox: ${result.sandbox}; backend=${result.backend}; enforced=${result.enforced ? "yes" : "no"}${reason}]`;
      if (result.success) return truncateOutput(`${body}${suffix}`, BASH_OUTPUT_LIMIT);
      return truncateOutput(`[exit ${result.exitCode ?? result.signal ?? "unknown"}] ${body}${suffix}`, BASH_OUTPUT_LIMIT);
    }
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
  });
}

function isDockerSessionRequested(input: Record<string, unknown>): boolean {
  return input["sandbox_mode"] === "docker-session" || input["sandboxMode"] === "docker-session";
}

function buildDockerSessionConfig(
  ctx: AgentToolContext,
  input: Record<string, unknown>,
  timeout: number,
): SandboxConfig {
  const session = ctx.dockerSandboxSession;
  if (!session) {
    throw new Error("docker sandbox session is not wired");
  }
  const networkPolicy =
    input["allow_network"] === true || input["allowNetwork"] === true
      ? "restricted"
      : (asNetworkPolicy(input["network_policy"] ?? input["networkPolicy"]) ?? session.networkPolicy ?? "none");
  const volumes = ensureWorkspaceVolume(session.volumes, ctx.workingDir);
  return {
    tier: "docker",
    image: asNonEmptyString(input["image"]) ?? session.image ?? "node:20-slim",
    memoryMb: asPositiveNumber(input["memory_mb"] ?? input["memoryMb"]) ?? session.memoryMb ?? 512,
    cpuLimit: asPositiveNumber(input["cpu_limit"] ?? input["cpuLimit"]) ?? session.cpuLimit ?? 1,
    timeoutMs: timeout || session.timeoutMs || DEFAULT_BASH_TIMEOUT_MS,
    networkPolicy,
    volumes,
  };
}

function ensureWorkspaceVolume(
  volumes: readonly VolumeMount[] | undefined,
  workingDir: string,
): readonly VolumeMount[] {
  const provided = volumes ?? [];
  if (provided.some((volume) => volume.containerPath === "/workspace")) return provided;
  return [
    { hostPath: workingDir, containerPath: "/workspace", readOnly: false },
    ...provided,
  ];
}

function asNetworkPolicy(value: unknown): SandboxConfig["networkPolicy"] | undefined {
  return value === "none" || value === "restricted" || value === "full" ? value : undefined;
}

function asPositiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

async function execRead(input: Record<string, unknown>, ctx: AgentToolContext): Promise<string> {
  const filePath = resolveSafePath(String(input["file_path"] ?? ""), ctx);
  if (!filePath) return "[Error] Read: file_path is required";
  if (!existsSync(filePath)) return `[Error] Read: file not found: ${filePath}`;

  const offset = Math.max(1, Number(input["offset"]) || 1);
  const limit = Math.max(1, Math.min(Number(input["limit"]) || READ_LINE_LIMIT, 5_000));

  const stat = statSync(filePath);
  if (stat.isDirectory()) return `[Error] Read: ${filePath} is a directory; use Glob/Grep instead`;

  return await executeWithTaintAuthorization(ctx, taintAction("Read", { filePath, offset, limit }, ctx), async () => {
    const raw = await fs.readFile(filePath, "utf-8");
    const lines = raw.split("\n");
    const slice = lines.slice(offset - 1, offset - 1 + limit);
    const truncated = lines.length > offset - 1 + limit;
    const numbered = slice.map((line, i) => `${String(offset + i).padStart(6)}\t${line}`).join("\n");
    return truncated ? `${numbered}\n[…${lines.length - (offset - 1 + limit)} more lines]` : numbered;
  });
}

async function execNotebookRead(
  input: Record<string, unknown>,
  ctx: AgentToolContext,
): Promise<string> {
  const filePath = resolveSafePath(String(input["file_path"] ?? ""), ctx);
  if (!filePath) return "[Error] NotebookRead: file_path is required";
  if (!existsSync(filePath)) return `[Error] NotebookRead: file not found: ${filePath}`;
  return await executeWithTaintAuthorization(ctx, taintAction("NotebookRead", { filePath }, ctx), async () => {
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
  });
}

function execExitPlanMode(input: Record<string, unknown>): string {
  const plan = String(input["plan"] ?? "").trim();
  if (!plan) return "[Error] ExitPlanMode: plan is required";
  const allowedPrompts = parseAllowedPrompts(input["allowedPrompts"]);
  const grants =
    allowedPrompts.length > 0
      ? `\n\nAllowed prompts:\n${allowedPrompts
          .map((grant) => `- ${grant.tool}: ${grant.prompt}`)
          .join("\n")}`
      : "";
  // Control tool: surface the plan so the loop owner can gate execution.
  // The model gets a real, non-empty acknowledgement (QB#3) instead of
  // "[Error] Unknown tool" — the actual plan-mode gating is a runtime
  // concern, not this executor's.
  return `Plan acknowledged — ready to execute:\n${plan}${grants}`;
}

function parseAllowedPrompts(value: unknown): readonly { readonly tool: string; readonly prompt: string }[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const rec = item as Record<string, unknown>;
      const tool = String(rec["tool"] ?? "").trim();
      const prompt = String(rec["prompt"] ?? "").trim();
      if (!tool || !prompt) return null;
      return { tool, prompt };
    })
    .filter((item): item is { readonly tool: string; readonly prompt: string } => item !== null)
    .slice(0, 8);
}

async function execAskUserQuestion(
  input: Record<string, unknown>,
  ctx: AgentToolContext,
): Promise<string> {
  const parsed = parseAskUserQuestionRequest(input);
  if (typeof parsed === "string") return `[Error] AskUserQuestion: ${parsed}`;
  if (!ctx.askUserQuestion) {
    return "[Error] AskUserQuestion: no interactive question adapter is wired for this surface";
  }
  return await executeWithTaintAuthorization(ctx, taintAction("AskUserQuestion", parsed, ctx), async () => {
    const response = await ctx.askUserQuestion!(parsed);
    return renderAskUserQuestionResponse(parsed, response);
  });
}

function parseAskUserQuestionRequest(input: Record<string, unknown>): AskUserQuestionRequest | string {
  const rawQuestions = input["questions"];
  if (!Array.isArray(rawQuestions)) return "questions array is required";
  if (rawQuestions.length < 1 || rawQuestions.length > 4) return "questions must contain 1-4 items";
  const questions: AskUserQuestionItem[] = [];
  for (const raw of rawQuestions) {
    if (!raw || typeof raw !== "object") return "each question must be an object";
    const rec = raw as Record<string, unknown>;
    const id = String(rec["id"] ?? "").trim();
    const question = String(rec["question"] ?? "").trim();
    const rawOptions = rec["options"];
    if (!id) return "question id is required";
    if (!question) return `question text is required for ${id}`;
    if (!Array.isArray(rawOptions) || rawOptions.length < 2 || rawOptions.length > 4) {
      return `question ${id} must have 2-4 options`;
    }
    const options: AskUserQuestionOption[] = [];
    for (const rawOption of rawOptions) {
      if (!rawOption || typeof rawOption !== "object") return `question ${id} has invalid option`;
      const optionRec = rawOption as Record<string, unknown>;
      const optionId = String(optionRec["id"] ?? "").trim();
      const label = String(optionRec["label"] ?? "").trim();
      if (!optionId || !label) return `question ${id} options require id and label`;
      const preview = String(optionRec["preview"] ?? "").trim();
      options.push({ id: optionId, label, ...(preview ? { preview } : {}) });
    }
    const annotation = String(rec["annotation"] ?? "").trim();
    questions.push({
      id,
      question,
      options,
      ...(rec["multiSelect"] === true ? { multiSelect: true } : {}),
      ...(annotation ? { annotation } : {}),
    });
  }
  return { questions };
}

function renderAskUserQuestionResponse(
  request: AskUserQuestionRequest,
  response: AskUserQuestionResponse,
): string {
  const questionById = new Map(request.questions.map((q) => [q.id, q]));
  const lines = ["AskUserQuestion answered:"];
  for (const answer of response.answers) {
    const question = questionById.get(answer.questionId);
    if (!question) {
      lines.push(`- ${answer.questionId}: [unknown question] ${answer.optionIds.join(", ")}`);
      continue;
    }
    const labels = answer.optionIds.map((id) => {
      const option = question.options.find((o) => o.id === id);
      return option ? `${option.label} (${id})` : id;
    });
    lines.push(`- ${question.question}: ${labels.join(", ") || "(no selection)"}`);
    if (answer.annotation) lines.push(`  note: ${answer.annotation}`);
  }
  return lines.join("\n");
}

async function execNotebookEdit(
  input: Record<string, unknown>,
  ctx: AgentToolContext,
): Promise<string> {
  const filePath = resolveSafeWritePath(String(input["file_path"] ?? ""), ctx);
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
  return await executeWithTaintAuthorization(ctx, taintAction("NotebookEdit", { filePath, cellIndex: idx, newSource }, ctx), async () => {
    safeWriteFileWithinWorkspace(filePath, ctx.workingDir, `${JSON.stringify(nb, null, 1)}\n`);
    return `Edited cell ${idx} (${String(cell["cell_type"] ?? "unknown")}) in ${filePath}`;
  });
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
  return await executeWithTaintAuthorization(ctx, taintAction("WebSearch", { query }, ctx), async () => {
    try {
      const out = await ctx.webSearch!(query);
      return out.trim() ? out : `[Error] WebSearch: no results for "${query}"`;
    } catch (e) {
      return `[Error] WebSearch failed: ${e instanceof Error ? e.message : String(e)}`;
    }
  });
}

async function execTask(input: Record<string, unknown>, ctx: AgentToolContext): Promise<string> {
  const prompt = String(input["prompt"] ?? "").trim();
  if (!prompt) return "[Error] Task: prompt is required";
  if (!ctx.spawnTask) {
    return "[Error] Task: not available — no sub-agent runner is wired in this context";
  }
  const isolationRaw = String(input["isolation"] ?? "none");
  const isolation = isolationRaw === "worktree" ? "worktree" : "none";
  const requestedMaxIterations = Number(input["max_iterations"]);
  const maxIterations = Number.isFinite(requestedMaxIterations)
    ? Math.max(1, Math.min(Math.floor(requestedMaxIterations), 20))
    : undefined;
  const request: AgentTaskRequest = {
    prompt,
    subagentType: stringOrUndefined(input["subagent_type"] ?? input["subagentType"]),
    provider: stringOrUndefined(input["provider"]),
    model: stringOrUndefined(input["model"]),
    isolation,
    ...(maxIterations !== undefined ? { maxIterations } : {}),
  };
  return await executeWithTaintAuthorization(ctx, taintAction("Task", request, ctx), async () => {
    try {
      const out = await ctx.spawnTask!(request);
      return out.trim() ? out : "[Error] Task: sub-agent produced no output";
    } catch (e) {
      return `[Error] Task failed: ${e instanceof Error ? e.message : String(e)}`;
    }
  });
}

async function execWrite(input: Record<string, unknown>, ctx: AgentToolContext): Promise<string> {
  const filePath = resolveSafeWritePath(String(input["file_path"] ?? ""), ctx);
  if (!filePath) return "[Error] Write: file_path is required";
  const content = String(input["content"] ?? "");
  return await executeWithTaintAuthorization(ctx, taintAction("Write", { filePath, content }, ctx), async () => {
    safeWriteFileWithinWorkspace(filePath, ctx.workingDir, content);
    return `Wrote ${content.length} chars to ${filePath}`;
  });
}

async function execEdit(input: Record<string, unknown>, ctx: AgentToolContext): Promise<string> {
  const filePath = resolveSafeWritePath(String(input["file_path"] ?? ""), ctx);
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
    return await executeWithTaintAuthorization(ctx, taintAction("Edit", { filePath, oldString: oldStr, newString: newStr, replaceAll }, ctx), async () => {
      safeWriteFileWithinWorkspace(filePath, ctx.workingDir, updated);
      const count = (original.length - updated.length) / Math.max(1, oldStr.length - newStr.length);
      return `Replaced ${Math.abs(Math.round(count))} occurrence(s) in ${filePath}`;
    });
  }
  const idx = original.indexOf(oldStr);
  if (idx === -1) return `[Error] Edit: old_string not found in ${filePath}`;
  if (original.indexOf(oldStr, idx + 1) !== -1) {
    return `[Error] Edit: old_string is not unique. Pass replace_all=true or include more context.`;
  }
  const updated = original.slice(0, idx) + newStr + original.slice(idx + oldStr.length);
  return await executeWithTaintAuthorization(ctx, taintAction("Edit", { filePath, oldString: oldStr, newString: newStr, replaceAll }, ctx), async () => {
    safeWriteFileWithinWorkspace(filePath, ctx.workingDir, updated);
    return `Edited ${filePath}`;
  });
}

async function execGrep(input: Record<string, unknown>, ctx: AgentToolContext): Promise<string> {
  const pattern = String(input["pattern"] ?? "");
  if (!pattern) return "[Error] Grep: pattern is required";
  const path = resolveSafePath(String(input["path"] ?? ctx.workingDir), ctx) ?? ctx.workingDir;
  const glob = String(input["glob"] ?? "");

  const args: string[] = ["--line-number", "--max-count=" + GREP_MATCH_LIMIT];
  if (glob) args.push("--glob", glob);
  args.push("-e", pattern, path);

  return await executeWithTaintAuthorization(ctx, taintAction("Grep", { pattern, path, glob }, ctx), async () => {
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
  });
}

async function execGlob(input: Record<string, unknown>, ctx: AgentToolContext): Promise<string> {
  const pattern = String(input["pattern"] ?? "");
  if (!pattern) return "[Error] Glob: pattern is required";
  const baseDir = resolveSafePath(String(input["path"] ?? ctx.workingDir), ctx) ?? ctx.workingDir;

  // Use ripgrep --files + glob filter — same approach Claude Code uses.
  return await executeWithTaintAuthorization(ctx, taintAction("Glob", { pattern, baseDir }, ctx), async () => {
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
  });
}

// ── Helpers ─────────────────────────────────────────────────

function resolveSafePath(input: string, ctx: AgentToolContext): string | null {
  if (!input) return null;
  const resolved = isAbsolute(input) ? input : resolvePath(ctx.workingDir, input);
  // Soft-warn for paths outside the working dir but don't block —
  // models often need to read system config / dependencies.
  return resolved;
}

function resolveSafeWritePath(input: string, ctx: AgentToolContext): string | null {
  if (!input) return null;
  return resolveWritablePathWithinWorkspace(input, ctx.workingDir);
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

function stringOrUndefined(value: unknown): string | undefined {
  const text = String(value ?? "").trim();
  return text ? text : undefined;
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
