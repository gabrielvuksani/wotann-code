/**
 * buildAgentToolContext — one place that assembles the full
 * AgentToolContext (workingDir + permissionMode + optional webSearch /
 * spawnTask / outbound-message backends) from a runtime.
 *
 * Why a shared builder: the agent loop is consumed by 4 surfaces
 * (TUI App.tsx, daemon chat.send, companion query, companion
 * streaming). Inlining the webSearch/spawnTask closures at each
 * site would be 4× duplication and 4× the chance of a subtle
 * divergence. This is the single correct implementation; callers
 * pass their runtime + base context and get a complete one.
 *
 * Layering: deliberately uses a structural runtime type (just
 * `query`) and inlines the sub-query accumulation rather than
 * importing src/cli/runtime-query — core must not depend on cli.
 */
import type { AgentToolContext } from "../tools/agent-tools.js";
import {
  AGENT_TOOL_DEFINITIONS,
  executeAgentTool,
  type AgentTaskRequest,
} from "../tools/agent-tools.js";
import { createDefaultWebSearchProvider } from "../intelligence/search-providers.js";
import type { StreamChunk } from "../providers/types.js";
import { resolveAgentModel, type SpawnConfig } from "../orchestration/agent-registry.js";
import { TaskIsolationManager } from "../sandbox/task-isolation.js";
import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";
import { runAgent } from "./runtime-agent-loop.js";
import type { ToolDefinition, WotannQueryOptions } from "./types.js";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import type { HookPayload } from "../hooks/engine.js";

const execFileAsync = promisify(execFile);

export interface AgentToolContextBase {
  readonly workingDir: string;
  readonly permissionMode?: "ask-always" | "smart" | "auto-approve" | "autonomous";
  readonly sandboxCommands?: boolean;
  readonly dockerSandboxSession?: AgentToolContext["dockerSandboxSession"];
  readonly sendMessage?: AgentToolContext["sendMessage"];
  readonly taintCoordinator?: AgentToolContext["taintCoordinator"];
  readonly taintSessionId?: string;
}

/** Only the surface buildAgentToolContext needs from a runtime. */
interface ToolContextRuntime {
  query(options: WotannQueryOptions): AsyncGenerator<StreamChunk>;
  getTaintApprovalCoordinator?(): NonNullable<AgentToolContext["taintCoordinator"]>;
  getTaintSessionId?(): string;
  getHookEngine?(): {
    fire(payload: HookPayload): Promise<unknown>;
  };
  getAgentSpawnConfigWithContext?(
    agentId: string,
    task: string,
    options?: {
      readonly defaultMaxCharsPerFile?: number;
      readonly totalBudgetChars?: number;
    },
  ): Promise<SpawnConfig | undefined>;
}

export function buildAgentToolContext(
  rt: ToolContextRuntime,
  base: AgentToolContextBase,
): AgentToolContext {
  const taintCoordinator = base.taintCoordinator ?? rt.getTaintApprovalCoordinator?.();
  const taintSessionId = base.taintSessionId ?? rt.getTaintSessionId?.();
  const resolvedBase: AgentToolContextBase = {
    ...base,
    ...(taintCoordinator ? { taintCoordinator } : {}),
    ...(taintSessionId ? { taintSessionId } : {}),
  };
  return {
    workingDir: base.workingDir,
    permissionMode: base.permissionMode,
    sandboxCommands: base.sandboxCommands,
    ...(base.dockerSandboxSession ? { dockerSandboxSession: base.dockerSandboxSession } : {}),
    ...(taintCoordinator ? { taintCoordinator } : {}),
    ...(taintSessionId ? { taintSessionId } : {}),
    webSearch: async (query: string): Promise<string> => {
      const provider = createDefaultWebSearchProvider();
      if (!provider) {
        return "[Error] WebSearch: no search API key configured (set BRAVE_API_KEY or TAVILY_API_KEY)";
      }
      try {
        const hits = await provider.search(query, 5);
        if (hits.length === 0) return `[Error] WebSearch: no results for "${query}"`;
        return hits.map((h) => `${h.title}\n${h.url}\n${h.snippet}`).join("\n\n");
      } catch (e) {
        return `[Error] WebSearch failed: ${e instanceof Error ? e.message : String(e)}`;
      }
    },
    ...(base.sendMessage ? { sendMessage: base.sendMessage } : {}),
    spawnTask: (request: AgentTaskRequest): Promise<string> => spawnTaskRequest(rt, resolvedBase, request),
  };
}

async function spawnTaskRequest(
  rt: ToolContextRuntime,
  base: AgentToolContextBase,
  request: AgentTaskRequest,
): Promise<string> {
  const prompt = request.prompt.trim();
  if (!prompt) return "[Error] Task: prompt is required";

  const spawnConfig = await resolveSpawnConfig(rt, request);
  if (typeof spawnConfig === "string") return spawnConfig;

  const workspace = await resolveTaskWorkspace(base.workingDir, request, rt.getHookEngine?.());
  if ("error" in workspace) return workspace.error;

  const { provider, model } = resolveTaskModel(request, spawnConfig);
  const tools = filterTaskTools(spawnConfig);
  const systemPrompt = buildTaskSystemPrompt(spawnConfig);
  const maxIterations = request.maxIterations ?? Math.min(spawnConfig?.maxTurns ?? 8, 20);
  const workingDir = workspace.worktreePath ?? base.workingDir;
  const hookEngine = rt.getHookEngine?.();

  const childCtx: AgentToolContext = {
    workingDir,
    permissionMode: base.permissionMode,
    sandboxCommands: base.sandboxCommands,
    ...(base.dockerSandboxSession ? { dockerSandboxSession: base.dockerSandboxSession } : {}),
    ...(base.taintCoordinator ? { taintCoordinator: base.taintCoordinator } : {}),
    ...(base.taintSessionId ? { taintSessionId: base.taintSessionId } : {}),
    webSearch: async (query: string): Promise<string> => {
      const provider_ = createDefaultWebSearchProvider();
      if (!provider_) {
        return "[Error] WebSearch: no search API key configured (set BRAVE_API_KEY or TAVILY_API_KEY)";
      }
      const hits = await provider_.search(query, 5);
      return hits.length > 0
        ? hits.map((h) => `${h.title}\n${h.url}\n${h.snippet}`).join("\n\n")
        : `[Error] WebSearch: no results for "${query}"`;
    },
    ...(base.sendMessage ? { sendMessage: base.sendMessage } : {}),
    spawnTask: (nested: AgentTaskRequest): Promise<string> =>
      spawnTaskRequest(rt, { ...base, workingDir }, nested),
  };

  let out = "";
  await hookEngine?.fire({
    event: "SubagentStart",
    content: prompt,
    cwd: workingDir,
    timestamp: Date.now(),
    hookSpecificInput: {
      subagentType: request.subagentType ?? null,
      isolation: request.isolation ?? "none",
      provider: provider ?? null,
      model: model ?? null,
      maxIterations,
    },
  });

  try {
    for await (const ev of runAgent({
      prompt,
      context: [],
      maxIterations,
      provider,
      model,
      tools,
      query: (options) =>
        rt.query({
          ...options,
          systemPrompt,
          ...(provider ? { provider } : {}),
          ...(model ? { model } : {}),
          tools: options.tools,
        }),
      executeTool: (name, input) => executeAgentTool(name, input, childCtx),
    })) {
      if ("type" in ev && ev.type === "text") out += ev.content;
      if ("type" in ev && ev.type === "error") out += `[Error] ${ev.content}`;
    }
  } finally {
    await hookEngine?.fire({
      event: "SubagentStop",
      content: out,
      cwd: workingDir,
      timestamp: Date.now(),
      hookSpecificInput: {
        subagentType: request.subagentType ?? null,
        isolation: request.isolation ?? "none",
        provider: provider ?? null,
        model: model ?? null,
        outputChars: out.length,
      },
    });
  }

  if (workspace.worktreePath) {
    const status = await gitStatusShort(workspace.worktreePath);
    const metadata = [
      "[Task isolation]",
      `worktree: ${workspace.worktreePath}`,
      `branch: ${workspace.branch}`,
      status ? `changes:\n${status}` : "changes: none",
    ].join("\n");
    return out.trim() ? `${out.trim()}\n\n${metadata}` : metadata;
  }

  return out;
}

async function resolveSpawnConfig(
  rt: ToolContextRuntime,
  request: AgentTaskRequest,
): Promise<SpawnConfig | undefined | string> {
  if (!request.subagentType) return undefined;
  if (!rt.getAgentSpawnConfigWithContext) {
    return `[Error] Task: subagent_type "${request.subagentType}" requested but this runtime has no agent registry`;
  }
  const config = await rt.getAgentSpawnConfigWithContext(request.subagentType, request.prompt);
  if (!config) return `[Error] Task: unknown subagent_type "${request.subagentType}"`;
  return config;
}

function resolveTaskModel(
  request: AgentTaskRequest,
  spawnConfig: SpawnConfig | undefined,
): { provider?: string; model?: string } {
  if (request.provider && !request.model && spawnConfig) {
    const resolved = resolveAgentModel(spawnConfig.model, { providerHint: request.provider });
    return {
      provider: request.provider,
      ...(resolved.model ? { model: resolved.model } : {}),
    };
  }
  if (request.provider || request.model) {
    return {
      ...(request.provider ? { provider: request.provider } : {}),
      ...(request.model ? { model: request.model } : {}),
    };
  }
  if (spawnConfig?.modelOverride) {
    return {
      provider: spawnConfig.modelOverride.provider,
      model: spawnConfig.modelOverride.name,
    };
  }
  if (spawnConfig) {
    const resolved = resolveAgentModel(spawnConfig.model);
    return {
      ...(resolved.provider ? { provider: resolved.provider } : {}),
      ...(resolved.model ? { model: resolved.model } : {}),
    };
  }
  return {};
}

function filterTaskTools(spawnConfig: SpawnConfig | undefined): readonly ToolDefinition[] {
  if (!spawnConfig) return AGENT_TOOL_DEFINITIONS as readonly ToolDefinition[];
  const allowed = new Set(spawnConfig.allowedTools);
  const denied = new Set(spawnConfig.deniedTools);
  return (AGENT_TOOL_DEFINITIONS as readonly ToolDefinition[]).filter(
    (tool) => allowed.has(tool.name) && !denied.has(tool.name),
  );
}

function buildTaskSystemPrompt(spawnConfig: SpawnConfig | undefined): string {
  if (spawnConfig) return spawnConfig.systemPrompt;
  return [
    "You are a focused WOTANN sub-agent.",
    "Work on only the delegated task and return a concise result for the parent agent.",
    "Do not assume parent context beyond the task prompt and available tools.",
  ].join("\n");
}

async function resolveTaskWorkspace(
  workingDir: string,
  request: AgentTaskRequest,
  hookEngine?: {
    fire(payload: HookPayload): Promise<unknown>;
  },
): Promise<
  | { readonly worktreePath: string | null; readonly branch: string | null }
  | { readonly error: string }
> {
  if (request.isolation !== "worktree") {
    return { worktreePath: null, branch: null };
  }

  const manager = new TaskIsolationManager(
    workingDir,
    resolveWotannHomeSubdir("task-tool-worktrees"),
    hookEngine,
  );
  const taskId = `task-${randomUUID().slice(0, 12)}`;
  try {
    const isolated = await manager.createIsolation(taskId, request.prompt);
    return { worktreePath: isolated.worktreePath, branch: isolated.branch };
  } catch (err) {
    return {
      error: `[Error] Task isolation: failed to create worktree: ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }
}

async function gitStatusShort(cwd: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", ["status", "--short"], {
      cwd,
      timeout: 10_000,
      maxBuffer: 1024 * 1024,
    });
    return stdout.toString().trim();
  } catch {
    return "";
  }
}
