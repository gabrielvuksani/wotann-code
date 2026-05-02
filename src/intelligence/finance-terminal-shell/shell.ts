/**
 * Bloomberg-style terminal shell pattern —
 * inspired by https://github.com/Fincept-Corporation/FinceptTerminal
 * (the SHELL pattern only, NOT the financial domain).
 *
 * NOT a finance terminal. NO trading advice. NO market data.
 *
 * WHAT
 *   A typed, generic command parser/dispatcher modeled after
 *   Bloomberg-style "<command> <space-separated tokens> <enter>"
 *   conventions. Domain handlers register commands; the shell
 *   parses input, matches the command, and dispatches to the
 *   handler. Used for ANY domain terminal (memory, agents, hooks).
 *
 * WHY
 *   WOTANN's developer surface includes interactive REPL panels.
 *   The Bloomberg convention is unusually compact for power users.
 *   This module is the typed pattern; consumers register their own
 *   commands (e.g. "MEM SEARCH foo", "AGENT LIST", "HOOK TAIL 50").
 *
 * QUALITY BARS
 *   QB #6  honest stubs — unknown command returns a typed error,
 *          never a fake "did you mean?" guess.
 *   QB #7  per-shell state — every Shell owns its own command map.
 */

// ── Types ─────────────────────────────────────────────────

export type CommandHandler = (args: readonly string[], raw: string) => Promise<CommandResult>;

export interface CommandResult {
  readonly ok: boolean;
  readonly output: string;
  readonly errorMessage?: string;
}

export interface CommandSpec {
  /** Command name; case-insensitive match. */
  readonly name: string;
  readonly description: string;
  /** Minimum positional args after the command name. */
  readonly minArgs: number;
  readonly maxArgs?: number;
  readonly handler: CommandHandler;
}

export interface ParsedInput {
  readonly command: string;
  readonly args: readonly string[];
  readonly raw: string;
}

// ── Parser ────────────────────────────────────────────────

/**
 * Parse a raw input line. Splits on whitespace and uppercases the
 * command name. Returns `null` for empty/whitespace-only lines.
 */
export function parseInput(raw: string): ParsedInput | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const tokens = trimmed.split(/\s+/);
  const cmd = tokens[0];
  if (cmd === undefined) return null;
  return Object.freeze({
    command: cmd.toUpperCase(),
    args: Object.freeze(tokens.slice(1)),
    raw: trimmed,
  });
}

// ── Shell ─────────────────────────────────────────────────

/**
 * A terminal-style command dispatcher. Per-instance state — no globals.
 *
 * Construct with a list of {@link CommandSpec}s. Use {@link execute}
 * to run a raw input line; returns a typed {@link CommandResult}.
 */
export class TerminalShell {
  private readonly commands: ReadonlyMap<string, CommandSpec>;

  constructor(specs: readonly CommandSpec[]) {
    const map = new Map<string, CommandSpec>();
    for (const s of specs) {
      const upperName = s.name.toUpperCase();
      if (map.has(upperName)) {
        throw new Error(`shell: duplicate command ${upperName}`);
      }
      if (!Number.isInteger(s.minArgs) || s.minArgs < 0) {
        throw new Error(`shell: ${s.name} minArgs must be >= 0`);
      }
      if (s.maxArgs !== undefined && s.maxArgs < s.minArgs) {
        throw new Error(`shell: ${s.name} maxArgs < minArgs`);
      }
      map.set(upperName, s);
    }
    this.commands = map;
  }

  /** List the registered command names (uppercased). */
  list(): readonly string[] {
    return Array.from(this.commands.keys());
  }

  /** Get a command spec by name (case-insensitive). */
  get(name: string): CommandSpec | null {
    return this.commands.get(name.toUpperCase()) ?? null;
  }

  /** Execute a raw input line. Never throws — returns a typed result. */
  async execute(raw: string): Promise<CommandResult> {
    const parsed = parseInput(raw);
    if (parsed === null) {
      return { ok: false, output: "", errorMessage: "empty input" };
    }
    const spec = this.commands.get(parsed.command);
    if (spec === undefined) {
      return {
        ok: false,
        output: "",
        errorMessage: `unknown command: ${parsed.command}`,
      };
    }
    if (parsed.args.length < spec.minArgs) {
      return {
        ok: false,
        output: "",
        errorMessage: `${parsed.command} requires >= ${spec.minArgs} args, got ${parsed.args.length}`,
      };
    }
    if (spec.maxArgs !== undefined && parsed.args.length > spec.maxArgs) {
      return {
        ok: false,
        output: "",
        errorMessage: `${parsed.command} accepts <= ${spec.maxArgs} args, got ${parsed.args.length}`,
      };
    }
    try {
      return await spec.handler(parsed.args, parsed.raw);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, output: "", errorMessage: `handler threw: ${msg}` };
    }
  }
}

/** Help-text generator for a shell — useful for `HELP` commands. */
export function formatHelp(shell: TerminalShell): string {
  const names = [...shell.list()].sort();
  const lines: string[] = [];
  for (const n of names) {
    const s = shell.get(n);
    if (s === null) continue;
    lines.push(`${n.padEnd(16)} ${s.description}`);
  }
  return lines.join("\n");
}
