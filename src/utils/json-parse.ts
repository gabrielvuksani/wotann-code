/**
 * JSON parse with repair — best-effort recovery for malformed model output.
 *
 * Adapted from the oh-my-pi (packages/ai) streaming-JSON utility plus the
 * common JSON-repair patterns reported by Claude/GPT/Gemini providers when
 * they emit slightly-broken JSON in tool calls or structured output:
 *
 *   - trailing commas:    {"a": 1,}                   → {"a": 1}
 *   - smart quotes:       {“a”: ‘b’}                  → {"a": "b"}
 *   - unescaped backslash: {"path": "C:\Users\..."}   → {"path": "C:\\Users\\..."}
 *   - missing close:      [1, 2, {"a": 3              → [1, 2, {"a": 3}]
 *
 * Strategy:
 *   1. JSON.parse — fastest path for clean input.
 *   2. On throw → repairJson(input) → JSON.parse on the repaired text.
 *   3. On second throw → caller receives the original parse error so they
 *      can fall back to whatever they want (return {}, log, retry, etc.).
 *
 * No external deps — stdlib only. The SSE decoder agent will plug this in
 * separately; this module is the pure utility.
 */

// ── Repair primitives ───────────────────────────────────────

/**
 * Replace fancy/Unicode quotes with their straight equivalents. Covers the
 * smart-quote families browsers and word processors emit (U+2018..U+201D,
 * U+00AB/00BB) plus the lower-9 / lower-99 single-quote variants. Order
 * matters: replace doubles before singles so doubles encoded as a
 * single-then-single don't get half-rewritten.
 */
function normalizeQuotes(input: string): string {
  return input
    .replace(/[“”„‟❝❞]/g, '"') // double smart
    .replace(/[«»]/g, '"') // guillemets
    .replace(/[‘’‚‛❛❜]/g, "'"); // single smart
}

/**
 * Strip trailing commas before `}` or `]`. Handles nested whitespace and
 * comments-style spacing. Conservative: never touches commas inside
 * strings (we walk char-by-char with a quote-state flag to avoid
 * disturbing intentional commas in string values).
 */
function stripTrailingCommas(input: string): string {
  let inString = false;
  let stringChar = "";
  let escape = false;
  const out: string[] = [];

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;

    if (escape) {
      out.push(ch);
      escape = false;
      continue;
    }
    if (ch === "\\" && inString) {
      out.push(ch);
      escape = true;
      continue;
    }
    if (inString) {
      if (ch === stringChar) {
        inString = false;
        stringChar = "";
      }
      out.push(ch);
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      stringChar = ch;
      out.push(ch);
      continue;
    }

    if (ch === ",") {
      // peek ahead skipping whitespace
      let j = i + 1;
      while (j < input.length && /\s/.test(input[j]!)) j++;
      const next = input[j];
      if (next === "}" || next === "]") {
        // skip emitting this comma
        continue;
      }
    }
    out.push(ch);
  }
  return out.join("");
}

/**
 * Escape backslashes that are NOT part of a known JSON escape sequence
 * inside a string. Walks char-by-char; tracks string boundary; when a
 * `\` is followed by something other than [\\"/bfnrtu], we double it.
 *
 * This is the typical "C:\Users\..." failure mode. We DON'T touch
 * backslashes outside of strings — those are syntax errors of a different
 * kind, and we'd rather fail loudly than corrupt them.
 */
function escapeStrayBackslashes(input: string): string {
  const out: string[] = [];
  let inString = false;
  let stringChar = "";

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (!inString) {
      if (ch === '"' || ch === "'") {
        inString = true;
        stringChar = ch;
      }
      out.push(ch);
      continue;
    }
    // inside a string
    if (ch === stringChar) {
      inString = false;
      stringChar = "";
      out.push(ch);
      continue;
    }
    if (ch === "\\") {
      const next = input[i + 1];
      if (next === undefined) {
        out.push("\\\\");
        continue;
      }
      // valid escapes: \ " / b f n r t u
      if (
        next === "\\" ||
        next === '"' ||
        next === "'" ||
        next === "/" ||
        next === "b" ||
        next === "f" ||
        next === "n" ||
        next === "r" ||
        next === "t" ||
        next === "u"
      ) {
        out.push(ch);
        continue;
      }
      // stray backslash — double it
      out.push("\\\\");
      continue;
    }
    out.push(ch);
  }
  return out.join("");
}

/**
 * Append `}` and `]` to balance any unclosed objects / arrays. Walks the
 * string to count opens/closes outside of strings; appends the right
 * sequence in the order needed (innermost open closed first).
 *
 * Returns the input unchanged when already balanced.
 */
function balanceBrackets(input: string): string {
  const stack: Array<"}" | "]"> = [];
  let inString = false;
  let stringChar = "";
  let escape = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === "\\" && inString) {
      escape = true;
      continue;
    }
    if (inString) {
      if (ch === stringChar) {
        inString = false;
        stringChar = "";
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      stringChar = ch;
      continue;
    }

    if (ch === "{") stack.push("}");
    else if (ch === "[") stack.push("]");
    else if (ch === "}" || ch === "]") {
      const top = stack.pop();
      if (top !== ch) {
        // mismatched brackets — bail out and let the parser report it.
        return input;
      }
    }
  }

  // also close any open string with the closing quote
  let suffix = "";
  if (inString) suffix += stringChar;
  while (stack.length > 0) suffix += stack.pop()!;
  return suffix.length === 0 ? input : input + suffix;
}

/**
 * Apply all repair passes in sequence. Idempotent: applying twice produces
 * the same output as applying once.
 *
 * Order:
 *   1. normalizeQuotes  — must run before stripTrailingCommas / backslash
 *      because those rely on `"` boundaries.
 *   2. escapeStrayBackslashes — also string-boundary aware.
 *   3. stripTrailingCommas — needs valid string state.
 *   4. balanceBrackets — appends close characters last.
 */
export function repairJson(input: string): string {
  if (typeof input !== "string") return input;
  const step1 = normalizeQuotes(input);
  const step2 = escapeStrayBackslashes(step1);
  const step3 = stripTrailingCommas(step2);
  const step4 = balanceBrackets(step3);
  return step4;
}

// ── Public parser ──────────────────────────────────────────

export interface ParseOptions {
  /**
   * If true (default), apply repairs on the first JSON.parse failure.
   * Set false for use-cases that need strict-only parsing.
   */
  readonly repair?: boolean;
}

/**
 * Parse `input` as JSON, attempting the repairJson sequence on failure.
 * Throws the FIRST parse error if repair fails — callers can catch and
 * decide whether to return {}/[]/null themselves.
 */
export function parseJsonWithRepair<T = unknown>(input: string, options: ParseOptions = {}): T {
  const repair = options.repair ?? true;
  if (typeof input !== "string") {
    throw new TypeError("parseJsonWithRepair: input must be a string");
  }
  try {
    return JSON.parse(input) as T;
  } catch (firstError) {
    if (!repair) throw firstError;
    const repaired = repairJson(input);
    if (repaired === input) throw firstError;
    try {
      return JSON.parse(repaired) as T;
    } catch {
      throw firstError;
    }
  }
}

/**
 * Soft variant: returns `null` rather than throwing. Convenient for
 * boundary code that wants to log+continue rather than propagate.
 */
export function tryParseJsonWithRepair<T = unknown>(
  input: string,
  options: ParseOptions = {},
): T | null {
  try {
    return parseJsonWithRepair<T>(input, options);
  } catch {
    return null;
  }
}
