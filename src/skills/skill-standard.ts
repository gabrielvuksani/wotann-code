/**
 * Agent Skills Open-Standard Adapter (agentskills.io format).
 *
 * Session-6 competitor-win port (P10). Adopt the SKILL.md frontmatter
 * shape shared across OpenAI Skills, Hermes Agent, and Superpowers —
 * making every skill in those ecosystems a drop-in WOTANN skill without
 * translation. The adapter is one-way (parse external format into
 * WOTANN's internal SkillEntry) rather than a bidirectional migration,
 * since WOTANN's existing skills already load via the same frontmatter
 * path; this module adds a FORMAL TYPE for the cross-ecosystem shape.
 *
 * Frontmatter schema (agentskills.io v1.1):
 *
 *   ---
 *   name: string (unique identifier, kebab-case preferred)
 *   description: string (one-sentence purpose)
 *   version?: string (semver, default "1.0.0")
 *   license?: string (SPDX identifier, default "UNLICENSED")
 *   domain?: string ("software-development" | "research" | "devops" | ...)
 *   tier?: string ("system" | "curated" | "experimental", default "curated")
 *   author?: { name: string; email?: string; url?: string }
 *   triggers?: string[]       (phrases that should auto-invoke the skill)
 *   requires?: string[]       (runtime prerequisites — gates loading)
 *   allowed_tools?: string[]  (tools the skill may ask to use)
 *   input_modes?: string[]    (text, image, audio, video, files, screen, ...)
 *   output_modes?: string[]   (markdown, patch, slides, chart, artifact, ...)
 *   tags?: string[]           (search facets)
 *   mcp_servers?: string[]    (MCP servers the skill integrates with)
 *   providers?: string[]      (provider-specific native paths, if any)
 *   models?: string[]         (model-specific native paths, if any)
 *   outputs?: string[]        (artifacts/signals produced on success)
 *   ---
 *
 *   # Body (markdown) — optional heading + paragraphs, rendered into the
 *   # system prompt when the skill triggers.
 */

import { parse as parseYaml } from "yaml";

export type SkillTier = "system" | "curated" | "experimental";

export interface SkillAuthor {
  readonly name: string;
  readonly email?: string;
  readonly url?: string;
}

export interface AgentSkillFrontmatter {
  readonly name: string;
  readonly description: string;
  readonly version?: string;
  readonly license?: string;
  readonly domain?: string;
  readonly tier?: SkillTier;
  readonly author?: SkillAuthor;
  readonly tags?: readonly string[];
  readonly triggers?: readonly string[];
  readonly requires?: readonly string[];
  readonly allowedTools?: readonly string[];
  readonly inputModes?: readonly string[];
  readonly outputModes?: readonly string[];
  readonly mcpServers?: readonly string[];
  readonly providers?: readonly string[];
  readonly models?: readonly string[];
  readonly outputs?: readonly string[];
  readonly compatibility?: SkillCompatibility;
  readonly paths?: SkillPathPolicy;
  readonly effort?: "low" | "medium" | "high" | "max";
  readonly shell?: SkillShellPolicy;
  readonly disableModelInvocation?: boolean;
  readonly userInvocable?: boolean;
  readonly agent?: string;
  readonly hooks?: SkillHooksPolicy;
}

export interface SkillPathPolicy {
  readonly read?: readonly string[];
  readonly write?: readonly string[];
}

export interface SkillShellPolicy {
  readonly allow?: readonly string[];
  readonly deny?: readonly string[];
}

export interface SkillHooksPolicy {
  readonly once?: readonly string[];
}

export interface SkillShellInjection {
  readonly command: string;
  readonly source: "inline" | "fenced";
  readonly line: number;
}

export interface SkillCompatibility {
  readonly providers?: readonly string[];
  readonly models?: readonly string[];
  readonly tools?: readonly string[];
  readonly mcpServers?: readonly string[];
  readonly inputModes?: readonly string[];
  readonly outputModes?: readonly string[];
  readonly surfaces?: readonly string[];
  readonly runtimes?: readonly string[];
}

export interface AgentSkill extends AgentSkillFrontmatter {
  readonly body: string;
  readonly sourcePath: string;
}

/**
 * Parse an agentskills.io-format SKILL.md file. Returns null when the
 * file lacks frontmatter OR the required name/description fields. Tolerant
 * of YAML keys in any order and of blank lines around the `---` fences.
 * Does NOT execute any code — pure string parse.
 */
export function parseAgentSkillFile(content: string, sourcePath: string): AgentSkill | null {
  const match = content.match(/^---\s*\n([\s\S]*?)\n---\s*\n?([\s\S]*)$/);
  if (!match) return null;
  const [, rawFrontmatter, body] = match;
  const frontmatter = parseAgentSkillFrontmatter(rawFrontmatter ?? "");
  if (!frontmatter) return null;
  return { ...frontmatter, body: (body ?? "").trim(), sourcePath };
}

/**
 * Parse the YAML-subset frontmatter. We don't pull a full YAML parser
 * because agentskills.io is deliberately flat — just `key: value` and
 * `key: [a, b]` and `key: {name: X}`. Handling the full YAML grammar
 * adds weight without buying anything for skill files.
 */
export function parseAgentSkillFrontmatter(raw: string): AgentSkillFrontmatter | null {
  const parsed = parseFrontmatterYaml(raw);
  if (!parsed) return null;
  const fields = parsed;
  const name = readString(fields, "name");
  const description = readString(fields, "description");
  if (typeof name !== "string" || typeof description !== "string") return null;
  const compatibility = toCompatibility(fields);
  return {
    name: name.trim(),
    description: description.trim(),
    version: readString(fields, "version"),
    license: readString(fields, "license"),
    domain: readString(fields, "domain"),
    tier: toSkillTier(readUnknown(fields, "tier")),
    author: toAuthor(readUnknown(fields, "author")),
    tags: readStringArray(fields, "tags", "keywords"),
    triggers: readStringArray(fields, "triggers"),
    requires: readStringArray(fields, "requires", "requirements"),
    allowedTools: readStringArray(fields, "allowedTools", "allowed_tools", "allowed-tools", "tools"),
    inputModes: readStringArray(fields, "inputModes", "input_modes", "input-modes"),
    outputModes: readStringArray(fields, "outputModes", "output_modes", "output-modes"),
    mcpServers: readStringArray(fields, "mcpServers", "mcp_servers", "mcp-servers", "mcps"),
    providers: readStringArray(fields, "providers"),
    models: readStringArray(fields, "models"),
    outputs: readStringArray(fields, "outputs"),
    compatibility,
    paths: toPathPolicy(readUnknown(fields, "paths")),
    effort: toEffort(readUnknown(fields, "effort")),
    shell: toShellPolicy(readUnknown(fields, "shell")),
    disableModelInvocation: readBoolean(
      fields,
      "disableModelInvocation",
      "disable_model_invocation",
      "disable-model-invocation",
    ),
    userInvocable: readBoolean(fields, "userInvocable", "user_invocable", "user-invocable"),
    agent: readString(fields, "agent"),
    hooks: toHooksPolicy(readUnknown(fields, "hooks")),
  };
}

function parseFrontmatterYaml(raw: string): Readonly<Record<string, unknown>> | null {
  let parsed: unknown;
  try {
    parsed = parseYaml(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  return parsed as Readonly<Record<string, unknown>>;
}

function readUnknown(fields: Readonly<Record<string, unknown>>, ...keys: readonly string[]): unknown {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(fields, key)) return fields[key];
  }
  return undefined;
}

function readString(
  fields: Readonly<Record<string, unknown>>,
  ...keys: readonly string[]
): string | undefined {
  const value = readUnknown(fields, ...keys);
  return typeof value === "string" ? value.trim() : undefined;
}

function readBoolean(
  fields: Readonly<Record<string, unknown>>,
  ...keys: readonly string[]
): boolean | undefined {
  const value = readUnknown(fields, ...keys);
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value.toLowerCase() === "true") return true;
    if (value.toLowerCase() === "false") return false;
  }
  return undefined;
}

function toSkillTier(value: unknown): SkillTier | undefined {
  if (value === "system" || value === "curated" || value === "experimental") return value;
  return undefined;
}

function toAuthor(value: unknown): SkillAuthor | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const obj = value as Record<string, unknown>;
  if (typeof obj["name"] !== "string") return undefined;
  return {
    name: obj["name"] as string,
    email: typeof obj["email"] === "string" ? (obj["email"] as string) : undefined,
    url: typeof obj["url"] === "string" ? (obj["url"] as string) : undefined,
  };
}

function toEffort(value: unknown): "low" | "medium" | "high" | "max" | undefined {
  if (value === "low" || value === "medium" || value === "high" || value === "max") return value;
  return undefined;
}

function toPathPolicy(value: unknown): SkillPathPolicy | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const obj = value as Readonly<Record<string, unknown>>;
  const paths: SkillPathPolicy = {
    read: toStringArray(obj["read"]),
    write: toStringArray(obj["write"]),
  };
  return paths.read || paths.write ? paths : undefined;
}

function toShellPolicy(value: unknown): SkillShellPolicy | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const obj = value as Readonly<Record<string, unknown>>;
  const shell: SkillShellPolicy = {
    allow: toStringArray(obj["allow"]),
    deny: toStringArray(obj["deny"]),
  };
  return shell.allow || shell.deny ? shell : undefined;
}

function toHooksPolicy(value: unknown): SkillHooksPolicy | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const obj = value as Readonly<Record<string, unknown>>;
  const hooks: SkillHooksPolicy = {
    once: toStringArray(obj["once"]),
  };
  return hooks.once ? hooks : undefined;
}

function readStringArray(
  fields: Readonly<Record<string, unknown>>,
  ...keys: readonly string[]
): readonly string[] | undefined {
  return toStringArray(readUnknown(fields, ...keys));
}

function toStringArray(value: unknown): readonly string[] | undefined {
  if (Array.isArray(value)) {
    const filtered = value
      .filter((v): v is string => typeof v === "string")
      .map((v) => v.trim())
      .filter((v) => v.length > 0);
    return filtered.length > 0 ? filtered : undefined;
  }
  if (typeof value === "string") {
    const parts = value.includes(",") ? value.split(",") : [value];
    const filtered = parts.map((v) => v.trim()).filter((v) => v.length > 0);
    return filtered.length > 0 ? filtered : undefined;
  }
  return undefined;
}

function toCompatibility(fields: Readonly<Record<string, unknown>>): SkillCompatibility | undefined {
  const raw = readUnknown(fields, "compatibility");
  const obj =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Readonly<Record<string, unknown>>)
      : {};
  const compatibility: SkillCompatibility = {
    providers:
      toStringArray(obj["providers"]) ?? readStringArray(fields, "providers", "provider_paths"),
    models: toStringArray(obj["models"]) ?? readStringArray(fields, "models", "model_paths"),
    tools: toStringArray(obj["tools"]) ?? readStringArray(fields, "allowedTools", "allowed_tools"),
    mcpServers:
      toStringArray(obj["mcpServers"]) ??
      toStringArray(obj["mcp_servers"]) ??
      readStringArray(fields, "mcpServers", "mcp_servers", "mcp-servers", "mcps"),
    inputModes:
      toStringArray(obj["inputModes"]) ??
      toStringArray(obj["input_modes"]) ??
      readStringArray(fields, "inputModes", "input_modes", "input-modes"),
    outputModes:
      toStringArray(obj["outputModes"]) ??
      toStringArray(obj["output_modes"]) ??
      readStringArray(fields, "outputModes", "output_modes", "output-modes"),
    surfaces: toStringArray(obj["surfaces"]),
    runtimes: toStringArray(obj["runtimes"]),
  };
  return Object.values(compatibility).some((value) => value !== undefined) ? compatibility : undefined;
}

/**
 * Validate an AgentSkill against the agentskills.io v1.0 minimums.
 * Returns a list of human-readable problems (empty when valid).
 * Does NOT mutate the skill.
 */
export function validateAgentSkill(skill: AgentSkill): readonly string[] {
  const problems: string[] = [];
  if (!skill.name || !/^[a-z0-9][a-z0-9-]*[a-z0-9]$/i.test(skill.name)) {
    problems.push(
      "name must be non-empty and start+end with alphanumerics; hyphens allowed internally",
    );
  }

  if (!skill.description || skill.description.length < 5) {
    problems.push("description must be at least 5 characters");
  }
  if (skill.version && !/^\d+\.\d+\.\d+/.test(skill.version)) {
    problems.push("version must follow semver (e.g. '1.0.0')");
  }
  if (skill.body.length === 0) {
    problems.push("body must be non-empty — the skill needs content to inject");
  }
  return problems;
}

export function extractSkillShellInjections(body: string): readonly SkillShellInjection[] {
  const injections: SkillShellInjection[] = [];
  const lines = body.split(/\r?\n/);
  let inCommandFence = false;
  let fenceStartLine = 0;
  let fenceLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    const lineNo = i + 1;

    if (inCommandFence) {
      if (trimmed === "```") {
        const command = fenceLines.join("\n").trim();
        if (command.length > 0) {
          injections.push({ command, source: "fenced", line: fenceStartLine });
        }
        inCommandFence = false;
        fenceLines = [];
      } else {
        fenceLines.push(line);
      }
      continue;
    }

    if (trimmed === "```!") {
      inCommandFence = true;
      fenceStartLine = lineNo;
      fenceLines = [];
      continue;
    }

    if (trimmed.startsWith("!cmd ")) {
      const command = trimmed.slice("!cmd ".length).trim();
      if (command.length > 0) {
        injections.push({ command, source: "inline", line: lineNo });
      }
    }
  }

  return injections;
}

/**
 * Render an AgentSkill back to the canonical SKILL.md format. Useful
 * for exporting a WOTANN skill as a portable file other ecosystems can
 * consume without transformation.
 */
export function renderAgentSkillFile(skill: AgentSkill): string {
  const fm: string[] = ["---", `name: ${skill.name}`, `description: ${skill.description}`];
  if (skill.version) fm.push(`version: ${skill.version}`);
  if (skill.license) fm.push(`license: ${skill.license}`);
  if (skill.domain) fm.push(`domain: ${skill.domain}`);
  if (skill.tier) fm.push(`tier: ${skill.tier}`);
  if (skill.author) {
    const parts: string[] = [`name: ${skill.author.name}`];
    if (skill.author.email) parts.push(`email: ${skill.author.email}`);
    if (skill.author.url) parts.push(`url: ${skill.author.url}`);
    fm.push(`author: {${parts.join(", ")}}`);
  }
  if (skill.tags && skill.tags.length > 0) {
    fm.push(`tags: [${skill.tags.map((t) => JSON.stringify(t)).join(", ")}]`);
  }
  if (skill.triggers && skill.triggers.length > 0) {
    fm.push(`triggers: [${skill.triggers.map((t) => JSON.stringify(t)).join(", ")}]`);
  }
  if (skill.requires && skill.requires.length > 0) {
    fm.push(`requires: [${skill.requires.map((t) => JSON.stringify(t)).join(", ")}]`);
  }
  if (skill.allowedTools && skill.allowedTools.length > 0) {
    fm.push(`allowed_tools: [${skill.allowedTools.map((t) => JSON.stringify(t)).join(", ")}]`);
  }
  if (skill.inputModes && skill.inputModes.length > 0) {
    fm.push(`input_modes: [${skill.inputModes.map((t) => JSON.stringify(t)).join(", ")}]`);
  }
  if (skill.outputModes && skill.outputModes.length > 0) {
    fm.push(`output_modes: [${skill.outputModes.map((t) => JSON.stringify(t)).join(", ")}]`);
  }
  if (skill.mcpServers && skill.mcpServers.length > 0) {
    fm.push(`mcp_servers: [${skill.mcpServers.map((t) => JSON.stringify(t)).join(", ")}]`);
  }
  if (skill.providers && skill.providers.length > 0) {
    fm.push(`providers: [${skill.providers.map((t) => JSON.stringify(t)).join(", ")}]`);
  }
  if (skill.models && skill.models.length > 0) {
    fm.push(`models: [${skill.models.map((t) => JSON.stringify(t)).join(", ")}]`);
  }
  if (skill.compatibility) {
    renderCompatibility(skill.compatibility, fm);
  }
  if (skill.outputs && skill.outputs.length > 0) {
    fm.push(`outputs: [${skill.outputs.map((t) => JSON.stringify(t)).join(", ")}]`);
  }
  if (skill.effort) fm.push(`effort: ${skill.effort}`);
  if (skill.disableModelInvocation !== undefined) {
    fm.push(`disable-model-invocation: ${skill.disableModelInvocation ? "true" : "false"}`);
  }
  if (skill.userInvocable !== undefined) {
    fm.push(`user-invocable: ${skill.userInvocable ? "true" : "false"}`);
  }
  if (skill.agent) fm.push(`agent: ${skill.agent}`);
  if (skill.paths) renderPathPolicy(skill.paths, fm);
  if (skill.shell) renderShellPolicy(skill.shell, fm);
  if (skill.hooks) renderHooksPolicy(skill.hooks, fm);
  fm.push("---", "");
  return `${fm.join("\n")}\n${skill.body}\n`;
}

function renderPathPolicy(paths: SkillPathPolicy, fm: string[]): void {
  const rows: string[] = [];
  if (paths.read && paths.read.length > 0) {
    rows.push(`  read: [${paths.read.map((path) => JSON.stringify(path)).join(", ")}]`);
  }
  if (paths.write && paths.write.length > 0) {
    rows.push(`  write: [${paths.write.map((path) => JSON.stringify(path)).join(", ")}]`);
  }
  if (rows.length > 0) fm.push("paths:", ...rows);
}

function renderShellPolicy(shell: SkillShellPolicy, fm: string[]): void {
  const rows: string[] = [];
  if (shell.allow && shell.allow.length > 0) {
    rows.push(`  allow: [${shell.allow.map((cmd) => JSON.stringify(cmd)).join(", ")}]`);
  }
  if (shell.deny && shell.deny.length > 0) {
    rows.push(`  deny: [${shell.deny.map((cmd) => JSON.stringify(cmd)).join(", ")}]`);
  }
  if (rows.length > 0) fm.push("shell:", ...rows);
}

function renderHooksPolicy(hooks: SkillHooksPolicy, fm: string[]): void {
  if (hooks.once && hooks.once.length > 0) {
    fm.push("hooks:", `  once: [${hooks.once.map((hook) => JSON.stringify(hook)).join(", ")}]`);
  }
}

function renderCompatibility(compatibility: SkillCompatibility, fm: string[]): void {
  const rows: readonly [string, readonly string[] | undefined][] = [
    ["providers", compatibility.providers],
    ["models", compatibility.models],
    ["tools", compatibility.tools],
    ["mcp_servers", compatibility.mcpServers],
    ["input_modes", compatibility.inputModes],
    ["output_modes", compatibility.outputModes],
    ["surfaces", compatibility.surfaces],
    ["runtimes", compatibility.runtimes],
  ];
  const present = rows.filter(([, value]) => value !== undefined && value.length > 0);
  if (present.length === 0) return;
  fm.push("compatibility:");
  for (const [key, value] of present) {
    fm.push(`  ${key}: [${value!.map((t) => JSON.stringify(t)).join(", ")}]`);
  }
}
