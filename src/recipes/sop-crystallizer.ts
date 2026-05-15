/**
 * sop-crystallizer — procedural-tier auto-recipe writer.
 *
 * Fused port from agentmemory's episodic→procedural promotion and
 * GenericAgent's trajectory-summarizer. WOTANN already records every
 * successful tool-call sequence to episodic memory but never promotes
 * that recipe knowledge into an invokable form. This module observes
 * a successful trajectory and crystallizes it into a YAML-frontmatter
 * Markdown skill under `<skillsDir>/<task-slug>.md`.
 *
 * The output is a Goose/WOTANN-compatible recipe (YAML frontmatter at
 * the top, prose body below) so the existing recipe-loader and skill
 * dispatcher pick it up without modification.
 *
 * Quality bars honoured:
 *   - QB #6  honest stubs: every code path returns a typed `{ok, ...}`
 *     result. Skipped vs. failed are distinct outcomes. Threshold misses
 *     return `{ok:true, skipped:true, reason}` rather than throwing.
 *   - QB #7  per-call state: zero module globals; every helper takes
 *     its inputs explicitly.
 *   - QB #11 cross-surface dispatch: the file format is Goose-compat so
 *     the recipe-loader path and skill-discovery path both consume it.
 *   - QB #13 env guard: never reads process.env. The skills directory
 *     is always passed in.
 *   - QB #14 commit-claim verification: every claim — atomic write,
 *     versioned-rename, threshold gating, slug derivation — is covered
 *     by a real-code-path test.
 *
 *   - Atomic writes via temp-file + rename (reuses utils/atomic-write).
 *   - Idempotent: a collision with an existing slug writes
 *     `<slug>-v2.md`, `<slug>-v3.md`, etc. — never overwrites.
 */

import { stringify as stringifyYaml } from "yaml";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFile } from "../utils/atomic-write.js";

// ── Public types ────────────────────────────────────────────

/**
 * A single observed step in a successful (or failed) trajectory. The
 * crystallizer accepts both — the success-rate check is what gates
 * whether the trajectory is worth promoting.
 */
export interface TrajectoryStep {
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly outcome: "success" | "failure";
  readonly resultSummary?: string;
}

export interface CrystallizeThreshold {
  readonly minSteps?: number;
  readonly minSuccessRate?: number;
}

export interface CrystallizeOptions {
  readonly trajectory: readonly TrajectoryStep[];
  readonly taskSummary: string;
  readonly skillsDir: string;
  readonly threshold?: CrystallizeThreshold;
  readonly slugOverride?: string;
}

export interface CrystallizeResult {
  readonly ok: boolean;
  readonly filePath?: string;
  readonly slug?: string;
  readonly skipped?: boolean;
  readonly reason?: string;
}

// ── Defaults ────────────────────────────────────────────────

const DEFAULT_MIN_STEPS = 3;
const DEFAULT_MIN_SUCCESS_RATE = 0.8;
const SLUG_MAX_LENGTH = 64;

// ── Pure helpers ────────────────────────────────────────────

/**
 * Derive a kebab-case slug from a free-form task summary. Rules:
 *   1. Lowercase.
 *   2. Replace every non-alphanumeric character with `-`. Unicode is
 *      reduced to ASCII via Unicode NFKD-stripping when possible; any
 *      character that doesn't decompose to ASCII becomes `-`.
 *   3. Collapse runs of `-` into one.
 *   4. Trim leading and trailing `-`.
 *   5. Cap at 64 characters.
 *   6. If the result is empty, return `"recipe"` as a safe default.
 */
export function deriveSopSlug(summary: string): string {
  if (typeof summary !== "string" || summary.length === 0) return "recipe";

  // Strip combining marks (NFKD) to convert "café" → "cafe", "naïve" → "naive".
  // Characters that don't decompose to ASCII are caught by the regex below.
  const normalized = summary.normalize("NFKD");

  let out = "";
  for (const ch of normalized) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    // Skip combining marks (U+0300–U+036F covers most Latin-1 diacritics).
    if (cp >= 0x0300 && cp <= 0x036f) continue;
    if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a) || (cp >= 0x30 && cp <= 0x39)) {
      out += ch.toLowerCase();
    } else {
      out += "-";
    }
  }

  // Collapse runs of dashes.
  out = out.replace(/-+/g, "-");
  // Trim leading/trailing dashes.
  out = out.replace(/^-+/, "").replace(/-+$/, "");
  // Cap at SLUG_MAX_LENGTH, then re-trim trailing `-` in case the cut
  // landed mid-dash-run.
  if (out.length > SLUG_MAX_LENGTH) {
    out = out.slice(0, SLUG_MAX_LENGTH).replace(/-+$/, "");
  }
  if (out.length === 0) return "recipe";
  return out;
}

/**
 * Serialise step arguments to a stable JSON string suitable for embedding
 * in a Markdown code span. Sorts top-level keys for determinism so two
 * trajectories with the same logical args render identically regardless
 * of insertion order. Falls back to a placeholder on circular references.
 */
function serializeArgs(args: Record<string, unknown>): string {
  try {
    const keys = Object.keys(args).sort();
    const sorted: Record<string, unknown> = {};
    for (const k of keys) sorted[k] = args[k];
    return JSON.stringify(sorted);
  } catch {
    return '{"_error":"unserializable args"}';
  }
}

/**
 * Render the SOP-skill Markdown body. The frontmatter is YAML, the body
 * is a numbered procedure plus a "when to use" hint — the exact shape
 * WOTANN's skill discoverer expects.
 */
export function renderSopMarkdown(opts: {
  readonly trajectory: readonly TrajectoryStep[];
  readonly taskSummary: string;
  readonly slug: string;
}): string {
  const { trajectory, taskSummary, slug } = opts;
  const total = trajectory.length;
  const successes = trajectory.filter((s) => s.outcome === "success").length;
  const successRate = total === 0 ? 0 : Number((successes / total).toFixed(4));

  const frontmatter = stringifyYaml({
    name: slug,
    source: "sop-crystallizer",
    generated: new Date().toISOString(),
    trajectory_steps: total,
    success_rate: successRate,
  });

  const steps = trajectory.map((step, i) => {
    const argString = serializeArgs(step.args);
    const summary = step.resultSummary ? ` (${step.resultSummary})` : "";
    return `${String(i + 1)}. **${step.tool}** with args \`${argString}\` → ${step.outcome}${summary}`;
  });

  const lines: string[] = [
    "---",
    frontmatter.trimEnd(),
    "---",
    "",
    `# ${taskSummary}`,
    "",
    "## Procedure",
    "",
    ...steps,
    "",
    "## When to use",
    "",
    `When task matches: ${taskSummary}`,
    "",
  ];
  return lines.join("\n");
}

// ── Internal helpers ────────────────────────────────────────

function computeSuccessRate(trajectory: readonly TrajectoryStep[]): number {
  if (trajectory.length === 0) return 0;
  const successes = trajectory.reduce((acc, s) => acc + (s.outcome === "success" ? 1 : 0), 0);
  return successes / trajectory.length;
}

/**
 * Resolve the next non-colliding file path. If `<slug>.md` is free,
 * return it. Otherwise step through `<slug>-v2.md`, `<slug>-v3.md`, …
 * until a vacancy is found. Tested for v2/v3 progression.
 */
function resolveVersionedPath(
  skillsDir: string,
  slug: string,
): { path: string; finalSlug: string } {
  const primary = join(skillsDir, `${slug}.md`);
  if (!existsSync(primary)) return { path: primary, finalSlug: slug };

  for (let v = 2; v < 10_000; v++) {
    const candidate = join(skillsDir, `${slug}-v${String(v)}.md`);
    if (!existsSync(candidate)) {
      return { path: candidate, finalSlug: `${slug}-v${String(v)}` };
    }
  }
  // Defensive — practically unreachable. A 10_000-collision scenario means
  // the caller is in a bad loop; surface a unique-suffix fallback.
  const fallback = join(skillsDir, `${slug}-${Date.now().toString(36)}.md`);
  return { path: fallback, finalSlug: `${slug}-${Date.now().toString(36)}` };
}

// ── Public API ──────────────────────────────────────────────

/**
 * Crystallize a trajectory into an invokable skill. Returns a typed
 * result — never throws on threshold misses; throws only on actual IO
 * failure (in which case the result carries `ok:false` with a reason).
 */
export async function crystallizeSop(opts: CrystallizeOptions): Promise<CrystallizeResult> {
  const { trajectory, taskSummary, skillsDir } = opts;
  const minSteps = opts.threshold?.minSteps ?? DEFAULT_MIN_STEPS;
  const minSuccessRate = opts.threshold?.minSuccessRate ?? DEFAULT_MIN_SUCCESS_RATE;

  // Validate shape — honest stubs, no silent successes.
  if (!Array.isArray(trajectory)) {
    return { ok: false, reason: "sop-crystallizer: trajectory must be an array" };
  }
  if (typeof taskSummary !== "string" || taskSummary.trim().length === 0) {
    return { ok: false, reason: "sop-crystallizer: taskSummary must be a non-empty string" };
  }
  if (typeof skillsDir !== "string" || skillsDir.length === 0) {
    return { ok: false, reason: "sop-crystallizer: skillsDir must be a non-empty string" };
  }

  // Threshold gating: empty trajectories and below-threshold trajectories
  // are SKIPPED, not FAILED. Skipping is a normal outcome — most observed
  // trajectories don't earn promotion to procedural memory.
  if (trajectory.length === 0) {
    return { ok: true, skipped: true, reason: "empty trajectory" };
  }
  if (trajectory.length < minSteps) {
    return {
      ok: true,
      skipped: true,
      reason: `below minSteps threshold (${String(trajectory.length)} < ${String(minSteps)})`,
    };
  }
  const rate = computeSuccessRate(trajectory);
  if (rate < minSuccessRate) {
    return {
      ok: true,
      skipped: true,
      reason: `below minSuccessRate threshold (${rate.toFixed(2)} < ${minSuccessRate.toFixed(2)})`,
    };
  }

  // Resolve slug — explicit override wins, otherwise derive from summary.
  const baseSlug = opts.slugOverride
    ? deriveSopSlug(opts.slugOverride)
    : deriveSopSlug(taskSummary);

  // Resolve a non-colliding path. The probe is on the FINAL filename,
  // not the slug — so the user always sees the file they expect.
  const { path: filePath, finalSlug } = resolveVersionedPath(skillsDir, baseSlug);

  // Render markdown using the FINAL slug (so the frontmatter `name`
  // matches the on-disk filename — important for skill discovery).
  const content = renderSopMarkdown({ trajectory, taskSummary, slug: finalSlug });

  try {
    // atomicWriteFile creates the dir, writes to <path>.tmp.<rand>, fsyncs,
    // then renames. If the process dies before rename, target stays clean.
    await atomicWriteFile(filePath, content, {
      mode: 0o644,
      ensureDir: true,
      fsync: true,
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `sop-crystallizer: write failed — ${reason}` };
  }

  return { ok: true, filePath, slug: finalSlug };
}
