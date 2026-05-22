/**
 * `wotann computer-use <action> [args...]` — standalone CLI for the
 * Desktop Control surface.
 *
 * Closes the gap identified in docs/audit-2026-05-16/cross-surface-matrix.md:
 * the full computer-use stack (src/computer-use/ — 22 modules including
 * ComputerUseAgent, driver-contract, platform-bindings, perception-engine)
 * had Desktop + iOS surfaces but no CLI verb so terminal-only users
 * couldn't fire an action directly.
 *
 * Subcommands (parse → normalize → optionally execute):
 *   click <x> <y>            — single left-click at coords
 *   type <text>              — keyboard input string
 *   key <combo>              — modifier+key combo (e.g. "cmd+c")
 *   screenshot               — capture current screen (returns metadata)
 *   wait <ms>                — sleep N milliseconds (humanize cadence)
 *   scroll <x> <y> <delta>   — wheel scroll at coords
 *   repertoire               — print known atomic actions + API routes
 *                              (Phase-2 wire: surfaces what the agent
 *                              can do without firing anything)
 *   replay <file>            — load a serialized ReplaySession JSON file
 *                              and play it back via action-replay
 *                              (dry-run by default; --execute requires
 *                              the daemon)
 *
 * Safety contract (QB #6 honest defaults):
 *   - Default behaviour: DRY-RUN. Action is parsed + validated + the
 *     normalized form is printed, but NO host input is generated.
 *   - `--execute` opts into actually firing the action via the platform
 *     bindings layer. Requires the daemon to be reachable; otherwise
 *     fails honestly with a "no daemon" error.
 *   - `--json` emits the structured normalization envelope.
 *
 * Per-call state (QB #7): no module-global. Each invocation parses
 * fresh, normalizes via the pure `driver-contract` helpers, and either
 * exits OR dispatches into the daemon RPC bridge.
 *
 * NOT in scope here: the full agent loop (perception → plan → action).
 * That's `wotann build` / `wotann autopilot`. This verb is the surgical
 * "fire one action" tool, primarily for testing the binding layer.
 */

import { promises as fs } from "node:fs";
import {
  ComputerUseAgent,
  type ComputerAgentRepertoire,
} from "../../computer-use/computer-agent.js";
import type { AtomicAction } from "../../computer-use/action-repertoire.js";
import {
  deserializeSession,
  replaySession,
  type ActionExecutor,
  type ReplayReport,
  type ReplaySession,
} from "../../computer-use/action-replay.js";
import type { ComputerAction } from "../../computer-use/driver-contract.js";
import {
  CuaDriverComputerDriver,
  cuaDriverInstallHint,
  isCuaDriverAvailable,
} from "../../computer-use/cua-driver-backend.js";

export type ComputerUseSubcommand =
  | "click"
  | "type"
  | "key"
  | "screenshot"
  | "wait"
  | "scroll"
  | "repertoire"
  | "replay";

/** Subcommands that the CLI exposes. Source of truth for the
 *  `src/index.ts` dispatcher's `valid` allow-list. */
export const COMPUTER_USE_SUBCOMMANDS: readonly ComputerUseSubcommand[] = Object.freeze([
  "click",
  "type",
  "key",
  "screenshot",
  "wait",
  "scroll",
  "repertoire",
  "replay",
]);

export interface ComputerUseCommandOptions {
  readonly subcommand: ComputerUseSubcommand;
  readonly args: readonly string[];
  /** When true, dispatch to the daemon for real execution. Default false. */
  readonly execute?: boolean;
  /** Emit the normalized action envelope as JSON. Default false. */
  readonly json?: boolean;
  /**
   * Optional override for the file-system reader used by the `replay`
   * subcommand. Tests inject an in-memory reader so the CLI never
   * touches the real fs. When omitted, defaults to `fs.readFile`.
   */
  readonly readFile?: (path: string) => Promise<string>;
  /**
   * Optional override for the agent factory. Tests inject a stub agent
   * so `repertoire` can be exercised without spinning up the perception
   * engine. When omitted, a fresh `ComputerUseAgent` is constructed.
   */
  readonly makeAgent?: () => ComputerUseAgent;
  readonly makeComputerDriver?: () => Pick<CuaDriverComputerDriver, "execute" | "close">;
  readonly isComputerDriverAvailable?: () => boolean;
}

export interface ComputerUseCommandResult {
  readonly ok: boolean;
  readonly subcommand: ComputerUseSubcommand;
  readonly action?: ComputerAction;
  readonly dryRun: boolean;
  readonly error?: string;
  /** Populated by the `repertoire` subcommand. */
  readonly repertoire?: ComputerAgentRepertoire;
  /** Populated by the `replay` subcommand. */
  readonly replay?: {
    readonly sessionId: string;
    readonly stepCount: number;
    readonly report: ReplayReport;
  };
  /** Populated by --execute. */
  readonly execution?: {
    readonly ok: boolean;
    readonly output?: string;
    readonly error?: string;
  };
}

// ── Argument parsing per subcommand ─────────────────────────────

/**
 * Convert raw string args into a typed `ComputerAction`. Returns a
 * tuple {action, error}; if action is null, the error is the caller-
 * facing reason.
 */
function buildAction(
  sub: ComputerUseSubcommand,
  args: readonly string[],
): { readonly action: ComputerAction | null; readonly error?: string } {
  switch (sub) {
    case "click": {
      if (args.length < 2) return { action: null, error: "click needs <x> <y>" };
      const xRaw = args[0] ?? "";
      const yRaw = args[1] ?? "";
      const x = Number(xRaw);
      const y = Number(yRaw);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return { action: null, error: `click coords must be numeric (got "${xRaw}","${yRaw}")` };
      }
      return { action: { type: "click", x, y, button: "left" } };
    }
    case "type": {
      if (args.length < 1) return { action: null, error: "type needs <text>" };
      const text = args.join(" ");
      if (text.length === 0) return { action: null, error: "type text must be non-empty" };
      return { action: { type: "type", text } };
    }
    case "key": {
      if (args.length < 1) return { action: null, error: "key needs <combo>" };
      const combo = args[0] ?? "";
      if (combo.length === 0) return { action: null, error: "key combo must be non-empty" };
      // ComputerAction's typed shape is `keypress` with `keys: readonly
      // string[]`. Accept "+"-separated combos and split on the wire.
      const keys = combo
        .split("+")
        .map((k) => k.trim())
        .filter((k) => k.length > 0);
      return { action: { type: "keypress", keys } };
    }
    case "screenshot":
      return { action: { type: "screenshot" } };
    case "wait": {
      if (args.length < 1) return { action: null, error: "wait needs <ms>" };
      const ms = Number(args[0]);
      if (!Number.isFinite(ms) || ms < 0) {
        return { action: null, error: `wait ms must be a non-negative number (got "${args[0]}")` };
      }
      return { action: { type: "wait", ms } };
    }
    case "scroll": {
      if (args.length < 3) return { action: null, error: "scroll needs <x> <y> <delta>" };
      const x = Number(args[0]);
      const y = Number(args[1]);
      const delta = Number(args[2]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(delta)) {
        return { action: null, error: "scroll args must all be numeric" };
      }
      // ComputerAction's typed shape is `scroll_at` with direction +
      // amount, not raw deltaY. Map signed delta to direction.
      const direction: "up" | "down" = delta < 0 ? "up" : "down";
      const amount = Math.abs(delta);
      return { action: { type: "scroll_at", x, y, direction, amount } };
    }
    default:
      return { action: null, error: `unknown subcommand: ${sub as string}` };
  }
}

/**
 * Run the computer-use command. Dry-run by default; `--execute` opts
 * into firing the action via the daemon RPC bridge.
 *
 * Phase-2 wires:
 *   - `repertoire` returns the agent's known atomic actions + API
 *     routes by calling `ComputerUseAgent.getRepertoire()`. Pure read.
 *   - `replay` loads a serialized ReplaySession from disk and plays it
 *     back via `replaySession` from action-replay.ts. Default executor
 *     is a dry-run (records the action; never fires host input).
 */
export async function runComputerUseCommand(
  opts: ComputerUseCommandOptions,
): Promise<ComputerUseCommandResult> {
  // Phase-2 subcommand: repertoire snapshot. No action, no dispatch.
  if (opts.subcommand === "repertoire") {
    return runRepertoireSubcommand(opts);
  }

  // Phase-2 subcommand: replay a serialized session. Reads a JSON file
  // and plays it back through action-replay.
  if (opts.subcommand === "replay") {
    return runReplaySubcommand(opts);
  }

  const { action, error } = buildAction(opts.subcommand, opts.args);
  if (action === null) {
    return {
      ok: false,
      subcommand: opts.subcommand,
      dryRun: opts.execute !== true,
      error: error ?? "action parse failed",
    };
  }

  if (opts.execute !== true) {
    return {
      ok: true,
      subcommand: opts.subcommand,
      action,
      dryRun: true,
    };
  }

  const available = opts.isComputerDriverAvailable ?? isCuaDriverAvailable;
  if (opts.makeComputerDriver === undefined && !available()) {
    return {
      ok: false,
      subcommand: opts.subcommand,
      action,
      dryRun: false,
      error: `cua-driver unavailable — ${cuaDriverInstallHint()}`,
    };
  }

  // --execute path: explicit opt-in only. It uses the provider-agnostic
  // CUA driver backend rather than Anthropic computer_use schemas; dry-run
  // remains the default safety boundary.
  const driver = opts.makeComputerDriver ? opts.makeComputerDriver() : new CuaDriverComputerDriver();
  try {
    const execution = await driver.execute(action);
    return {
      ok: execution.ok,
      subcommand: opts.subcommand,
      action,
      dryRun: false,
      ...(execution.ok ? {} : { error: execution.error ?? "computer-use execute failed" }),
      execution: {
        ok: execution.ok,
        ...(execution.output !== undefined ? { output: execution.output } : {}),
        ...(execution.error !== undefined ? { error: execution.error } : {}),
      },
    };
  } catch (err) {
    return {
      ok: false,
      subcommand: opts.subcommand,
      action,
      dryRun: false,
      error: `execute failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    await driver.close();
  }
}

// ── Phase-2 subcommand handlers ─────────────────────────────────

/**
 * `wotann computer-use repertoire` — print every atomic action the
 * agent knows + the Layer-1 API route table. Pure read — no perception
 * engine probing, no daemon contact. The agent factory is overridable
 * via `opts.makeAgent` so tests can inject a stub.
 */
function runRepertoireSubcommand(opts: ComputerUseCommandOptions): ComputerUseCommandResult {
  const agent = opts.makeAgent ? opts.makeAgent() : new ComputerUseAgent();
  const repertoire = agent.getRepertoire();
  return {
    ok: true,
    subcommand: "repertoire",
    dryRun: opts.execute !== true,
    repertoire,
  };
}

/**
 * Build the dry-run executor used by `replay`. Honest stub: records
 * the action and returns success WITHOUT touching the host. Per
 * QB #6, the CLI only ever fires real input when `--execute` is set
 * AND a daemon is reachable — and even then, dispatch is the daemon's
 * job, not the CLI's. We surface that boundary explicitly via the
 * outcome string so replay reports stay auditable.
 */
function buildDryRunExecutor(): ActionExecutor {
  return {
    execute: async (action: AtomicAction) => {
      return { outcome: `dry-run:${action.type}` };
    },
  };
}

/**
 * `wotann computer-use replay <file>` — load a serialized ReplaySession
 * JSON file, deserialize it via action-replay's pure helpers, and play
 * it back through `replaySession`. The default executor is a dry-run
 * (records every step; never fires host input). With `--execute` the
 * command surfaces an honest "daemon required" error — same boundary
 * as the per-action --execute path.
 */
async function runReplaySubcommand(
  opts: ComputerUseCommandOptions,
): Promise<ComputerUseCommandResult> {
  const dryRun = opts.execute !== true;
  if (opts.args.length < 1) {
    return {
      ok: false,
      subcommand: "replay",
      dryRun,
      error: "replay needs <file>",
    };
  }
  const filePath = opts.args[0] ?? "";

  // Read the file (test-injectable). fs.readFile throws ENOENT for
  // missing files — we catch and surface a structured error per QB #6.
  let raw: string;
  try {
    const reader = opts.readFile ?? ((p) => fs.readFile(p, "utf8"));
    raw = await reader(filePath);
  } catch (err) {
    return {
      ok: false,
      subcommand: "replay",
      dryRun,
      error: `replay read failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const session: ReplaySession | null = deserializeSession(raw);
  if (session === null) {
    return {
      ok: false,
      subcommand: "replay",
      dryRun,
      error: "replay deserialize failed — file is not a valid ReplaySession",
    };
  }

  // --execute path: replay against the real daemon is reserved for
  // the orchestrator. Surface the boundary honestly rather than
  // silently no-op'ing.
  if (!dryRun) {
    return {
      ok: false,
      subcommand: "replay",
      dryRun: false,
      error: "replay --execute requires daemon — run `wotann engine start`, then retry",
    };
  }

  const report = await replaySession(session, { executor: buildDryRunExecutor() });

  return {
    ok: !report.stoppedEarly,
    subcommand: "replay",
    dryRun: true,
    replay: {
      sessionId: session.id,
      stepCount: session.steps.length,
      report,
    },
  };
}

/**
 * Format the result for human display. Branches on the subcommand so
 * the Phase-2 verbs (`repertoire`, `replay`) print their own concise
 * one-liner instead of falling through to the generic action-shape
 * formatter.
 */
export function formatComputerUseResult(r: ComputerUseCommandResult): string {
  if (!r.ok) {
    return `computer-use · ${r.subcommand} · error: ${r.error ?? "unknown"}`;
  }
  if (r.subcommand === "repertoire" && r.repertoire) {
    const atomicCount = r.repertoire.atomicActions.length;
    const routeCount = r.repertoire.apiRoutes.length;
    return `computer-use · repertoire · ${atomicCount} atomic actions, ${routeCount} api routes`;
  }
  if (r.subcommand === "replay" && r.replay) {
    const okSteps = r.replay.report.results.filter((s) => s.status === "ok").length;
    const mode = r.dryRun ? "dry-run" : "executed";
    return `computer-use · replay · ${mode} · session ${r.replay.sessionId} · ${okSteps}/${r.replay.stepCount} ok`;
  }
  const mode = r.dryRun ? "dry-run" : "executed";
  const detail = r.action ? JSON.stringify(r.action) : "(none)";
  const suffix =
    r.execution?.output !== undefined
      ? ` · ${r.execution.output}`
      : r.execution?.error !== undefined
        ? ` · ${r.execution.error}`
        : "";
  return `computer-use · ${r.subcommand} · ${mode} · ${detail}${suffix}`;
}
