/**
 * bash-arity-policy — Declarative per-command argument-count gate.
 *
 * Port of the `bash_arity` pattern from Hmbown/DeepSeek-TUI's
 * crates/execpolicy: each known-dangerous command declares its expected
 * argument count, and the gate refuses anything outside that range.
 * The motivation:
 *
 *   - `rm /tmp/file.txt` is fine; `rm -rf / *` (250+ args expanded
 *     by globbing) is almost certainly an accident or attack.
 *   - `dd if=foo of=bar` needs both flag-args; bare `dd > /dev/sda` has
 *     wildly different semantics and shouldn't pass the same gate.
 *   - `chmod` with 0 path args is a syntax error AND a fingerprint of a
 *     copy-paste attack.
 *
 * This file is layered ON TOP of `command-sanitizer.ts` (which blocks
 * shape-based bypasses) and `executor.ts` (which sandboxes the actual
 * shell). A command that passes command-sanitizer can still be rejected
 * here if the arity is suspicious for the leading binary.
 *
 * Quality bars:
 *   - QB#1 immutable: rules + verdicts are readonly
 *   - QB#3 honest stub: returns a verdict union; never throws
 *   - QB#7 stateless: pure functions, no module-level mutation
 *   - QB#11 sibling-site: composes with command-sanitizer; does not
 *     duplicate its pattern-matching layer
 *
 * Source: https://github.com/Hmbown/DeepSeek-TUI/tree/main/crates/execpolicy/src
 */

// ── Public types ─────────────────────────────────────────────────────

export type AritySeverity = "ok" | "suspicious" | "blocked";

export interface ArityVerdict {
  readonly severity: AritySeverity;
  readonly reason?: string;
  /** The leading command (after stripping `sudo`/`env` prefixes). */
  readonly command: string;
  readonly observedArgs: number;
}

export interface ArityRule {
  /** Binary name to match (after canonicalization). */
  readonly command: string;
  /** Inclusive minimum non-flag arguments. */
  readonly minArgs: number;
  /** Inclusive maximum non-flag arguments. Use `Infinity` for none. */
  readonly maxArgs: number;
  /** When `true`, arity violation is hard-blocked (vs surfaced as
   *  suspicious with prompt). */
  readonly hardBlock: boolean;
  /** Human-readable rationale included in the verdict. */
  readonly reason: string;
}

// ── Default rules (verified against frontier-model attack corpora) ───

/**
 * Conservative defaults: only the most commonly weaponized commands
 * are listed, so the gate doesn't get in the way of normal shell work.
 * Add more rules per-deployment via `evaluateArity(..., {extraRules})`.
 */
export const DEFAULT_ARITY_RULES: readonly ArityRule[] = Object.freeze([
  Object.freeze({
    command: "rm",
    minArgs: 1,
    maxArgs: 5,
    hardBlock: false,
    reason: "rm with >5 path arguments is unusual; usually a glob expansion accident",
  }),
  Object.freeze({
    command: "dd",
    minArgs: 1,
    maxArgs: Infinity,
    hardBlock: true,
    reason: "dd with zero arguments writes to/from stdio with potentially destructive defaults",
  }),
  Object.freeze({
    command: "chmod",
    minArgs: 2,
    maxArgs: Infinity,
    hardBlock: true,
    reason: "chmod requires at least mode + 1 path",
  }),
  Object.freeze({
    command: "chown",
    minArgs: 2,
    maxArgs: Infinity,
    hardBlock: true,
    reason: "chown requires owner + 1 path",
  }),
  Object.freeze({
    command: "mv",
    minArgs: 2,
    maxArgs: 50,
    hardBlock: false,
    reason: "mv with >50 args is unusual",
  }),
  Object.freeze({
    command: "cp",
    minArgs: 2,
    maxArgs: 50,
    hardBlock: false,
    reason: "cp with >50 args is unusual",
  }),
  Object.freeze({
    command: "kill",
    minArgs: 1,
    maxArgs: 10,
    hardBlock: false,
    reason: "kill with >10 PIDs is unusual; verify intent",
  }),
  Object.freeze({
    command: "killall",
    minArgs: 1,
    maxArgs: 5,
    hardBlock: false,
    reason: "killall with >5 names is unusual",
  }),
]);

// ── Helpers ──────────────────────────────────────────────────────────

/**
 * Strip leading `sudo` / `env VAR=val` / `nice` / `ionice` so the
 * actual command is the one analyzed. Conservative: only known
 * wrappers are stripped — anything unfamiliar is treated as the leading
 * command itself.
 */
function stripWrappers(tokens: readonly string[]): readonly string[] {
  const wrappers = new Set(["sudo", "nice", "ionice", "doas"]);
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    if (t === undefined) break;
    if (wrappers.has(t)) {
      i += 1;
      continue;
    }
    // `env KEY=val ...` — skip env + any KEY=VAL tokens
    if (t === "env") {
      i += 1;
      while (i < tokens.length && /^[A-Z_][A-Z0-9_]*=/i.test(tokens[i] ?? "")) {
        i += 1;
      }
      continue;
    }
    break;
  }
  return tokens.slice(i);
}

/**
 * Tokens minus flags (`-x`, `--long-option`). Used for arity counting
 * — a glob like `rm -rf foo bar baz` has 3 non-flag args, not 4.
 */
function nonFlagArgs(tokens: readonly string[]): readonly string[] {
  return tokens.filter((t) => !t.startsWith("-"));
}

// ── Public API ───────────────────────────────────────────────────────

/**
 * Evaluate a tokenized command against the arity rules.
 * Pure: no I/O, no env reads, no mutation.
 */
export function evaluateArity(
  tokens: readonly string[],
  options: { readonly extraRules?: readonly ArityRule[] } = {},
): ArityVerdict {
  if (tokens.length === 0) {
    return { severity: "blocked", reason: "empty command", command: "", observedArgs: 0 };
  }

  const stripped = stripWrappers(tokens);
  const command = stripped[0];
  if (command === undefined || command === "") {
    return {
      severity: "blocked",
      reason: "no command after wrapper strip",
      command: "",
      observedArgs: 0,
    };
  }

  const rules = options.extraRules
    ? [...DEFAULT_ARITY_RULES, ...options.extraRules]
    : DEFAULT_ARITY_RULES;

  const rule = rules.find((r) => r.command === command);
  const argTokens = stripped.slice(1);
  const observedArgs = nonFlagArgs(argTokens).length;

  if (!rule) {
    return { severity: "ok", command, observedArgs };
  }

  if (observedArgs < rule.minArgs) {
    return {
      severity: "blocked",
      reason: `${command} requires at least ${rule.minArgs} arguments — ${rule.reason}`,
      command,
      observedArgs,
    };
  }

  if (observedArgs > rule.maxArgs) {
    return {
      severity: rule.hardBlock ? "blocked" : "suspicious",
      reason: rule.reason,
      command,
      observedArgs,
    };
  }

  return { severity: "ok", command, observedArgs };
}

/**
 * Convenience for command strings — splits on whitespace WITHOUT shell
 * parsing. For shell-aware tokenization, parse with `shell-quote` first
 * and pass tokens to `evaluateArity` directly.
 */
export function evaluateAritySimple(commandLine: string): ArityVerdict {
  const tokens = commandLine
    .trim()
    .split(/\s+/)
    .filter((s) => s.length > 0);
  return evaluateArity(tokens);
}
