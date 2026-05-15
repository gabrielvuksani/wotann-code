/**
 * TTSR Scope filter parsing + matching.
 *
 * Port of oh-my-pi's stream-scope filter:
 *   - packages/coding-agent/src/capability/rule.ts  (quote/brace-aware tokenizer)
 *   - packages/coding-agent/src/export/ttsr.ts      (TtsrScope + parseToolScopeToken)
 *
 * A ScopeFilter restricts WHEN a TTSR rule may fire during a streamed
 * model turn. The rule only triggers when the current stream context
 * matches its scope, so a rule scoped to `tool:edit(*.ts)` will not
 * fire while the model is producing prose, thinking text, or arguments
 * for a `write` tool call on a `*.md` file.
 *
 * This file is intentionally PURE — it builds matcher predicates and
 * answers boolean questions. It does not touch streams, providers, or
 * the orchestrator. Wiring lives in `ttsr-runner.ts` and (further out)
 * `src/middleware/ttsr.ts`.
 */

/**
 * Stream context kind associated with the chunk currently being
 * inspected. The orchestrator labels each delta with one of these
 * before handing it to the runner.
 */
export type StreamKind = "text" | "thinking" | "tool";

/**
 * Context about the current stream chunk. Tool deltas carry the tool
 * name and (optionally) a `toolInput` partial — file paths are read
 * out of `toolInput.path`, `toolInput.paths`, `toolInput.file_path`,
 * or `toolInput.files[]` so we accept the common provider shapes.
 */
export interface StreamContext {
  readonly kind: StreamKind;
  readonly toolName?: string;
  readonly toolInput?: Record<string, unknown>;
  /** Optional file paths if the orchestrator pre-extracted them. */
  readonly filePaths?: readonly string[];
}

/**
 * Tokens accepted in a scope filter string:
 *
 *   "any"                  - every stream kind
 *   "text"                 - assistant prose
 *   "thinking"             - chain-of-thought / reasoning channel
 *   "tool"                 - any tool call (no name/path filter)
 *   "tool:<name>"          - only the named tool
 *   "tool:<name>(<glob>)"  - only the named tool with matching file path
 *
 * Multi-token scopes are valid too: `"text, tool:write(*.{ts,tsx})"`
 * - the tokenizer in `parseScope` is quote / brace / bracket aware so
 * the comma inside `*.{ts,tsx}` does NOT split the token.
 */
export type ScopeFilter = string;

export type ParsedScopeTokenKind = "any" | "text" | "thinking" | "tool";

/**
 * One parsed token in a (possibly multi-token) scope filter.
 *
 * `kind: "tool"` is the only kind that carries a name or a glob.
 */
export interface ParsedScopeToken {
  readonly kind: ParsedScopeTokenKind;
  readonly raw: string;
  readonly toolName?: string;
  readonly glob?: string;
}

export interface ParsedScope {
  readonly raw: string;
  readonly tokens: readonly ParsedScopeToken[];
  /** True iff the scope is reachable at all (has at least one valid token). */
  readonly reachable: boolean;
}

/**
 * Quote-, paren-, bracket-, and brace-aware split on `,`.
 *
 * Mirrors oh-my-pi rule.ts splitScopeTokens so that scope strings such
 * as `"tool:write(*.{ts,tsx}), text"` parse as two tokens, not three.
 *
 * Returns trimmed, non-empty tokens preserving original order.
 */
export function splitScopeTokens(value: string): readonly string[] {
  const tokens: string[] = [];
  let current = "";
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let quote: '"' | "'" | undefined;

  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (quote) {
      current += char;
      if (char === quote && value[i - 1] !== "\\") {
        quote = undefined;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char as '"' | "'";
      current += char;
      continue;
    }
    if (char === "(") {
      parenDepth++;
      current += char;
      continue;
    }
    if (char === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      current += char;
      continue;
    }
    if (char === "[") {
      bracketDepth++;
      current += char;
      continue;
    }
    if (char === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      current += char;
      continue;
    }
    if (char === "{") {
      braceDepth++;
      current += char;
      continue;
    }
    if (char === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      current += char;
      continue;
    }
    if (char === "," && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      const token = current.trim();
      if (token.length > 0) tokens.push(token);
      current = "";
      continue;
    }
    current += char;
  }

  const tail = current.trim();
  if (tail.length > 0) tokens.push(tail);

  return tokens;
}

/**
 * Parse a single token such as:
 *   "text"                   -> { kind: "text" }
 *   "thinking"               -> { kind: "thinking" }
 *   "any"                    -> { kind: "any" }
 *   "tool"                   -> { kind: "tool" }
 *   "tool:edit"              -> { kind: "tool", toolName: "edit" }
 *   "tool:edit(*.ts)"        -> { kind: "tool", toolName: "edit", glob: "*.ts" }
 *   "tool:write(*.{ts,tsx})" -> { kind: "tool", toolName: "write", glob: "*.{ts,tsx}" }
 *
 * Returns `undefined` for malformed tokens - callers treat that as
 * "skip and warn", never as "match everything".
 */
function parseScopeToken(token: string): ParsedScopeToken | undefined {
  const trimmed = token.trim();
  if (trimmed.length === 0) return undefined;
  const lower = trimmed.toLowerCase();

  if (lower === "any" || lower === "*") {
    return { kind: "any", raw: trimmed };
  }
  if (lower === "text") {
    return { kind: "text", raw: trimmed };
  }
  if (lower === "thinking") {
    return { kind: "thinking", raw: trimmed };
  }
  if (lower === "tool" || lower === "toolcall") {
    return { kind: "tool", raw: trimmed };
  }

  // tool:<name> or tool:<name>(<glob>)
  // Be permissive about tool-name characters: dashes, underscores,
  // digits, dots are all valid (Claude tools include `str_replace_editor`,
  // `bash`, `web_search` etc.).
  const re = /^tool:([A-Za-z0-9_.\-]+)(?:\(([^)]*)\))?$/;
  const m = re.exec(trimmed);
  if (m) {
    const name = m[1]?.trim().toLowerCase();
    const glob = m[2]?.trim();
    if (!name) return undefined;
    return {
      kind: "tool",
      raw: trimmed,
      toolName: name,
      ...(glob && glob.length > 0 ? { glob } : {}),
    };
  }

  return undefined;
}

/**
 * Parse a `ScopeFilter` string into a structured `ParsedScope`.
 *
 * - Empty or all-whitespace input -> `reachable: false` with no tokens.
 * - Unknown / malformed tokens are dropped silently (the runner can
 *   surface a warning if it wants to).
 * - Multi-token scopes are UNIONed at match time: any one match -> true.
 */
export function parseScope(s: ScopeFilter | undefined | null): ParsedScope {
  const raw = typeof s === "string" ? s : "";
  if (raw.trim().length === 0) {
    return { raw, tokens: [], reachable: false };
  }

  const rawTokens = splitScopeTokens(raw);
  const tokens: ParsedScopeToken[] = [];
  for (const rt of rawTokens) {
    const parsed = parseScopeToken(rt);
    if (parsed) tokens.push(parsed);
  }

  return {
    raw,
    tokens,
    reachable: tokens.length > 0,
  };
}

/**
 * Minimal glob -> RegExp compiler.
 *
 * Supports:
 *   *         - any chars except `/`
 *   **        - any chars including `/`
 *   ?         - single char
 *   {a,b,c}   - alternation
 *   [abc]     - character class (passthrough - escapes other regex
 *                meta so character classes are left intact)
 *
 * No external dependency. The wider oh-my-pi implementation uses
 * `Bun.Glob`; we cannot depend on Bun in node, so this minimal compiler
 * covers every glob shape the rule frontmatter is realistically going
 * to carry: `*.ts`, `src/**\/*.tsx`, `*.{ts,tsx}`, `lib/?.js`.
 */
function globToRegExp(glob: string): RegExp {
  let out = "^";
  let i = 0;
  let inClass = false;
  let braceDepth = 0;

  while (i < glob.length) {
    const c = glob[i];
    if (inClass) {
      if (c === "]") {
        inClass = false;
        out += "]";
        i++;
        continue;
      }
      out += c;
      i++;
      continue;
    }
    if (c === "[") {
      inClass = true;
      out += "[";
      i++;
      continue;
    }
    if (c === "{") {
      braceDepth++;
      out += "(?:";
      i++;
      continue;
    }
    if (c === "}") {
      if (braceDepth > 0) {
        braceDepth--;
        out += ")";
      } else {
        out += "\\}";
      }
      i++;
      continue;
    }
    if (c === "," && braceDepth > 0) {
      out += "|";
      i++;
      continue;
    }
    if (c === "*") {
      if (glob[i + 1] === "*") {
        out += ".*";
        i += 2;
        // optional separator after `**/`
        if (glob[i] === "/") {
          i++;
        }
        continue;
      }
      out += "[^/]*";
      i++;
      continue;
    }
    if (c === "?") {
      out += "[^/]";
      i++;
      continue;
    }
    // escape regex metas
    if (/[.+^$()|\\]/.test(c ?? "")) {
      out += "\\" + c;
      i++;
      continue;
    }
    out += c ?? "";
    i++;
  }

  out += "$";
  return new RegExp(out);
}

function normalizePath(p: string): string {
  return p.replaceAll("\\", "/");
}

/**
 * Pull candidate file paths from a tool input bag. Accepts the
 * common shapes used by tool calls across providers:
 *   { path: "src/a.ts" }
 *   { file_path: "src/a.ts" }
 *   { paths: ["src/a.ts", "src/b.ts"] }
 *   { files: [{ path: "src/a.ts" }] }
 *
 * Anything that does not look like a string path is ignored.
 */
export function extractFilePaths(ctx: StreamContext): readonly string[] {
  if (ctx.filePaths && ctx.filePaths.length > 0) return ctx.filePaths;
  const input = ctx.toolInput;
  if (!input || typeof input !== "object") return [];
  const out: string[] = [];

  const single = (input as Record<string, unknown>)["path"];
  if (typeof single === "string" && single.length > 0) out.push(single);

  const filePath = (input as Record<string, unknown>)["file_path"];
  if (typeof filePath === "string" && filePath.length > 0) out.push(filePath);

  const many = (input as Record<string, unknown>)["paths"];
  if (Array.isArray(many)) {
    for (const p of many) {
      if (typeof p === "string" && p.length > 0) out.push(p);
    }
  }

  const files = (input as Record<string, unknown>)["files"];
  if (Array.isArray(files)) {
    for (const entry of files) {
      if (typeof entry === "string" && entry.length > 0) {
        out.push(entry);
        continue;
      }
      if (entry && typeof entry === "object") {
        const p = (entry as Record<string, unknown>)["path"];
        if (typeof p === "string" && p.length > 0) out.push(p);
      }
    }
  }

  return out;
}

/**
 * Test whether a parsed scope matches the supplied stream context.
 *
 * Multi-token scopes are UNIONed - a single token match returns true.
 * `kind: "any"` always returns true. An unreachable scope (no tokens)
 * returns false: callers must default to a sentinel like `"any"` if
 * they want a permissive default.
 */
export function matchScope(
  scope: ScopeFilter | ParsedScope | undefined | null,
  ctx: StreamContext,
): boolean {
  const parsed: ParsedScope =
    scope && typeof scope === "object" && "tokens" in scope ? scope : parseScope(scope ?? "");

  if (!parsed.reachable) return false;

  for (const token of parsed.tokens) {
    if (token.kind === "any") return true;

    if (token.kind === "text") {
      if (ctx.kind === "text") return true;
      continue;
    }

    if (token.kind === "thinking") {
      if (ctx.kind === "thinking") return true;
      continue;
    }

    if (token.kind === "tool") {
      if (ctx.kind !== "tool") continue;

      // `tool` bare -> match any tool
      if (!token.toolName) return true;

      const ctxToolName = ctx.toolName?.trim().toLowerCase();
      if (token.toolName !== ctxToolName) continue;

      // No glob constraint -> name match is sufficient
      if (!token.glob) return true;

      const paths = extractFilePaths(ctx);
      if (paths.length === 0) continue;

      const re = globToRegExp(token.glob);
      for (const p of paths) {
        const norm = normalizePath(p);
        if (re.test(norm)) return true;
        // also match against the basename - `*.ts` should match
        // `src/a.ts` (which it does because of the `**` desugar in
        // our compiler), AND should match `a.ts` passed as basename.
        const slash = norm.lastIndexOf("/");
        if (slash !== -1) {
          const base = norm.slice(slash + 1);
          if (re.test(base)) return true;
        }
      }
      continue;
    }
  }

  return false;
}

/**
 * Convenience for tests + downstream wires that have a raw scope string.
 *
 * Returns true if at least one parsed token reaches some stream kind.
 */
export function isReachableScope(s: ScopeFilter | undefined | null): boolean {
  return parseScope(s ?? "").reachable;
}
