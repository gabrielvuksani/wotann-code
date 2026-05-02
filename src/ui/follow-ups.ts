/**
 * follow-ups — tool-call-aware contextual chip generator (ruflo port).
 *
 * After an assistant turn that emitted tool_calls, ruflo's TUI surfaces
 * 2-4 contextual "next-step" chips so the user can continue with a
 * one-tap follow-up (e.g. after Read(README.md): "Summarize", "Find
 * related files", "Explain section X").
 *
 * This module ships the LOGIC ONLY. UI binding (TUI button row, Desktop
 * inline chips, iOS quick-action sheet) is a follow-up PR — keeping
 * the function pure + dependency-free lets each surface render however
 * it likes without coupling.
 *
 * Contract:
 *   - `followUpsForTool(toolName, args, result)` returns ≤4 short
 *     (≤32 char), action-shaped strings.
 *   - Pure: same inputs → same outputs.
 *   - Unknown tools fall through to a generic set so we never emit
 *     zero chips on a recognized turn.
 */

// ── Public types ─────────────────────────────────────────

export const MAX_CHIPS = 4 as const;
export const MAX_CHIP_LENGTH = 32 as const;

export type ToolResultValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly ToolResultValue[]
  | { readonly [key: string]: ToolResultValue };

export interface FollowUpInput {
  readonly toolName: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly result: ToolResultValue;
}

// ── Helpers ───────────────────────────────────────────────

function trim(label: string): string {
  if (label.length <= MAX_CHIP_LENGTH) return label;
  const cut = label.slice(0, MAX_CHIP_LENGTH - 1);
  const space = cut.lastIndexOf(" ");
  if (space > MAX_CHIP_LENGTH * 0.6) return `${cut.slice(0, space)}…`;
  return `${cut}…`;
}

function finalize(chips: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of chips) {
    const label = trim(raw.trim());
    if (label.length === 0) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label);
    if (out.length >= MAX_CHIPS) break;
  }
  return out;
}

function readArg(args: Readonly<Record<string, unknown>>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(args, key) ? args[key] : undefined;
}

function asString(x: unknown): string | undefined {
  return typeof x === "string" && x.length > 0 ? x : undefined;
}

function shortName(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return idx >= 0 ? filePath.slice(idx + 1) : filePath;
}

// ── Per-tool generators ─────────────────────────────────

type Generator = (input: FollowUpInput) => readonly string[];

const READ_GEN: Generator = ({ args, result }) => {
  const file = asString(readArg(args, "file_path")) ?? asString(readArg(args, "path"));
  const display = file ? shortName(file) : undefined;
  const isLarge = typeof result === "string" && result.length > 4_000;
  return [
    display ? `Summarize ${display}` : "Summarize this file",
    display ? `Find related to ${display}` : "Find related files",
    isLarge ? "Show only the top section" : "Show key snippets",
    "Explain a section",
  ];
};

const WRITE_GEN: Generator = ({ args }) => {
  const file = asString(readArg(args, "file_path"));
  const display = file ? shortName(file) : undefined;
  return [
    display ? `Test ${display}` : "Add tests",
    display ? `Review ${display}` : "Review this change",
    "Run the build",
    "Commit the change",
  ];
};

const EDIT_GEN: Generator = ({ args }) => {
  const file = asString(readArg(args, "file_path"));
  const display = file ? shortName(file) : undefined;
  return [
    display ? `Run tests for ${display}` : "Run tests",
    "Re-read after edit",
    "Show the diff",
    "Revert this edit",
  ];
};

const BASH_GEN: Generator = ({ args, result }) => {
  const cmd = asString(readArg(args, "command")) ?? "";
  const exit =
    typeof result === "object" && result !== null && "exitCode" in result
      ? (result as { exitCode?: unknown }).exitCode
      : undefined;
  const failed = typeof exit === "number" && exit !== 0;
  const isTest = /\b(test|vitest|jest|pytest|cargo test|go test)\b/.test(cmd);
  const isBuild = /\b(build|tsc|cargo build|go build|webpack|rollup|esbuild)\b/.test(cmd);
  const isLint = /\b(lint|eslint|prettier|clippy|flake8|ruff)\b/.test(cmd);
  const out: string[] = [];
  if (failed) out.push("Show the error");
  if (isTest) {
    out.push("Re-run failing tests", "Run with verbose output");
  } else if (isBuild) {
    out.push("Show build errors", "Re-run after fixing");
  } else if (isLint) {
    out.push("Apply auto-fix", "Re-run lint");
  } else {
    out.push("Re-run the command", "Explain the output");
  }
  out.push("Show the working directory");
  return out;
};

const GREP_GEN: Generator = ({ args }) => {
  const pattern = asString(readArg(args, "pattern")) ?? "the term";
  const display = pattern.length > 14 ? `${pattern.slice(0, 13)}…` : pattern;
  return [
    "Open the first match",
    `Show all matches for ${display}`,
    "Refine the pattern",
    "Search a different folder",
  ];
};

const GLOB_GEN: Generator = ({ args }) => {
  const pattern = asString(readArg(args, "pattern")) ?? "matched files";
  return ["Read the first file", `Filter ${pattern}`, "Open all in editor", "Show file sizes"];
};

const SEARCH_GEN: Generator = () => [
  "Open the top result",
  "Show all results",
  "Refine the query",
  "Search again with synonyms",
];

const WEB_RESEARCH_GEN: Generator = () => [
  "Open the source",
  "Cite this in the answer",
  "Cross-check with another source",
  "Save to memory",
];

const GITHUB_GEN: Generator = ({ args, toolName }) => {
  const isPr = /pull|review/i.test(toolName);
  const isIssue = /issue/i.test(toolName);
  const num = readArg(args, "number") ?? readArg(args, "pull_number");
  const ref =
    typeof num === "number" || (typeof num === "string" && num.length > 0) ? `#${String(num)}` : "";
  if (isPr) {
    return [
      `Review ${ref || "the PR"}`.trim(),
      "Run the checks locally",
      "Approve and merge",
      "Request changes",
    ];
  }
  if (isIssue) {
    return [
      `Comment on ${ref || "issue"}`.trim(),
      "Open a fix branch",
      "Search related issues",
      "Close the issue",
    ];
  }
  return ["Open in browser", "Save link to memory", "Search related", "Cite this source"];
};

const MCP_GEN: Generator = ({ toolName }) => {
  const short = toolName.includes("__") ? toolName.split("__").slice(-1)[0]! : toolName;
  return [`Run ${short} again`, "Show the response", "Use a different tool", "Explain the result"];
};

const GENERIC_GEN: Generator = () => [
  "Show the result",
  "Run again",
  "Explain what happened",
  "Pick a different approach",
];

// ── Registry ──────────────────────────────────────────────

const BUILTIN_REGISTRY: ReadonlyMap<string, Generator> = new Map<string, Generator>([
  ["Read", READ_GEN],
  ["Write", WRITE_GEN],
  ["Edit", EDIT_GEN],
  ["Bash", BASH_GEN],
  ["Grep", GREP_GEN],
  ["Glob", GLOB_GEN],
  ["WebSearch", WEB_RESEARCH_GEN],
  ["WebFetch", WEB_RESEARCH_GEN],
  ["search", SEARCH_GEN],
  ["web_research", WEB_RESEARCH_GEN],
]);

const customRegistry = new Map<string, Generator>();

export function registerGenerator(toolName: string, generator: Generator): void {
  customRegistry.set(toolName, generator);
}

export function unregisterGenerator(toolName: string): boolean {
  return customRegistry.delete(toolName);
}

function pickGenerator(toolName: string): Generator {
  const custom = customRegistry.get(toolName);
  if (custom) return custom;
  const builtin = BUILTIN_REGISTRY.get(toolName);
  if (builtin) return builtin;
  if (/^mcp__plugin_github|github_/.test(toolName) || /github/i.test(toolName)) {
    return GITHUB_GEN;
  }
  if (toolName.startsWith("mcp__")) return MCP_GEN;
  return GENERIC_GEN;
}

// ── Public API ────────────────────────────────────────────

export function followUpsForTool(
  toolName: string,
  args: Readonly<Record<string, unknown>>,
  result: ToolResultValue,
): readonly string[] {
  if (typeof toolName !== "string" || toolName.length === 0) return [];
  const generator = pickGenerator(toolName);
  return finalize(generator({ toolName, args, result }));
}

export function followUpsFromInput(input: FollowUpInput): readonly string[] {
  return followUpsForTool(input.toolName, input.args, input.result);
}

/** Test-only — dump the registry of custom + builtin tool names. */
export function _registeredToolsForTesting(): readonly string[] {
  return [...customRegistry.keys(), ...BUILTIN_REGISTRY.keys()];
}
