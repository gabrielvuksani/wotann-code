/**
 * Prompt corpus index — pointers to publicly-catalogued AI-tool system
 * prompts for use as reference material during prompt authoring.
 *
 * WHAT
 *   A read-only INDEX of source URLs and short descriptors for ~28
 *   AI tools whose system prompts have been published in the
 *   `x1xhlol/system-prompts-and-models-of-ai-tools` corpus
 *   (https://github.com/x1xhlol/system-prompts-and-models-of-ai-tools).
 *
 * IMPORTANT — THIS MODULE DOES NOT VENDOR PROMPT TEXT
 *   We DO NOT copy prompt content into this repository. Doing so would
 *   raise licensing questions (each tool's prompt has its own implicit
 *   terms; the upstream corpus collects them under the AGPL-3.0
 *   license but redistributing inside an MIT project introduces
 *   ambiguity). Instead, we ship URLs + 1-line descriptors so the
 *   prompt-engineer skill can RECOMMEND a source for the user (and
 *   user / agent / Context7 fetches it on demand).
 *
 * WHY
 *   The `prompt-master` skill, the `system-prompt` engine, and the
 *   `prompt-engineer` agent all benefit from a vetted index of
 *   "what good system prompts look like in the wild" without us
 *   having to host the text. Acts as a canonical pointer table.
 *
 * QUALITY BARS
 *   QB #6  honest stub vs. silent success — every entry is a pointer,
 *          not a fake fetch; the contract makes the licensing limit
 *          explicit.
 *   QB #7  zero module-level mutation — the corpus is a frozen
 *          readonly array. Lookup helpers are pure.
 */

// ── Types ─────────────────────────────────────────────────

export type PromptCorpusCategory =
  | "ide-coding"
  | "agent"
  | "cli"
  | "terminal"
  | "image"
  | "model"
  | "browser"
  | "web";

export interface PromptCorpusEntry {
  /** Stable identifier — kebab-case, unique across the corpus. */
  readonly id: string;
  /** Human-readable name of the tool. */
  readonly tool: string;
  /** Bucket grouping for filtering. */
  readonly category: PromptCorpusCategory;
  /** Vendor / publisher of the tool. */
  readonly vendor: string;
  /** 1-line description of the prompt's notable design choice. */
  readonly note: string;
  /** Path within the upstream corpus, relative to the repo root. */
  readonly path: string;
}

// ── Corpus ────────────────────────────────────────────────

const UPSTREAM_REPO_URL = "https://github.com/x1xhlol/system-prompts-and-models-of-ai-tools";

/**
 * Compact pipe-separated representation: id|tool|category|vendor|note|path.
 * Parsed at module load into typed objects. Keeps the file under our LOC
 * budget while letting the `note` field stay human-editable.
 */
const VALID_CATS: readonly PromptCorpusCategory[] = [
  "ide-coding",
  "agent",
  "cli",
  "terminal",
  "image",
  "model",
  "browser",
  "web",
];

const RAW_LINES: readonly string[] = [
  "claude-code|Claude Code|cli|Anthropic|Tool-call discipline + verification before completion.|Claude Code/",
  "cursor|Cursor|ide-coding|Anysphere|Inline-edit and chat prompts; strong IDE-state stitching.|Cursor Prompts/",
  "windsurf|Windsurf|ide-coding|Codeium|Cascade agent loop; explicit checkpoint-and-rewind language.|Windsurf/",
  "cline|Cline|ide-coding|Cline|VS Code agent; strict plan/act mode separation.|Cline/",
  "v0|v0|web|Vercel|Component-generation focus; React/Next bias hard-coded.|v0 Prompts and Tools/",
  "lovable|Lovable|web|Lovable|Full-app generation; Tailwind + shadcn defaults.|Lovable/",
  "bolt|Bolt|web|StackBlitz|WebContainer-targeted; constrained to browser-runnable stacks.|Bolt/",
  "replit-agent|Replit Agent|web|Replit|Sandbox-shell + project-template pattern.|Replit/",
  "devin|Devin|agent|Cognition|Long-horizon planning; explicit reflection checkpoints.|Devin/",
  "openai-codex-cli|OpenAI Codex CLI|cli|OpenAI|Coding CLI; minimal harness, model-driven control flow.|Codex CLI/",
  "github-copilot|GitHub Copilot|ide-coding|GitHub|Inline-completion + chat dual personas in one prompt.|Copilot/",
  "github-spark|GitHub Spark|web|GitHub|Single-file-app generation; whole-HTML emission.|Spark/",
  "perplexity|Perplexity|browser|Perplexity|Citation-required answer; strong search-grounding rules.|Perplexity/",
  "manus|Manus|agent|Manus|File-based planning loop (task_plan.md / progress.md).|Manus Agent Tools/",
  "leap-new|Leap New|web|Leap|Drag-and-drop UI generation prompt.|LeapNew/",
  "junie|Junie|ide-coding|JetBrains|JetBrains in-IDE agent; incremental refactor steps.|Junie/",
  "trae|Trae|ide-coding|ByteDance|Agent IDE; multi-file edit ordering rules.|Trae/",
  "warp|Warp|terminal|Warp|Terminal-native; command suggestion + explanation pattern.|Warp.dev/",
  "augment-code|Augment Code|ide-coding|Augment|Repo-aware retrieval; symbol-graph hints in context.|Augment Code/",
  "kiro|Kiro|ide-coding|AWS|Spec-driven development prompt; strong stage gating.|Kiro/",
  "qoder|Qoder|ide-coding|Qoder|Repo-aware coding agent; structured plan/edit/review phases.|Qoder/",
  "same-dev|Same.dev|web|Same|Pixel-perfect website cloning prompt.|Same.dev/",
  "z-ai-code|Z.ai Code|ide-coding|Z.ai|Coding agent with retrieval-heavy preamble.|Z.ai Code/",
  "openai-vscode-agent|VSCode Agent|ide-coding|Microsoft|First-party VS Code agent; lightweight delegation prompt.|VSCode Agent/",
  "qwen-code|Qwen Code|ide-coding|Alibaba|Open-weight coding agent; ReAct-style step trace.|Qwen Code/",
  "xcode|Xcode|ide-coding|Apple|Predictive code intelligence prompt; Swift-bias defaults.|Xcode/",
  "orchids|Orchids|web|Orchids|Landing-page generation; conversion-copy bias.|Orchids.app/",
  "notion|Notion AI|web|Notion|In-doc assistant; tone & format-matching rules.|NotionAI/",
  "dia|Dia Browser|browser|The Browser Company|Browser-native AI; tab-context grounding.|dia/",
];

function parseLine(line: string): PromptCorpusEntry {
  const parts = line.split("|");
  if (parts.length !== 6) {
    throw new Error(`prompt-corpus: bad raw line: ${line}`);
  }
  const [id, tool, cat, vendor, note, path] = parts;
  if (!VALID_CATS.includes(cat as PromptCorpusCategory)) {
    throw new Error(`prompt-corpus: unknown category "${cat}" in ${line}`);
  }
  return {
    id: id ?? "",
    tool: tool ?? "",
    category: cat as PromptCorpusCategory,
    vendor: vendor ?? "",
    note: note ?? "",
    path: path ?? "",
  };
}

const CORPUS: readonly PromptCorpusEntry[] = Object.freeze(RAW_LINES.map(parseLine));

// ── Lookup helpers (pure) ─────────────────────────────────

export function getCorpus(): readonly PromptCorpusEntry[] {
  return CORPUS;
}

export function getEntryById(id: string): PromptCorpusEntry | undefined {
  return CORPUS.find((e) => e.id === id);
}

export function listByCategory(category: PromptCorpusCategory): readonly PromptCorpusEntry[] {
  return CORPUS.filter((e) => e.category === category);
}

export function listByVendor(vendor: string): readonly PromptCorpusEntry[] {
  const lo = vendor.toLowerCase();
  return CORPUS.filter((e) => e.vendor.toLowerCase() === lo);
}

/** Build a stable URL pointing at the upstream tree path for the entry. */
export function entryUrl(entry: PromptCorpusEntry): string {
  const encoded = entry.path
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `${UPSTREAM_REPO_URL}/tree/main/${encoded}`;
}

/** Stable upstream-corpus URL for general reference. */
export function upstreamUrl(): string {
  return UPSTREAM_REPO_URL;
}

/** Total entries — handy for quick smoke tests. */
export function corpusSize(): number {
  return CORPUS.length;
}
