/**
 * `wotann skills curator <verb>` — thin CLI shell around skill-curator.
 *
 * Verbs:
 *   status                   — render scheduler state + per-skill lifecycle
 *   run [--dry-run]          — execute a pass (or preview without mutating)
 *   pause / resume           — toggle the paused flag
 *   pin <name> / unpin <name>— bypass auto-transitions for a specific skill
 *
 * No side effects at import time. The src/index.ts skillsCmd dispatcher
 * lazy-imports this module so the CLI cold path stays slim.
 */

import chalk from "chalk";

import {
  applyAutomaticTransitions,
  isPaused,
  listAgentSkills,
  loadState,
  runCurator,
  saveState,
  setPaused,
  setPinned,
  type CuratorState,
  type SkillActivity,
  type SkillState,
} from "../../learning/skill-curator.js";

// ── Time-ago formatter (Hermes-style) ─────────────────────────────

function formatTimeAgo(iso: string | null, now: Date = new Date()): string {
  if (iso === null) return "never";
  const ms = now.getTime() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return "unknown";
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

// ── status ────────────────────────────────────────────────────────

export interface StatusOptions {
  /** Inject a writer for testability. Defaults to console.log. */
  readonly write?: (line: string) => void;
  /** Anchor "now" for the time-ago math. */
  readonly now?: Date;
}

export function runStatus(opts: StatusOptions = {}): number {
  const write = opts.write ?? ((line) => console.log(line));
  const now = opts.now ?? new Date();
  const state = loadState();
  const skills = listAgentSkills();

  write(chalk.bold(formatHeader(state)));
  write(`  runs:           ${state.runCount}`);
  write(`  last run:       ${formatTimeAgo(state.lastRunAt, now)}`);
  write(`  last summary:   ${state.lastRunSummary ?? "(none)"}`);
  if (state.lastRunDurationSeconds !== null) {
    write(`  last duration:  ${state.lastRunDurationSeconds}s`);
  }

  const buckets: Record<SkillState, SkillActivity[]> = {
    active: [],
    stale: [],
    archived: [],
  };
  const pinned: string[] = [];
  for (const skill of skills) {
    buckets[skill.state].push(skill);
    if (skill.pinned) pinned.push(skill.name);
  }

  write("");
  if (skills.length === 0) {
    write(chalk.dim("  no agent-created skills"));
    return 0;
  }
  write(`  agent-created skills: ${skills.length}`);
  for (const state_ of ["active", "stale", "archived"] as const) {
    write(`    ${state_.padEnd(10)} ${buckets[state_].length}`);
  }
  if (pinned.length > 0) {
    write("");
    write(`  pinned (${pinned.length}): ${pinned.join(", ")}`);
  }

  const leastActive = [...buckets.active]
    .sort((a, b) => {
      const aT = a.lastActivityAt ?? a.createdAt;
      const bT = b.lastActivityAt ?? b.createdAt;
      return aT.localeCompare(bT);
    })
    .slice(0, 5);
  if (leastActive.length > 0) {
    write("");
    write("  least recently active (top 5):");
    for (const skill of leastActive) {
      write(
        `    ${skill.name.padEnd(40)}  ` +
          `use=${String(skill.useCount).padStart(3)}  ` +
          `view=${String(skill.viewCount).padStart(3)}  ` +
          `last=${formatTimeAgo(skill.lastActivityAt, now)}`,
      );
    }
  }
  return 0;
}

function formatHeader(state: CuratorState): string {
  if (state.paused) return "curator: PAUSED";
  return "curator: ENABLED";
}

// ── run ───────────────────────────────────────────────────────────

export interface RunOptions {
  readonly dryRun?: boolean;
  readonly write?: (line: string) => void;
  readonly now?: Date;
}

export function runRun(opts: RunOptions = {}): number {
  const write = opts.write ?? ((line) => console.log(line));
  if (isPaused() && opts.dryRun !== true) {
    write(chalk.yellow("curator is paused. Resume with `wotann skills curator resume`."));
    return 1;
  }
  const result = runCurator(opts.now ?? new Date(), { dryRun: opts.dryRun === true });
  write(chalk.bold(result.dryRun ? "DRY RUN — no mutations" : "Curator pass"));
  write(`  ${result.summary}`);
  write(`  duration: ${result.durationSeconds.toFixed(2)}s`);
  return 0;
}

// ── pause / resume ────────────────────────────────────────────────

export function runPause(opts: { write?: (line: string) => void } = {}): number {
  const write = opts.write ?? ((line) => console.log(line));
  setPaused(true);
  write(chalk.yellow("curator paused"));
  return 0;
}

export function runResume(opts: { write?: (line: string) => void } = {}): number {
  const write = opts.write ?? ((line) => console.log(line));
  setPaused(false);
  write(chalk.green("curator resumed"));
  return 0;
}

// ── pin / unpin ───────────────────────────────────────────────────

export function runPin(skillName: string, opts: { write?: (line: string) => void } = {}): number {
  const write = opts.write ?? ((line) => console.log(line));
  if (skillName.length === 0) {
    write(chalk.red("usage: wotann skills curator pin <name>"));
    return 2;
  }
  if (setPinned(skillName, true)) {
    write(chalk.green(`pinned: ${skillName}`));
    return 0;
  }
  write(chalk.red(`no agent-created skill on disk: ${skillName}`));
  return 1;
}

export function runUnpin(skillName: string, opts: { write?: (line: string) => void } = {}): number {
  const write = opts.write ?? ((line) => console.log(line));
  if (skillName.length === 0) {
    write(chalk.red("usage: wotann skills curator unpin <name>"));
    return 2;
  }
  if (setPinned(skillName, false)) {
    write(chalk.green(`unpinned: ${skillName}`));
    return 0;
  }
  write(chalk.red(`no agent-created skill on disk: ${skillName}`));
  return 1;
}

// ── transition-only (kairos / daemon entry point) ─────────────────

/**
 * Daemon-friendly entry point: applies auto-transitions WITHOUT
 * rendering anything. Returns counts so the caller can log / emit
 * telemetry on its own terms.
 *
 * Used by the (future) kairos idle-detector wire. Manual CLI runs
 * go through {@link runRun} which writes the summary string.
 */
export function runSilentPass(now: Date = new Date()): {
  readonly transitions: ReturnType<typeof applyAutomaticTransitions>;
  readonly stateAfter: CuratorState;
} {
  const transitions = applyAutomaticTransitions(now);
  const prev = loadState();
  saveState({
    ...prev,
    lastRunAt: now.toISOString(),
    lastRunSummary: `silent: checked ${transitions.checked}, archived ${transitions.archived}`,
    runCount: prev.runCount + 1,
  });
  return { transitions, stateAfter: loadState() };
}
