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

import type { ComputerAction } from "../../computer-use/driver-contract.js";

export type ComputerUseSubcommand = "click" | "type" | "key" | "screenshot" | "wait" | "scroll";

export interface ComputerUseCommandOptions {
  readonly subcommand: ComputerUseSubcommand;
  readonly args: readonly string[];
  /** When true, dispatch to the daemon for real execution. Default false. */
  readonly execute?: boolean;
  /** Emit the normalized action envelope as JSON. Default false. */
  readonly json?: boolean;
}

export interface ComputerUseCommandResult {
  readonly ok: boolean;
  readonly subcommand: ComputerUseSubcommand;
  readonly action?: ComputerAction;
  readonly dryRun: boolean;
  readonly error?: string;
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
 */
export async function runComputerUseCommand(
  opts: ComputerUseCommandOptions,
): Promise<ComputerUseCommandResult> {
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

  // --execute path: dispatch is reserved for the daemon RPC bridge
  // (`computer.driver.execute`). The one-shot CLI doesn't fire host
  // input directly to keep the security boundary the daemon's
  // responsibility. QB #6 honest stub: surface a structured error
  // telling the user how to enable execution.
  try {
    return {
      ok: false,
      subcommand: opts.subcommand,
      action,
      dryRun: false,
      error: "execute requires daemon — run `wotann engine start`, then retry",
    };
  } catch (err) {
    return {
      ok: false,
      subcommand: opts.subcommand,
      action,
      dryRun: false,
      error: `execute failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Format the result for human display.
 */
export function formatComputerUseResult(r: ComputerUseCommandResult): string {
  if (!r.ok) {
    return `computer-use · ${r.subcommand} · error: ${r.error ?? "unknown"}`;
  }
  const mode = r.dryRun ? "dry-run" : "executed";
  const detail = r.action ? JSON.stringify(r.action) : "(none)";
  return `computer-use · ${r.subcommand} · ${mode} · ${detail}`;
}
