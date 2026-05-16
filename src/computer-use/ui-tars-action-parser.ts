/**
 * UI-TARS Action Parser — port of UI-TARS-desktop's `gui-agent/action-parser`.
 *
 * The UI-TARS model emits actions in a compact text DSL:
 *   click(100, 200)
 *   type("hello world")
 *   scroll("down", 5)
 *   key("enter")
 *   drag(10, 20, 30, 40)
 *
 * Numbers are bare; strings are double-quoted with backslash-escape for
 * embedded quotes. Args are comma-separated. The parser returns a typed
 * discriminated union so downstream dispatch in `non-stealing-input.ts` /
 * `computer-agent.ts` can use exhaustive switches without any runtime
 * `as` casts.
 *
 * Why a hand-rolled parser rather than a grammar / PEG?
 *   1. The DSL is small enough (9 action kinds) that a state machine fits
 *      under 200 LOC, and is faster than spinning up Chevrotain.
 *   2. Error messages are clearer when we control the lexer — a generic
 *      grammar errors with "unexpected token" which doesn't help an agent
 *      that needs to retry.
 *   3. No runtime dependency on parser libraries.
 *
 * Quality bars:
 *   - QB#6: never returns a "default" action on parse failure; throws
 *     UiTarsParseError with a precise message.
 *   - QB#7: pure function; same input always returns equivalent output.
 *   - Output is Object.freeze-d.
 */

// ── Types ─────────────────────────────────────────────────

export type ScrollDirection = "up" | "down" | "left" | "right";

export type UiTarsAction =
  | { readonly kind: "click"; readonly x: number; readonly y: number }
  | { readonly kind: "double_click"; readonly x: number; readonly y: number }
  | { readonly kind: "right_click"; readonly x: number; readonly y: number }
  | { readonly kind: "type"; readonly text: string }
  | { readonly kind: "scroll"; readonly direction: ScrollDirection; readonly amount: number }
  | {
      readonly kind: "drag";
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
    }
  | { readonly kind: "key"; readonly key: string }
  | { readonly kind: "wait"; readonly ms: number }
  | { readonly kind: "screenshot" };

// ── Errors ────────────────────────────────────────────────

export class UiTarsParseError extends Error {
  override readonly name = "UiTarsParseError" as const;
  constructor(message: string) {
    super(`UiTarsParseError: ${message}`);
  }
}

// ── Allowed key names ────────────────────────────────────

/**
 * Canonical key set the UI-TARS-desktop runtime supports. Function keys are
 * F1..F12. Anything else throws — the agent has to use shell()/keyevent for
 * exotic keys.
 */
const ALLOWED_KEYS: ReadonlySet<string> = (() => {
  const fns: string[] = [];
  for (let i = 1; i <= 12; i++) fns.push(`F${i}`);
  return new Set<string>([
    "enter",
    "tab",
    "esc",
    "backspace",
    "delete",
    "up",
    "down",
    "left",
    "right",
    "space",
    ...fns,
  ]);
})();

/** Max coordinate / count value. Anything beyond is almost certainly a bug. */
const MAX_INT_VALUE = 100_000;

// ── Public API ────────────────────────────────────────────

export function parseUiTarsAction(raw: string): UiTarsAction {
  if (typeof raw !== "string") {
    throw new UiTarsParseError(`input must be a string, got ${typeof raw}`);
  }
  const text = raw.trim();
  if (text.length === 0) {
    throw new UiTarsParseError("input is empty");
  }

  const openParen = text.indexOf("(");
  if (openParen === -1) {
    throw new UiTarsParseError(`missing '(' in "${truncate(text, 60)}"`);
  }
  if (!text.endsWith(")")) {
    throw new UiTarsParseError(`missing trailing ')' in "${truncate(text, 60)}"`);
  }
  const kind = text.slice(0, openParen).trim();
  if (kind.length === 0) {
    throw new UiTarsParseError(`missing action kind before '(' in "${truncate(text, 60)}"`);
  }
  const argsRaw = text.slice(openParen + 1, text.length - 1);
  const args = tokenizeArgs(argsRaw);

  switch (kind) {
    case "click":
      return parseClickLike(kind, args);
    case "double_click":
      return parseClickLike(kind, args);
    case "right_click":
      return parseClickLike(kind, args);
    case "type": {
      const text0 = expectString(args, 0, "type");
      expectArity(kind, args, 1);
      return Object.freeze({ kind: "type" as const, text: text0 });
    }
    case "scroll": {
      const direction = expectString(args, 0, "scroll");
      const amount = expectInt(args, 1, "scroll");
      expectArity(kind, args, 2);
      if (
        direction !== "up" &&
        direction !== "down" &&
        direction !== "left" &&
        direction !== "right"
      ) {
        throw new UiTarsParseError(
          `scroll: direction must be one of "up"|"down"|"left"|"right", got ${JSON.stringify(direction)}`,
        );
      }
      return Object.freeze({ kind: "scroll" as const, direction, amount });
    }
    case "drag": {
      const x1 = expectInt(args, 0, "drag");
      const y1 = expectInt(args, 1, "drag");
      const x2 = expectInt(args, 2, "drag");
      const y2 = expectInt(args, 3, "drag");
      expectArity(kind, args, 4);
      return Object.freeze({ kind: "drag" as const, x1, y1, x2, y2 });
    }
    case "key": {
      const key = expectString(args, 0, "key");
      expectArity(kind, args, 1);
      if (!ALLOWED_KEYS.has(key)) {
        throw new UiTarsParseError(
          `key: unsupported key ${JSON.stringify(key)}. Allowed: ${[...ALLOWED_KEYS].join(", ")}`,
        );
      }
      return Object.freeze({ kind: "key" as const, key });
    }
    case "wait": {
      const ms = expectInt(args, 0, "wait");
      expectArity(kind, args, 1);
      if (ms < 0) {
        throw new UiTarsParseError(`wait: ms must be non-negative, got ${ms}`);
      }
      return Object.freeze({ kind: "wait" as const, ms });
    }
    case "screenshot":
      expectArity(kind, args, 0);
      return Object.freeze({ kind: "screenshot" as const });
    default:
      throw new UiTarsParseError(`unknown action kind ${JSON.stringify(kind)}`);
  }
}

// ── Click family helper ──────────────────────────────────

function parseClickLike(
  kind: "click" | "double_click" | "right_click",
  args: readonly RawArg[],
): UiTarsAction {
  const x = expectInt(args, 0, kind);
  const y = expectInt(args, 1, kind);
  expectArity(kind, args, 2);
  if (kind === "click") return Object.freeze({ kind: "click" as const, x, y });
  if (kind === "double_click") return Object.freeze({ kind: "double_click" as const, x, y });
  return Object.freeze({ kind: "right_click" as const, x, y });
}

// ── Tokenizer ─────────────────────────────────────────────

/**
 * Per-token shape — we lex args into either a number string or a parsed
 * string literal so the per-kind parsers can validate types separately
 * from positional arity.
 */
type RawArg =
  | { readonly type: "number"; readonly text: string }
  | { readonly type: "string"; readonly value: string };

/**
 * Tokenize args between the outer `(` and `)`. Returns an empty array on
 * empty input. Throws UiTarsParseError on malformed input (unterminated
 * string, stray comma, unrecognized token).
 */
function tokenizeArgs(argsRaw: string): readonly RawArg[] {
  const out: RawArg[] = [];
  let i = 0;
  const len = argsRaw.length;
  const skipWs = (): void => {
    while (i < len) {
      const ch = argsRaw[i];
      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
        i++;
      } else {
        break;
      }
    }
  };

  skipWs();
  if (i >= len) return Object.freeze([]);

  while (i < len) {
    skipWs();
    if (i >= len) {
      throw new UiTarsParseError("trailing comma in args list");
    }

    const ch = argsRaw[i];
    if (ch === '"') {
      // String literal: consume until unescaped closing quote.
      const startAt = i;
      i++; // skip opening quote
      let parsed = "";
      let closed = false;
      while (i < len) {
        const c = argsRaw[i];
        if (c === "\\") {
          // Escape sequence — copy the NEXT char verbatim. Only `\"` and
          // `\\` are explicitly meaningful; we still accept any escape so
          // models that emit `\n` etc. don't crash the parser.
          if (i + 1 >= len) {
            throw new UiTarsParseError(`unterminated escape at index ${startAt}`);
          }
          const next = argsRaw[i + 1] ?? "";
          if (next === "n") parsed += "\n";
          else if (next === "t") parsed += "\t";
          else if (next === "r") parsed += "\r";
          else if (next === '"') parsed += '"';
          else if (next === "\\") parsed += "\\";
          else parsed += next; // fallback: drop backslash, keep next char
          i += 2;
          continue;
        }
        if (c === '"') {
          closed = true;
          i++;
          break;
        }
        parsed += c;
        i++;
      }
      if (!closed) {
        throw new UiTarsParseError(`unterminated string literal starting at index ${startAt}`);
      }
      out.push(Object.freeze({ type: "string" as const, value: parsed }));
    } else if (ch === "-" || (ch !== undefined && ch >= "0" && ch <= "9")) {
      // Bare number — consume until comma, whitespace, or end.
      const start = i;
      if (ch === "-") i++; // leading sign
      while (i < len) {
        const c = argsRaw[i] ?? "";
        if ((c >= "0" && c <= "9") || c === ".") {
          i++;
        } else {
          break;
        }
      }
      const text = argsRaw.slice(start, i);
      if (text.length === 0 || text === "-") {
        throw new UiTarsParseError(`malformed number at index ${start}`);
      }
      out.push(Object.freeze({ type: "number" as const, text }));
    } else {
      throw new UiTarsParseError(
        `unexpected character ${JSON.stringify(ch)} at index ${i} in args list`,
      );
    }

    skipWs();
    if (i >= len) break;
    if (argsRaw[i] === ",") {
      i++;
      skipWs();
      if (i >= len) {
        throw new UiTarsParseError("trailing comma in args list");
      }
    } else {
      throw new UiTarsParseError(
        `expected ',' between args at index ${i}, got ${JSON.stringify(argsRaw[i])}`,
      );
    }
  }

  return Object.freeze(out);
}

// ── Per-arg validators ───────────────────────────────────

function expectArity(kind: string, args: readonly RawArg[], expected: number): void {
  if (args.length !== expected) {
    throw new UiTarsParseError(
      `${kind}: expected ${expected} arg${expected === 1 ? "" : "s"}, got ${args.length}`,
    );
  }
}

function expectInt(args: readonly RawArg[], idx: number, kind: string): number {
  const a = args[idx];
  if (!a) {
    throw new UiTarsParseError(`${kind}: missing arg #${idx}`);
  }
  if (a.type !== "number") {
    throw new UiTarsParseError(`${kind}: arg #${idx} must be a number, got string`);
  }
  if (a.text.includes(".")) {
    throw new UiTarsParseError(`${kind}: arg #${idx} must be an integer, got ${a.text}`);
  }
  const n = Number(a.text);
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    throw new UiTarsParseError(`${kind}: arg #${idx} is not a finite integer (${a.text})`);
  }
  if (n < -MAX_INT_VALUE || n > MAX_INT_VALUE) {
    throw new UiTarsParseError(
      `${kind}: arg #${idx} (${n}) out of range [-${MAX_INT_VALUE}, ${MAX_INT_VALUE}]`,
    );
  }
  return n;
}

function expectString(args: readonly RawArg[], idx: number, kind: string): string {
  const a = args[idx];
  if (!a) {
    throw new UiTarsParseError(`${kind}: missing arg #${idx}`);
  }
  if (a.type !== "string") {
    throw new UiTarsParseError(`${kind}: arg #${idx} must be a string literal, got bare number`);
  }
  return a.value;
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n) + "...";
}
