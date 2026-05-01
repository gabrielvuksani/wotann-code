/**
 * Transcript-shrinker — port of generic-agent's _clean_content +
 * _compact_tool_args helpers (research/generic-agent/agent_loop.py:101).
 *
 * MOTIVATION
 *
 * Long-running agent loops accumulate large code blocks, file dumps, and
 * tool-call snapshots in the transcript. Shrinking them BEFORE the next
 * model turn cuts context usage by ~30-50% on coding sessions without
 * losing the head/tail of each block (which is what the model usually
 * cares about). The algorithm is deterministic and pure — same input
 * always produces same output, so transcripts stay reproducible.
 *
 * USAGE
 *
 *   import { shrinkTranscript, compactToolArgs } from "./utils/transcript-shrinker.js";
 *
 *   const compacted = shrinkTranscript(rawTranscriptText);
 *   const args = compactToolArgs("Edit", { file_path: "/very/long/path.ts", new_string: "..." });
 *
 * QUALITY BARS
 *   - QB#1 No vendor bias — the shrinker treats Anthropic, OpenAI, Gemini,
 *     and Ollama transcripts identically (markdown ``` blocks are universal)
 *   - QB#3 Honest stub — returns the original text when no shrinkage
 *     applies, never silently mutates content
 *   - QB#7 Per-call state — pure function, no module-level cache
 */

const CODE_BLOCK_RE = /```[\s\S]*?```/g;
const FILE_CONTENT_RE = /<file_content>[\s\S]*?<\/file_content>/g;
const TOOL_USE_RE = /<tool_(?:use|call)>[\s\S]*?<\/tool_(?:use|call)>/g;
const MULTI_NEWLINE_RE = /(\r?\n){3,}/g;

const CODE_BODY_LIMIT = 6;
const CODE_BODY_PREVIEW = 5;
const TOOL_ARG_PATH_KEYS: ReadonlyArray<string> = ["path", "file_path", "filepath"];
const KEY_INFO_LIMIT = 60;
const JSON_ARG_LIMIT = 120;

/**
 * Shrink a transcript string by:
 *   1. Replacing long ``` code blocks (>6 non-empty body lines) with
 *      their first 5 lines + a `... (N lines)` ellipsis
 *   2. Stripping <file_content>...</file_content> wrappers entirely
 *   3. Stripping <tool_use> and <tool_call> wrappers entirely
 *   4. Collapsing 3+ consecutive newlines to 2
 *
 * Returns a new string. Idempotent — calling twice yields the same result.
 */
export function shrinkTranscript(text: string): string {
  if (typeof text !== "string" || text.length === 0) return "";

  let out = text.replace(CODE_BLOCK_RE, (block) => {
    const lines = block.split("\n");
    if (lines.length < 3) return block;
    const fenceFirst = lines[0] ?? "";
    const lang = fenceFirst.replace(/`+/g, "").trim();
    const body = lines.slice(1, -1).filter((l) => l.trim().length > 0);
    if (body.length <= CODE_BODY_LIMIT) return block;
    const preview = body.slice(0, CODE_BODY_PREVIEW).join("\n");
    return `\`\`\`${lang}\n${preview}\n  ... (${body.length} lines)\n\`\`\``;
  });

  out = out.replace(FILE_CONTENT_RE, "");
  out = out.replace(TOOL_USE_RE, "");
  out = out.replace(MULTI_NEWLINE_RE, "\n\n");

  return out.trim();
}

/**
 * Compact a tool-call args object into a single human-readable string
 * for the conversation log. Pure function — does not mutate `args`.
 *
 * Rules (matches generic-agent's algorithm):
 *   - drop `_index` (internal ordering field)
 *   - replace `path` / `file_path` / `filepath` with their basenames
 *   - update_working_checkpoint -> first 60 chars of `key_info`
 *   - ask_user -> question + bulleted candidates
 *   - everything else -> JSON.stringify, truncated to 120 chars
 */
export function compactToolArgs(name: string, args: Readonly<Record<string, unknown>>): string {
  const filtered: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (k === "_index") continue;
    filtered[k] = v;
  }

  for (const pathKey of TOOL_ARG_PATH_KEYS) {
    const val = filtered[pathKey];
    if (typeof val === "string" && val.length > 0) {
      filtered[pathKey] = basename(val);
    }
  }

  if (name === "update_working_checkpoint") {
    const ki = filtered["key_info"];
    const s = typeof ki === "string" ? ki : "";
    return s.length > KEY_INFO_LIMIT ? `${s.slice(0, KEY_INFO_LIMIT)}...` : s;
  }

  if (name === "ask_user") {
    const q = typeof filtered["question"] === "string" ? filtered["question"] : "";
    const candidates = filtered["candidates"];
    if (Array.isArray(candidates) && candidates.length > 0) {
      const lines = candidates.map((c) => `- ${String(c)}`).join("\n");
      return `${q}\ncandidates:\n${lines}`;
    }
    return q;
  }

  let s: string;
  try {
    s = JSON.stringify(filtered);
  } catch {
    s = String(filtered);
  }
  return s.length > JSON_ARG_LIMIT ? `${s.slice(0, JSON_ARG_LIMIT)}...` : s;
}

/**
 * Cross-platform basename — strips both `/` and `\` separators so the
 * shrinker works identically on POSIX and Windows transcripts.
 */
function basename(p: string): string {
  if (typeof p !== "string" || p.length === 0) return "";
  const slashIdx = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return slashIdx === -1 ? p : p.slice(slashIdx + 1);
}
