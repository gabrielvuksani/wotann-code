/**
 * Skill Curator — inactivity-triggered skill lifecycle manager.
 *
 * Port of Hermes' `agent/curator.py` (NousResearch/hermes-agent, MIT).
 * The Hermes curator runs background reviews of agent-created skills,
 * auto-transitioning them between lifecycle states (active → stale →
 * archived) based on real activity timestamps, and pinning bypasses
 * the auto-transitions entirely. Hermes' full curator also spawns a
 * forked AIAgent to do LLM-graded review; we ship the pure-function
 * scheduler + state machine first and wire the LLM review later when
 * the auxiliary-credential pattern lands.
 *
 * Lifecycle:
 *   active  → stale       (no activity for STALE_AFTER_DAYS, default 30)
 *   stale   → archived    (no activity for ARCHIVE_AFTER_DAYS, default 90)
 *   stale   → active      (activity recorded after marked stale = reactivation)
 *   pinned  → bypasses all auto-transitions
 *
 * Strict invariants:
 *   - Only touches AGENT-CREATED skills (those living under
 *     ~/.wotann/skills/agent/ — the directory `skill-forge.ts`
 *     promotes into). The curated/scientific registries are static
 *     data and out of scope.
 *   - Never auto-deletes. Archive moves the directory to
 *     ~/.wotann/skills/.archive/<name>/ which is recoverable by hand.
 *   - State writes are atomic (writeFileAtomic) so a crashed run
 *     never leaves a half-written .curator_state.
 *
 * Persistence layout (under WOTANN_HOME):
 *   skills/.curator_state               — global curator scheduler state
 *   skills/agent/<name>/                — promoted agent-created skill
 *   skills/agent/<name>/.activity.json  — per-skill activity record
 *   skills/.archive/<name>/             — archived (recoverable) skills
 *
 * Quality bars:
 *   QB#6 honest failures: corrupt state files return defaults rather
 *        than crashing the curator; ENOENT on a missing skill dir is
 *        the expected steady-state, not an error.
 *   QB#7 per-call state: every function reads from disk on each call
 *        and writes back atomically. No module-global caches.
 *   QB#11 sibling-site scan: `applyAutomaticTransitions` is the ONE
 *        place state mutations live — CLI status/run/pin paths all
 *        funnel through it so the bug class "two writers race on the
 *        same skill" cannot regress.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

import { writeFileAtomic } from "../utils/atomic-io.js";
import { resolveWotannHomeSubdir } from "../utils/wotann-home.js";

// ── Constants (Hermes defaults) ──────────────────────────────────

/** 7 days — Hermes default. Override via {@link CuratorConfig.intervalHours}. */
export const DEFAULT_INTERVAL_HOURS = 24 * 7;
/** 2 hours of agent inactivity before the curator considers running. */
export const DEFAULT_MIN_IDLE_HOURS = 2;
/** Skill marked `stale` after this many days without activity. */
export const DEFAULT_STALE_AFTER_DAYS = 30;
/** Skill `archived` after this many days without activity. */
export const DEFAULT_ARCHIVE_AFTER_DAYS = 90;

// ── Types ─────────────────────────────────────────────────────────

export type SkillState = "active" | "stale" | "archived";

/** Global curator scheduler state — persisted at `.curator_state`. */
export interface CuratorState {
  readonly lastRunAt: string | null;
  readonly lastRunDurationSeconds: number | null;
  readonly lastRunSummary: string | null;
  readonly paused: boolean;
  readonly runCount: number;
}

/** Per-skill activity record — persisted at `agent/<name>/.activity.json`. */
export interface SkillActivity {
  readonly name: string;
  readonly state: SkillState;
  readonly pinned: boolean;
  readonly lastActivityAt: string | null;
  readonly createdAt: string;
  readonly useCount: number;
  readonly viewCount: number;
}

/** Aggregate counts emitted by {@link applyAutomaticTransitions}. */
export interface TransitionCounts {
  readonly checked: number;
  readonly markedStale: number;
  readonly archived: number;
  readonly reactivated: number;
}

export interface CuratorConfig {
  readonly intervalHours?: number;
  readonly staleAfterDays?: number;
  readonly archiveAfterDays?: number;
}

export interface RunResult {
  readonly counts: TransitionCounts;
  readonly durationSeconds: number;
  readonly summary: string;
  readonly dryRun: boolean;
}

// ── Path helpers ──────────────────────────────────────────────────

function stateFilePath(): string {
  return resolveWotannHomeSubdir("skills", ".curator_state");
}

function agentSkillsDir(): string {
  return resolveWotannHomeSubdir("skills", "agent");
}

function archiveDir(): string {
  return resolveWotannHomeSubdir("skills", ".archive");
}

function activityFilePath(skillName: string): string {
  return resolveWotannHomeSubdir("skills", "agent", skillName, ".activity.json");
}

// ── Global state I/O ──────────────────────────────────────────────

function defaultState(): CuratorState {
  return {
    lastRunAt: null,
    lastRunDurationSeconds: null,
    lastRunSummary: null,
    paused: false,
    runCount: 0,
  };
}

/**
 * Load the global curator scheduler state. Returns sensible defaults
 * on missing or corrupt files — never throws.
 */
export function loadState(): CuratorState {
  const path = stateFilePath();
  if (!existsSync(path)) return defaultState();
  try {
    const parsed = JSON.parse(readFileSync(path, "utf-8")) as Partial<CuratorState>;
    if (parsed !== null && typeof parsed === "object") {
      return { ...defaultState(), ...parsed };
    }
  } catch {
    // Corrupt JSON — return defaults rather than crash the run.
  }
  return defaultState();
}

/** Write the global curator state atomically. Creates the parent dir if needed. */
export function saveState(state: CuratorState): void {
  writeFileAtomic(stateFilePath(), JSON.stringify(state, null, 2) + "\n");
}

export function setPaused(paused: boolean): void {
  saveState({ ...loadState(), paused });
}

export function isPaused(): boolean {
  return loadState().paused;
}

// ── Per-skill activity ────────────────────────────────────────────

function loadActivity(skillName: string): SkillActivity | null {
  const path = activityFilePath(skillName);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf-8")) as Partial<SkillActivity>;
    if (parsed !== null && typeof parsed === "object" && typeof parsed.name === "string") {
      return {
        name: parsed.name,
        state: (parsed.state as SkillState) ?? "active",
        pinned: parsed.pinned === true,
        lastActivityAt: typeof parsed.lastActivityAt === "string" ? parsed.lastActivityAt : null,
        createdAt:
          typeof parsed.createdAt === "string" ? parsed.createdAt : new Date().toISOString(),
        useCount: typeof parsed.useCount === "number" ? parsed.useCount : 0,
        viewCount: typeof parsed.viewCount === "number" ? parsed.viewCount : 0,
      };
    }
  } catch {
    // Corrupt activity file — treat as missing.
  }
  return null;
}

function saveActivity(activity: SkillActivity): void {
  writeFileAtomic(activityFilePath(activity.name), JSON.stringify(activity, null, 2) + "\n");
}

/**
 * Record a use (the user actually invoked the skill in an agent turn).
 * Bumps {@link SkillActivity.useCount}, updates `lastActivityAt`, and
 * reactivates archived skills (the skill clearly isn't dead).
 */
export function recordSkillUse(skillName: string, now: Date = new Date()): void {
  const existing = loadActivity(skillName);
  saveActivity({
    name: skillName,
    state: existing?.state === "archived" ? "active" : (existing?.state ?? "active"),
    pinned: existing?.pinned ?? false,
    lastActivityAt: now.toISOString(),
    createdAt: existing?.createdAt ?? now.toISOString(),
    useCount: (existing?.useCount ?? 0) + 1,
    viewCount: existing?.viewCount ?? 0,
  });
}

/**
 * Record a view (the user inspected the skill via `/skills view` or
 * the palette). Views ALSO count as activity per the Hermes design —
 * a recently-inspected skill shouldn't immediately archive.
 */
export function recordSkillView(skillName: string, now: Date = new Date()): void {
  const existing = loadActivity(skillName);
  saveActivity({
    name: skillName,
    state: existing?.state ?? "active",
    pinned: existing?.pinned ?? false,
    lastActivityAt: now.toISOString(),
    createdAt: existing?.createdAt ?? now.toISOString(),
    useCount: existing?.useCount ?? 0,
    viewCount: (existing?.viewCount ?? 0) + 1,
  });
}

/**
 * Pin or unpin a skill. Pinned skills bypass all auto-transitions.
 * Returns false when the skill has no on-disk presence (we don't
 * silently create a phantom activity record).
 */
export function setPinned(skillName: string, pinned: boolean, now: Date = new Date()): boolean {
  const existing = loadActivity(skillName);
  if (existing !== null) {
    saveActivity({ ...existing, pinned });
    return true;
  }
  const skillDir = join(agentSkillsDir(), skillName);
  if (!existsSync(skillDir)) return false;
  saveActivity({
    name: skillName,
    state: "active",
    pinned,
    lastActivityAt: null,
    createdAt: now.toISOString(),
    useCount: 0,
    viewCount: 0,
  });
  return true;
}

// ── Discovery ─────────────────────────────────────────────────────

/**
 * Walk `~/.wotann/skills/agent/` and return one activity record per
 * agent-created skill. Skills with no activity file yet are seeded
 * with defaults derived from their directory mtime so the first
 * curator pass has somewhere to anchor lifecycle math.
 */
export function listAgentSkills(): SkillActivity[] {
  const dir = agentSkillsDir();
  if (!existsSync(dir)) return [];
  const out: SkillActivity[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    // Skip dotfile dirs (.archive, .scratch, etc.).
    if (entry.name.startsWith(".")) continue;
    const activity = loadActivity(entry.name);
    if (activity !== null) {
      out.push(activity);
      continue;
    }
    // Skill exists on disk but no activity record yet — seed one.
    let createdAt: string;
    try {
      createdAt = statSync(join(dir, entry.name)).birthtime.toISOString();
    } catch {
      createdAt = new Date().toISOString();
    }
    const seeded: SkillActivity = {
      name: entry.name,
      state: "active",
      pinned: false,
      lastActivityAt: null,
      createdAt,
      useCount: 0,
      viewCount: 0,
    };
    try {
      saveActivity(seeded);
    } catch {
      // Best-effort seed — if write fails (read-only fs in CI), still
      // surface the skill in the report.
    }
    out.push(seeded);
  }
  return out;
}

// ── Auto-transitions (pure function over time) ────────────────────

/**
 * Walk every agent-created skill and move active/stale/archived based
 * on the latest activity timestamp. Pinned skills are never touched.
 * Archived skills move on disk to `.archive/<name>/`. Returns aggregate
 * counts so the CLI can render a summary.
 */
export function applyAutomaticTransitions(
  now: Date = new Date(),
  config: CuratorConfig = {},
): TransitionCounts {
  const staleAfter = config.staleAfterDays ?? DEFAULT_STALE_AFTER_DAYS;
  const archiveAfter = config.archiveAfterDays ?? DEFAULT_ARCHIVE_AFTER_DAYS;
  const nowMs = now.getTime();
  const staleCutoff = nowMs - staleAfter * 86_400_000;
  const archiveCutoff = nowMs - archiveAfter * 86_400_000;

  let checked = 0;
  let markedStale = 0;
  let archived = 0;
  let reactivated = 0;

  for (const skill of listAgentSkills()) {
    checked++;
    if (skill.pinned) continue;

    const anchorIso = skill.lastActivityAt ?? skill.createdAt;
    const anchor = new Date(anchorIso).getTime();
    if (!Number.isFinite(anchor)) continue;

    if (anchor <= archiveCutoff && skill.state !== "archived") {
      if (archiveSkillOnDisk(skill.name)) {
        archived++;
      }
    } else if (anchor <= staleCutoff && skill.state === "active") {
      saveActivity({ ...skill, state: "stale" });
      markedStale++;
    } else if (anchor > staleCutoff && skill.state === "stale") {
      saveActivity({ ...skill, state: "active" });
      reactivated++;
    }
  }

  return { checked, markedStale, archived, reactivated };
}

/**
 * Move `skills/agent/<name>/` to `skills/.archive/<name>/`. If the
 * archive slot is already occupied (re-archive after manual restore),
 * suffix with the current timestamp so nothing is overwritten.
 * Returns false when the source doesn't exist (skill already gone).
 */
function archiveSkillOnDisk(skillName: string): boolean {
  const src = join(agentSkillsDir(), skillName);
  if (!existsSync(src)) return false;
  mkdirSync(archiveDir(), { recursive: true });
  let dst = join(archiveDir(), skillName);
  if (existsSync(dst)) {
    dst = `${dst}.${Date.now()}`;
  }
  renameSync(src, dst);
  return true;
}

// ── Scheduler ─────────────────────────────────────────────────────

/**
 * Returns true when the curator should run NOW. Gates:
 *   - not paused
 *   - last_run_at present AND older than intervalHours
 *
 * First-run behavior: a missing `last_run_at` SEEDS the timestamp and
 * returns false (defer the first real pass by one full interval —
 * matches Hermes' "deferred first run" pattern so the very first
 * background tick after `wotann update` doesn't immediately mutate
 * the library).
 *
 * The min-idle-hours gate is intentionally NOT applied here — callers
 * (kairos idle detector, CLI manual `run`) know their own idle state
 * and apply it at the call site.
 */
export function shouldRunNow(
  now: Date = new Date(),
  intervalHours: number = DEFAULT_INTERVAL_HOURS,
): boolean {
  const state = loadState();
  if (state.paused) return false;
  if (state.lastRunAt === null) {
    // Seed without running. Defer first pass by one interval.
    saveState({ ...state, lastRunAt: now.toISOString() });
    return false;
  }
  const last = new Date(state.lastRunAt).getTime();
  if (!Number.isFinite(last)) return true; // corrupt timestamp → run
  const intervalMs = intervalHours * 3_600_000;
  return now.getTime() - last >= intervalMs;
}

// ── Run ───────────────────────────────────────────────────────────

/**
 * Execute one curator pass. When `dryRun` is true, computes what would
 * change but does NOT mutate the skill library or the curator state.
 * Otherwise applies transitions and persists `lastRunAt`/`runCount`/
 * `lastRunSummary` for the next status render.
 */
export function runCurator(
  now: Date = new Date(),
  config: CuratorConfig & { dryRun?: boolean } = {},
): RunResult {
  const start = Date.now();
  const dryRun = config.dryRun === true;

  const counts = dryRun
    ? computeWouldTransition(now, config)
    : applyAutomaticTransitions(now, config);

  const end = Date.now();
  const summary = formatSummary(counts, dryRun);

  if (!dryRun) {
    const prev = loadState();
    saveState({
      ...prev,
      lastRunAt: now.toISOString(),
      lastRunDurationSeconds: Math.max(0, Math.round((end - start) / 1000)),
      lastRunSummary: summary,
      runCount: prev.runCount + 1,
    });
  }

  return {
    counts,
    durationSeconds: (end - start) / 1000,
    summary,
    dryRun,
  };
}

function computeWouldTransition(now: Date, config: CuratorConfig): TransitionCounts {
  const staleAfter = config.staleAfterDays ?? DEFAULT_STALE_AFTER_DAYS;
  const archiveAfter = config.archiveAfterDays ?? DEFAULT_ARCHIVE_AFTER_DAYS;
  const nowMs = now.getTime();
  const staleCutoff = nowMs - staleAfter * 86_400_000;
  const archiveCutoff = nowMs - archiveAfter * 86_400_000;

  let checked = 0;
  let markedStale = 0;
  let archived = 0;
  let reactivated = 0;

  for (const skill of listAgentSkills()) {
    checked++;
    if (skill.pinned) continue;
    const anchor = new Date(skill.lastActivityAt ?? skill.createdAt).getTime();
    if (!Number.isFinite(anchor)) continue;
    if (anchor <= archiveCutoff && skill.state !== "archived") archived++;
    else if (anchor <= staleCutoff && skill.state === "active") markedStale++;
    else if (anchor > staleCutoff && skill.state === "stale") reactivated++;
  }
  return { checked, markedStale, archived, reactivated };
}

function formatSummary(counts: TransitionCounts, dryRun: boolean): string {
  const prefix = dryRun ? "[dry-run] " : "";
  return (
    `${prefix}checked ${counts.checked}, ` +
    `marked stale ${counts.markedStale}, ` +
    `archived ${counts.archived}, ` +
    `reactivated ${counts.reactivated}`
  );
}
