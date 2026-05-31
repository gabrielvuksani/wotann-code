import type { WotannRuntime, RuntimeStatus } from "../core/runtime.js";
import type { WotannQueryOptions } from "../core/types.js";
import type { StreamChunk } from "../providers/types.js";
import { runAgent, type ToolResultEvent } from "../core/runtime-agent-loop.js";
import { buildAgentToolContext } from "../core/agent-tool-context.js";
import { AGENT_TOOL_DEFINITIONS, executeAgentTool } from "../tools/agent-tools.js";
import { buildEnvironmentBootstrap } from "../intelligence/amplifier.js";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export interface RuntimeQueryHandlers {
  readonly onText?: (chunk: StreamChunk) => void;
  readonly onError?: (chunk: StreamChunk) => void;
  readonly onToolResult?: (event: ToolResultEvent) => void;
}

export interface RuntimeQueryResult {
  readonly output: string;
  readonly errors: readonly string[];
  readonly tokensUsed: number;
  readonly costUsd: number;
  readonly provider?: string;
  readonly model?: string;
  readonly structuredOutput?: unknown;
}

type RuntimeQueryLike = Pick<WotannRuntime, "query" | "getStatus"> &
  Partial<Pick<WotannRuntime, "getWorkingDir" | "getPermissionMode" | "registerUserTaintSource">>;

/**
 * Execute a query through WotannRuntime and return aggregated output, errors,
 * token usage, and cost delta for that call. This keeps CLI/headless
 * surfaces on the same agentic harness path as the TUI/daemon instead of
 * dropping down to one-shot runtime.query().
 *
 * Round 64 — `options.images` (raw base64-encoded PNG/JPEG/WebP/GIF strings,
 * with or without `data:image/...;base64,` prefix) flows transparently:
 * `WotannQueryOptions` carries the field, the runtime converts each entry
 * into a `VisionInput` via `vision/ingest.fromBuffer`, and vision-capable
 * adapters encode them into their provider's native image wire format
 * (Anthropic image blocks, OpenAI `input_image`, Gemini `inlineData`,
 * Ollama `images:[]`). Malformed entries surface as `error` chunks via
 * `handlers.onError`; the rest of the turn proceeds without them so a
 * single bad paste never poisons the whole call (QB #6 honest fallback).
 */
export async function runRuntimeQuery(
  runtime: RuntimeQueryLike,
  options: WotannQueryOptions,
  handlers: RuntimeQueryHandlers = {},
): Promise<RuntimeQueryResult> {
  const before = runtime.getStatus();
  let output = "";
  const errors: string[] = [];
  let chunkTokens = 0;
  let provider: string | undefined;
  let model: string | undefined;

  const schemaPrompt =
    options.jsonSchema !== undefined
      ? buildJsonSchemaInstruction(options.jsonSchema)
      : "";
  const agentOptions =
    schemaPrompt.length > 0
      ? {
          ...options,
          systemPrompt: [options.systemPrompt, schemaPrompt].filter(Boolean).join("\n\n"),
        }
      : options;
  const workingDir = getRuntimeWorkingDir(runtime);
  const bootstrapContext = buildEnvironmentBootstrap({
    workingDir,
    platform: process.platform,
    ...detectGitBootstrap(workingDir),
    packageManager: detectPackageManager(workingDir),
  });
  const contextWithBootstrap: readonly import("../core/types.js").AgentMessage[] = [
    ...(agentOptions.context ?? []),
    { role: "system", content: bootstrapContext },
  ];
  runtime.registerUserTaintSource?.(agentOptions.prompt);

  for await (const event of runAgent({
    prompt: agentOptions.prompt,
    context: contextWithBootstrap,
    model: agentOptions.model,
    provider: agentOptions.provider,
    tools: agentOptions.tools ?? AGENT_TOOL_DEFINITIONS,
    query: (turnOptions) =>
      runtime.query({
        ...agentOptions,
        ...turnOptions,
      }),
    executeTool: (name, input) =>
      executeAgentTool(
        name,
        input,
        buildAgentToolContext(runtime, {
          workingDir: getRuntimeWorkingDir(runtime),
          permissionMode: getRuntimePermissionMode(runtime),
        }),
      ),
  })) {
    if ("kind" in event) {
      if (event.kind === "tool_result") handlers.onToolResult?.(event);
      continue;
    }

    const chunk = event;
    if (chunk.type === "text") {
      output += chunk.content;
      handlers.onText?.(chunk);
    } else if (chunk.type === "error") {
      errors.push(chunk.content);
      handlers.onError?.(chunk);
    }

    if (chunk.tokensUsed) chunkTokens = chunk.tokensUsed;
    if (chunk.provider) provider = chunk.provider;
    if (chunk.model) model = chunk.model;
  }

  let structuredOutput: unknown;
  if (options.jsonSchema !== undefined) {
    const validation = parseAndValidateJsonSchemaOutput(output, options.jsonSchema);
    if (validation.ok) {
      structuredOutput = validation.value;
      output = JSON.stringify(validation.value, null, 2);
    } else {
      errors.push(validation.error);
      handlers.onError?.({ type: "error", content: validation.error });
    }
  }

  const after = runtime.getStatus();
  return {
    output,
    errors,
    tokensUsed: deriveDelta(before, after, chunkTokens, "totalTokens"),
    costUsd: deriveDelta(before, after, 0, "totalCost"),
    provider,
    model,
    ...(structuredOutput !== undefined ? { structuredOutput } : {}),
  };
}

function detectGitBootstrap(
  cwd: string,
): { readonly gitRoot?: string; readonly gitStatus?: string } {
  const timeout = 2_000;
  try {
    const gitRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout,
    }).trim();
    const gitStatus = execFileSync("git", ["status", "--short", "--untracked-files=no"], {
      cwd,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout,
    })
      .trim()
      .split("\n")
      .slice(0, 80)
      .join("\n");
    return {
      gitRoot,
      ...(gitStatus.length > 0 ? { gitStatus } : {}),
    };
  } catch {
    return {};
  }
}

function detectPackageManager(cwd: string): string | undefined {
  if (existsSync(join(cwd, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(cwd, "yarn.lock"))) return "yarn";
  if (existsSync(join(cwd, "package-lock.json"))) return "npm";
  if (existsSync(join(cwd, "bun.lockb")) || existsSync(join(cwd, "bun.lock"))) return "bun";
  return undefined;
}

function buildJsonSchemaInstruction(schema: Readonly<Record<string, unknown>>): string {
  return [
    "[Structured Output]",
    "Return exactly one JSON value that validates against this JSON Schema. Do not wrap it in markdown fences, prose, comments, or trailing text.",
    JSON.stringify(schema, null, 2),
  ].join("\n");
}

type SchemaValidationResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: string };

function parseAndValidateJsonSchemaOutput(
  output: string,
  schema: Readonly<Record<string, unknown>>,
): SchemaValidationResult {
  let value: unknown;
  try {
    value = JSON.parse(output.trim());
  } catch (err) {
    return {
      ok: false,
      error: `Structured output validation failed: response is not valid JSON (${err instanceof Error ? err.message : String(err)})`,
    };
  }
  const error = validateJsonSchemaValue(value, schema, "$");
  return error === null ? { ok: true, value } : { ok: false, error };
}

function validateJsonSchemaValue(
  value: unknown,
  schema: Readonly<Record<string, unknown>>,
  path: string,
): string | null {
  const type = schema["type"];
  if (typeof type === "string") {
    const typeError = validateJsonType(value, type, path);
    if (typeError !== null) return typeError;
  }
  if (type === "object") {
    if (!isRecord(value)) return `${path} must be an object`;
    const required = Array.isArray(schema["required"])
      ? schema["required"].filter((item): item is string => typeof item === "string")
      : [];
    for (const key of required) {
      if (!(key in value)) return `${path}.${key} is required`;
    }
    const properties = isRecord(schema["properties"]) ? schema["properties"] : {};
    for (const [key, childSchema] of Object.entries(properties)) {
      if (key in value && isRecord(childSchema)) {
        const childError = validateJsonSchemaValue(value[key], childSchema, `${path}.${key}`);
        if (childError !== null) return childError;
      }
    }
    if (schema["additionalProperties"] === false) {
      const allowed = new Set(Object.keys(properties));
      for (const key of Object.keys(value)) {
        if (!allowed.has(key)) return `${path}.${key} is not allowed`;
      }
    }
  }
  if (type === "array") {
    if (!Array.isArray(value)) return `${path} must be an array`;
    const itemSchema = schema["items"];
    if (isRecord(itemSchema)) {
      for (let i = 0; i < value.length; i += 1) {
        const childError = validateJsonSchemaValue(value[i], itemSchema, `${path}[${i}]`);
        if (childError !== null) return childError;
      }
    }
  }
  return null;
}

function validateJsonType(value: unknown, type: string, path: string): string | null {
  if (type === "string" && typeof value !== "string") return `${path} must be a string`;
  if (type === "number" && (typeof value !== "number" || !Number.isFinite(value))) {
    return `${path} must be a finite number`;
  }
  if (
    type === "integer" &&
    (typeof value !== "number" || !Number.isInteger(value))
  ) {
    return `${path} must be an integer`;
  }
  if (type === "boolean" && typeof value !== "boolean") return `${path} must be a boolean`;
  if (type === "object" && !isRecord(value)) return `${path} must be an object`;
  if (type === "array" && !Array.isArray(value)) return `${path} must be an array`;
  if (type === "null" && value !== null) return `${path} must be null`;
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getRuntimeWorkingDir(runtime: RuntimeQueryLike): string {
  return typeof runtime.getWorkingDir === "function" ? runtime.getWorkingDir() : process.cwd();
}

function getRuntimePermissionMode(
  runtime: RuntimeQueryLike,
): "ask-always" | "smart" | "auto-approve" | "autonomous" | undefined {
  if (typeof runtime.getPermissionMode !== "function") return undefined;
  const mode = runtime.getPermissionMode();
  return mode === "ask-always" ||
    mode === "smart" ||
    mode === "auto-approve" ||
    mode === "autonomous"
    ? mode
    : undefined;
}

function deriveDelta(
  before: RuntimeStatus,
  after: RuntimeStatus,
  fallback: number,
  field: "totalTokens" | "totalCost",
): number {
  const delta = after[field] - before[field];
  if (!Number.isFinite(delta) || delta < 0) {
    return fallback;
  }
  if (delta === 0 && fallback > 0) {
    return fallback;
  }
  return delta;
}
