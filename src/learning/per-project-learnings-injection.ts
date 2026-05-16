/**
 * Per-Project Learnings Injection — port of gstack's `/learn` skill pattern.
 *
 * gstack stores learnings as JSONL per project and auto-injects the top
 * 3 relevant entries into every skill invocation. WOTANN's
 * `cross-session.ts` already collects learnings session-by-session; this
 * module slices that store by project root and produces a compact
 * prompt fragment for injection.
 *
 * Two responsibilities:
 *   1. Storage layout: learnings keyed by *project root path*, persisted
 *      to `~/.wotann/learnings/<sha1(projectRoot)>.jsonl`. Append-only,
 *      one Learning per line. Survives session boundaries.
 *   2. Injection: build a short prompt fragment containing the top-N
 *      learnings ranked by `(frequency * confidence)`, scoped to a
 *      specific project root.
 *
 * Why JSONL instead of JSON: append-only writes don't require reading
 * the whole file first; multiple processes can append safely with O_APPEND
 * semantics. Reads must tolerate partial lines (last line truncated by a
 * crash mid-write).
 *
 * Quality bars:
 *   - QB#6: corrupt lines are dropped silently, never crash the load.
 *   - QB#7: per-instance state — the cache is on the injector instance,
 *     not module-global.
 *   - QB#19: the wire in cross-session.ts is a real call site, not a
 *     zombie instantiation.
 */

import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Learning } from "./cross-session.js";
import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";

// ── Types ─────────────────────────────────────────────────

export interface ProjectLearning extends Learning {
  /** Absolute path of the project root this learning belongs to. */
  readonly projectRoot: string;
}

export interface InjectionOptions {
  readonly topN?: number;
  readonly minConfidence?: number;
  /** Optional task keyword filter — only include learnings whose
   *  trigger or content mentions a keyword. */
  readonly taskKeywords?: readonly string[];
}

const DEFAULT_TOP_N = 3;
const DEFAULT_MIN_CONFIDENCE = 0.3;

// ── Path helpers ──────────────────────────────────────────

function learningsDir(): string {
  return resolveWotannHomeSubdir("learnings");
}

function projectFile(projectRoot: string): string {
  // sha1 is fine — this is a filename salt, not security. Avoids issues
  // with `/` and other reserved chars in paths.
  const hash = createHash("sha1").update(projectRoot).digest("hex");
  return join(learningsDir(), `${hash}.jsonl`);
}

// ── Storage ───────────────────────────────────────────────

/**
 * Append a learning to the project's JSONL store. Creates the directory
 * and file if needed. Each line is a single JSON object.
 */
export function recordProjectLearning(
  projectRoot: string,
  learning: Omit<ProjectLearning, "projectRoot">,
): ProjectLearning {
  mkdirSync(learningsDir(), { recursive: true });
  const path = projectFile(projectRoot);
  const full: ProjectLearning = { ...learning, projectRoot };
  appendFileSync(path, JSON.stringify(full) + "\n", { encoding: "utf-8" });
  return full;
}

/**
 * Load all learnings for a project. Tolerates partial last lines and
 * malformed entries (drops them silently).
 */
export function loadProjectLearnings(projectRoot: string): readonly ProjectLearning[] {
  const path = projectFile(projectRoot);
  if (!existsSync(path)) return [];
  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch {
    return [];
  }
  const out: ProjectLearning[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    try {
      const parsed = JSON.parse(trimmed) as Partial<ProjectLearning>;
      if (
        typeof parsed.id === "string" &&
        typeof parsed.type === "string" &&
        typeof parsed.content === "string" &&
        typeof parsed.frequency === "number" &&
        typeof parsed.confidence === "number" &&
        typeof parsed.projectRoot === "string"
      ) {
        out.push(parsed as ProjectLearning);
      }
    } catch {
      // Skip malformed lines — JSONL must tolerate crash-truncated tails.
    }
  }
  return out;
}

// ── Ranking ───────────────────────────────────────────────

function rank(
  learnings: readonly ProjectLearning[],
  options: InjectionOptions,
): readonly ProjectLearning[] {
  const minConfidence = options.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
  const topN = options.topN ?? DEFAULT_TOP_N;
  const keywords = (options.taskKeywords ?? []).map((k) => k.toLowerCase());

  return learnings
    .filter((l) => l.confidence >= minConfidence)
    .filter((l) => {
      if (keywords.length === 0) return true;
      const hay = `${l.trigger} ${l.content}`.toLowerCase();
      return keywords.some((kw) => hay.includes(kw));
    })
    .slice()
    .sort((a, b) => b.frequency * b.confidence - a.frequency * a.confidence)
    .slice(0, topN);
}

// ── Public API ────────────────────────────────────────────

/**
 * Build a compact prompt fragment containing the top-N learnings for a
 * project. Returns the empty string when there are no learnings to inject —
 * the caller can safely concatenate without checking.
 */
export function injectPerProjectLearnings(
  projectRoot: string,
  options: InjectionOptions = {},
): string {
  const all = loadProjectLearnings(projectRoot);
  const top = rank(all, options);
  if (top.length === 0) return "";

  const lines: string[] = ["## Learnings from this project (auto-injected)", ""];
  for (const l of top) {
    lines.push(
      `- [${l.type}] (seen ${l.frequency}x, ${(l.confidence * 100).toFixed(0)}% confident) ${l.content}`,
    );
  }
  return lines.join("\n");
}

/**
 * Helper used by the cross-session wire: convert an extracted Learning to
 * a ProjectLearning row and persist it. Returns the freshly-stored row.
 *
 * Why this helper exists: cross-session.extractLearnings() returns
 * `Learning` (no project context). Callers in a project-aware path call
 * this to convert + persist in one step.
 */
export function persistExtractedLearning(projectRoot: string, learning: Learning): ProjectLearning {
  // Generate a fresh id when caller passes a bare Learning without one
  // — keeps id space clean per-project.
  const id = learning.id.length > 0 ? learning.id : randomUUID();
  return recordProjectLearning(projectRoot, { ...learning, id });
}

/**
 * Test/internal helper — returns the absolute path of the JSONL file
 * for a given project root. Exposed so tests can clean up and so the
 * `wotann doctor` surface can show where data lives.
 */
export function projectLearningsPath(projectRoot: string): string {
  return projectFile(projectRoot);
}
