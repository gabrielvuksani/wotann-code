import { isAbsolute, relative, resolve } from "node:path";
import type { ToolDefinition } from "../core/types.js";

export interface SkillRuntimeCapabilityDeclaration {
  readonly name: string;
  readonly allowedTools?: readonly string[];
  readonly pathsRead?: readonly string[];
  readonly pathsWrite?: readonly string[];
  readonly networkEndpoints?: readonly string[];
}

export interface SkillRuntimeCapabilityPolicy {
  readonly activeSkills: readonly string[];
  readonly toolConstrained: boolean;
  readonly allowedToolNames: ReadonlySet<string>;
  readonly declaredTools: readonly string[];
  readonly pathsRead: readonly string[];
  readonly pathsWrite: readonly string[];
  readonly networkEndpoints: readonly string[];
}

export interface SkillToolFilterResult<T extends ToolDefinition> {
  readonly tools: T[];
  readonly blockedTools: readonly string[];
  readonly policy: SkillRuntimeCapabilityPolicy;
}

export interface SkillToolCallCheck {
  readonly allowed: boolean;
  readonly reason?: string;
}

const TOOL_ALIASES: Readonly<Record<string, readonly string[]>> = {
  bash: ["bash", "shell", "terminal_run"],
  edit: ["edit", "hash_anchored_edit", "multi_edit", "multiedit", "notebook_edit"],
  glob: ["glob"],
  grep: ["grep", "rg", "ripgrep"],
  ls: ["ls", "list_files"],
  read: ["read", "read_file", "view", "file_read"],
  task: ["task", "agent", "subagent_spawn"],
  webfetch: ["web_fetch", "fetch", "webfetch"],
  websearch: ["web_search", "x_search", "parallel_search"],
  write: ["write", "write_file", "create_file"],
  xsearch: ["x_search", "web_search"],
};

const READ_TOOL_NAMES = new Set(["read", "read_file", "view", "file_read", "grep", "rg", "glob", "ls"]);
const WRITE_TOOL_NAMES = new Set([
  "edit",
  "hash_anchored_edit",
  "multi_edit",
  "multiedit",
  "notebook_edit",
  "write",
  "write_file",
  "create_file",
]);
const NETWORK_TOOL_NAMES = new Set(["web_fetch", "fetch", "webfetch", "x_search", "web_search"]);

export function buildSkillRuntimeCapabilityPolicy(
  declarations: readonly SkillRuntimeCapabilityDeclaration[],
): SkillRuntimeCapabilityPolicy {
  const activeSkills = declarations.map((skill) => skill.name);
  const toolDeclaringSkills = declarations.filter((skill) => (skill.allowedTools?.length ?? 0) > 0);
  const declaredTools = uniqueFlatMap(toolDeclaringSkills, (skill) => skill.allowedTools ?? []);
  const allowedToolNames = new Set<string>();
  for (const tool of declaredTools) {
    for (const expanded of expandToolCapability(tool)) {
      allowedToolNames.add(expanded);
    }
  }

  return Object.freeze({
    activeSkills: Object.freeze([...activeSkills]),
    toolConstrained: toolDeclaringSkills.length > 0,
    allowedToolNames,
    declaredTools: Object.freeze(declaredTools),
    pathsRead: Object.freeze(uniqueFlatMap(declarations, (skill) => skill.pathsRead ?? [])),
    pathsWrite: Object.freeze(uniqueFlatMap(declarations, (skill) => skill.pathsWrite ?? [])),
    networkEndpoints: Object.freeze(
      uniqueFlatMap(declarations, (skill) => skill.networkEndpoints ?? []),
    ),
  });
}

export function filterToolsForSkillCapabilities<T extends ToolDefinition>(
  tools: readonly T[],
  declarations: readonly SkillRuntimeCapabilityDeclaration[],
): SkillToolFilterResult<T> {
  const policy = buildSkillRuntimeCapabilityPolicy(declarations);
  if (!policy.toolConstrained) {
    return { tools: [...tools], blockedTools: [], policy };
  }

  const allowed: T[] = [];
  const blocked: string[] = [];
  for (const tool of tools) {
    if (policy.allowedToolNames.has(normalizeToolName(tool.name))) {
      allowed.push(tool);
    } else {
      blocked.push(tool.name);
    }
  }

  return {
    tools: allowed,
    blockedTools: Object.freeze(blocked),
    policy,
  };
}

export function applySkillCapabilityToolFilter<T extends ToolDefinition>(
  tools: T[],
  declarations: readonly SkillRuntimeCapabilityDeclaration[],
): SkillToolFilterResult<T> {
  const result = filterToolsForSkillCapabilities(tools, declarations);
  if (!result.policy.toolConstrained) return result;
  tools.length = 0;
  tools.push(...result.tools);
  return result;
}

export function checkSkillToolCall(
  toolName: string,
  toolInput: Record<string, unknown> | undefined,
  policy: SkillRuntimeCapabilityPolicy,
  workingDir: string,
): SkillToolCallCheck {
  const normalizedTool = normalizeToolName(toolName);
  if (policy.toolConstrained && !policy.allowedToolNames.has(normalizedTool)) {
    return {
      allowed: false,
      reason: `Active skill policy only permits ${formatList(policy.declaredTools)}; requested "${toolName}". Ask for explicit confirmation before using broader tools.`,
    };
  }

  const trackedPath = extractPathCandidate(toolInput);
  if (trackedPath && WRITE_TOOL_NAMES.has(normalizedTool) && policy.pathsWrite.length > 0) {
    if (!isPathAllowed(trackedPath, policy.pathsWrite, workingDir)) {
      return {
        allowed: false,
        reason: `Active skill policy permits write paths ${formatList(policy.pathsWrite)}; requested "${trackedPath}". Ask for explicit confirmation before writing outside declared paths.`,
      };
    }
  }
  if (trackedPath && READ_TOOL_NAMES.has(normalizedTool) && policy.pathsRead.length > 0) {
    if (!isPathAllowed(trackedPath, policy.pathsRead, workingDir)) {
      return {
        allowed: false,
        reason: `Active skill policy permits read paths ${formatList(policy.pathsRead)}; requested "${trackedPath}". Ask for explicit confirmation before reading outside declared paths.`,
      };
    }
  }

  if (NETWORK_TOOL_NAMES.has(normalizedTool) && policy.networkEndpoints.length > 0) {
    const url =
      typeof toolInput?.["url"] === "string"
        ? toolInput["url"]
        : normalizedTool === "x_search"
          ? "https://x.com"
          : "";
    if (!isEndpointAllowed(url, policy.networkEndpoints)) {
      return {
        allowed: false,
        reason: `Active skill policy permits network endpoints ${formatList(policy.networkEndpoints)}; requested "${url || "<missing url>"}". Ask for explicit confirmation before contacting undeclared endpoints.`,
      };
    }
  }

  return { allowed: true };
}

export function formatSkillCapabilityPolicyPrompt(
  filterResult: SkillToolFilterResult<ToolDefinition>,
): string {
  const { policy, blockedTools } = filterResult;
  if (
    policy.activeSkills.length === 0 ||
    (!policy.toolConstrained &&
      policy.pathsRead.length === 0 &&
      policy.pathsWrite.length === 0 &&
      policy.networkEndpoints.length === 0)
  ) {
    return "";
  }

  const lines = [
    "## Active Skill Capability Policy",
    `Active skills: ${formatList(policy.activeSkills)}`,
  ];
  if (policy.toolConstrained) {
    lines.push(`Allowed tools declared by active skills: ${formatList(policy.declaredTools)}`);
    if (blockedTools.length > 0) {
      lines.push(`Runtime withheld undeclared tools: ${formatList(blockedTools)}`);
    }
  }
  if (policy.pathsRead.length > 0) {
    lines.push(`Declared read paths: ${formatList(policy.pathsRead)}`);
  }
  if (policy.pathsWrite.length > 0) {
    lines.push(`Declared write paths: ${formatList(policy.pathsWrite)}`);
  }
  if (policy.networkEndpoints.length > 0) {
    lines.push(`Declared network endpoints: ${formatList(policy.networkEndpoints)}`);
  }
  lines.push(
    "Do not simulate blocked capabilities. If the task genuinely needs a broader tool, path, or endpoint, ask for explicit user confirmation first.",
  );
  return lines.join("\n");
}

function normalizeToolName(name: string): string {
  return name.trim().replace(/\(.+\)$/, "").replace(/[-\s]/g, "_").toLowerCase();
}

function expandToolCapability(rawName: string): readonly string[] {
  const normalized = normalizeToolName(rawName);
  const compact = normalized.replace(/_/g, "");
  const aliases = TOOL_ALIASES[compact] ?? TOOL_ALIASES[normalized];
  return Object.freeze([normalized, ...(aliases ?? [])].map(normalizeToolName));
}

function extractPathCandidate(input: Record<string, unknown> | undefined): string | null {
  if (!input) return null;
  const candidate =
    input["file_path"] ??
    input["path"] ??
    input["target_file"] ??
    input["targetPath"] ??
    input["notebook_path"];
  return typeof candidate === "string" && candidate.length > 0 ? candidate : null;
}

function isPathAllowed(candidate: string, allowedPatterns: readonly string[], workingDir: string): boolean {
  const resolvedCandidate = isAbsolute(candidate) ? resolve(candidate) : resolve(workingDir, candidate);
  return allowedPatterns.some((pattern) => {
    const normalizedPattern = pattern.endsWith("/**") ? pattern.slice(0, -3) : pattern;
    const resolvedPattern = isAbsolute(normalizedPattern)
      ? resolve(normalizedPattern)
      : resolve(workingDir, normalizedPattern);
    const rel = relative(resolvedPattern, resolvedCandidate);
    return (
      resolvedCandidate === resolvedPattern ||
      (!rel.startsWith("..") && !isAbsolute(rel)) ||
      globSuffixMatches(candidate, pattern)
    );
  });
}

function globSuffixMatches(candidate: string, pattern: string): boolean {
  if (!pattern.includes("*")) return false;
  const suffix = pattern.replace(/^\*\*\//, "").replace(/^\*/, "");
  return suffix.length > 0 && candidate.endsWith(suffix);
}

function isEndpointAllowed(url: string, allowedEndpoints: readonly string[]): boolean {
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return allowedEndpoints.some((endpoint) => {
    if (endpoint === "*") return true;
    try {
      const allowed = new URL(endpoint.includes("://") ? endpoint : `https://${endpoint}`);
      return parsed.hostname === allowed.hostname && parsed.protocol === allowed.protocol;
    } catch {
      return parsed.hostname === endpoint;
    }
  });
}

function uniqueFlatMap<T>(
  entries: readonly SkillRuntimeCapabilityDeclaration[],
  picker: (entry: SkillRuntimeCapabilityDeclaration) => readonly T[],
): T[] {
  return [...new Set(entries.flatMap((entry) => picker(entry)))];
}

function formatList(values: readonly string[]): string {
  return values.length > 0 ? values.join(", ") : "<none>";
}
