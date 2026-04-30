/**
 * Prioritized compaction snapshot — context-mode-inspired session resume.
 *
 * Round 9 — port of context-mode's `precompact.mjs` + `sessionstart.mjs`
 * pattern. Distinct from the existing `PreCompactWALFlush` (which dumps
 * the last 8KB of raw content): this builds a *prioritized*, bounded XML
 * resume snapshot that survives compaction with predictable structure.
 *
 * **Why this exists alongside the existing recovery hook**: the WAL flush
 * captures the raw tail of the conversation but doesn't know what's
 * load-bearing. After compact, the model sees 8KB of "stuff" with no
 * structure. The Snapshot pattern instead captures:
 *   P1 — role (one line of intent)
 *   P2 — last 5 decisions (what we agreed to do)
 *   P3 — last 10 active skills/files (what we touched)
 *   P4 — current task / open question
 *
 * Each priority gets a budget; lower priorities get squeezed first when
 * the total exceeds 500 tokens (~2KB). The XML structure means the model
 * can immediately distinguish "here's the role" from "here's the file
 * list" instead of parsing a free-form blob.
 *
 * **Storage**: snapshot lives at
 * `~/.wotann/sessions/{sessionId}.snapshot.xml` — atomic write before
 * compact, atomic read on SessionStart, prepended via
 * `HookResult.contextPrefix` (the existing channel from Quality Bar
 * Session 2). Cleared on successful read so a session that isn't
 * compacted doesn't accumulate stale snapshots.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../utils/atomic-io.js";
import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";
import { unlinkSync } from "node:fs";

// ── Types ──────────────────────────────────────────────────

export interface SnapshotInputs {
  /** Session ID (used as the snapshot filename slug). */
  readonly sessionId: string;
  /** One-line description of the user's intent for this session. */
  readonly role?: string;
  /** Last decisions from the conversation, newest first. */
  readonly decisions?: readonly string[];
  /** Recently used skills / tools, in invocation order. */
  readonly recentSkills?: readonly string[];
  /** Recently touched files, in access order. */
  readonly activeFiles?: readonly string[];
  /** Current open question or in-progress task. */
  readonly currentTask?: string;
}

export interface SnapshotResult {
  /** Path the snapshot was written to (or read from). */
  readonly path: string;
  /** Total chars in the rendered snapshot. */
  readonly chars: number;
  /** Whether any priority block was truncated by the budget. */
  readonly truncated: boolean;
}

// ── Budget constants ────────────────────────────────────────

const TOTAL_BUDGET_CHARS = 2048; // ~500 tokens — fits easily into a system-reminder.
const PRIORITY_BUDGETS = {
  role: 200,
  decisions: 800, // 5 × 160 chars each is the target
  skills: 200,
  files: 400,
  task: 400,
} as const;

const SNAPSHOTS_DIR = "sessions";

function snapshotPath(sessionId: string): string {
  // Constrain the sessionId so untrusted IDs can't traverse out of
  // the sessions directory. Mirrors PreCompactWALFlush's safety.
  const safe = sessionId.replace(/[^a-zA-Z0-9_-]/g, "_") || "unknown";
  return join(resolveWotannHomeSubdir(SNAPSHOTS_DIR), `${safe}.snapshot.xml`);
}

// ── Render ──────────────────────────────────────────────────

function clipToBudget(content: string, budget: number): { text: string; truncated: boolean } {
  if (content.length <= budget) return { text: content, truncated: false };
  // Truncate at a word boundary so the model isn't fed a half-word.
  const sliced = content.slice(0, budget);
  const lastSpace = sliced.lastIndexOf(" ");
  if (lastSpace > budget * 0.7) {
    return { text: sliced.slice(0, lastSpace) + "…", truncated: true };
  }
  return { text: sliced + "…", truncated: true };
}

function renderList(
  items: readonly string[],
  max: number,
  budget: number,
): {
  text: string;
  truncated: boolean;
} {
  const slice = items.slice(0, max);
  if (slice.length === 0) return { text: "", truncated: false };
  const joined = slice.map((s) => `  - ${s}`).join("\n");
  const clipped = clipToBudget(joined, budget);
  // The list is also truncated if we dropped any items past `max`.
  const droppedItems = items.length > max;
  return { text: clipped.text, truncated: clipped.truncated || droppedItems };
}

/**
 * Build the prioritized XML snapshot. Pure renderer — easy to unit
 * test. Empty inputs → empty snapshot (no `<snapshot>…</snapshot>`
 * envelope) so the consumer can detect "nothing useful" without
 * regex-matching XML.
 */
export function renderSnapshot(inputs: SnapshotInputs): { xml: string; truncated: boolean } {
  const blocks: string[] = [];
  let truncated = false;

  if (inputs.role) {
    const clipped = clipToBudget(inputs.role.trim(), PRIORITY_BUDGETS.role);
    if (clipped.text) {
      blocks.push(`  <role>${escapeXml(clipped.text)}</role>`);
      truncated = truncated || clipped.truncated;
    }
  }

  const decisions = inputs.decisions ?? [];
  if (decisions.length > 0) {
    const rendered = renderList(decisions, 5, PRIORITY_BUDGETS.decisions);
    if (rendered.text) {
      blocks.push(`  <decisions>\n${escapeXml(rendered.text)}\n  </decisions>`);
      truncated = truncated || rendered.truncated;
    }
  }

  const skills = inputs.recentSkills ?? [];
  if (skills.length > 0) {
    const rendered = renderList(skills, 10, PRIORITY_BUDGETS.skills);
    if (rendered.text) {
      blocks.push(`  <skills>\n${escapeXml(rendered.text)}\n  </skills>`);
      truncated = truncated || rendered.truncated;
    }
  }

  const files = inputs.activeFiles ?? [];
  if (files.length > 0) {
    const rendered = renderList(files, 10, PRIORITY_BUDGETS.files);
    if (rendered.text) {
      blocks.push(`  <files>\n${escapeXml(rendered.text)}\n  </files>`);
      truncated = truncated || rendered.truncated;
    }
  }

  if (inputs.currentTask) {
    const clipped = clipToBudget(inputs.currentTask.trim(), PRIORITY_BUDGETS.task);
    if (clipped.text) {
      blocks.push(`  <task>${escapeXml(clipped.text)}</task>`);
      truncated = truncated || clipped.truncated;
    }
  }

  if (blocks.length === 0) {
    return { xml: "", truncated: false };
  }

  // Defensively bound the entire envelope so a pathological input
  // (e.g. a 100KB role) doesn't blow past the total budget.
  let xml = `<snapshot session="${escapeXml(inputs.sessionId)}">\n${blocks.join("\n")}\n</snapshot>`;
  if (xml.length > TOTAL_BUDGET_CHARS) {
    xml = xml.slice(0, TOTAL_BUDGET_CHARS - 64) + "\n…\n</snapshot>";
    truncated = true;
  }
  return { xml, truncated };
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// ── Persistence ─────────────────────────────────────────────

/**
 * Persist the snapshot to disk (atomic write). Caller is the
 * PreCompact hook handler. Returns the result so the hook can
 * report bytes written + truncation.
 */
export function writeSnapshot(inputs: SnapshotInputs): SnapshotResult | null {
  const { xml, truncated } = renderSnapshot(inputs);
  if (xml.length === 0) return null;
  const path = snapshotPath(inputs.sessionId);
  writeFileAtomic(path, xml, { encoding: "utf-8" });
  return { path, chars: xml.length, truncated };
}

/**
 * Read + consume the snapshot for a session. "Consume" = read then
 * delete: the snapshot was for the next session start, and a stale
 * snapshot from a previous session would mislead. Returns null
 * when no snapshot exists.
 */
export function readAndConsumeSnapshot(sessionId: string): {
  readonly xml: string;
  readonly path: string;
} | null {
  const path = snapshotPath(sessionId);
  if (!existsSync(path)) return null;
  let xml: string;
  try {
    xml = readFileSync(path, "utf-8");
  } catch {
    return null;
  }
  try {
    unlinkSync(path);
  } catch {
    /* best effort */
  }
  return { xml, path };
}
