/**
 * TTSR Rule - canonical shape + factory + markdown front-matter parser.
 *
 * Mirrors the oh-my-pi `Rule` capability (rule.ts) and the canonical
 * `ttsr-condition` / `ttsr-scope` front-matter keys, but lives in
 * WOTANN as a tiny, dependency-free runtime primitive.
 *
 * A `TTSRRule` is the structured form of an interrupt: when a
 * streaming model produces a token that matches `condition` AND the
 * current stream context matches `scope`, the orchestrator aborts
 * the turn and injects `body` as a system reminder.
 *
 * This file is PURE. It does not touch streams; see ttsr-runner.ts
 * for the per-token evaluation logic and ttsr.ts (middleware) for
 * the orchestrator-facing wire.
 */

import { isReachableScope, type ScopeFilter } from "./ttsr-scope.js";

/**
 * A single TTSR rule.
 *
 * - `id` is the stable identity used for one-shot bookkeeping. It
 *   should be globally unique within a session (use file path,
 *   slug, or hash).
 * - `condition` is the RegExp tested against the streaming buffer
 *   for the matching scope. Always non-global so `RegExp.test`
 *   stays stateless.
 * - `scope` restricts which stream kinds + tool calls the rule
 *   listens to (see `ttsr-scope.ts`). Default permissive value is
 *   `"any"` if the caller does not specify.
 * - `body` is the injection text. The orchestrator wraps this in
 *   a `<system-reminder>` block at retry time.
 * - `oneShot` (optional, default true). When true, the rule fires
 *   AT MOST once per session - the runner enforces this via
 *   `acknowledgeFired`. When false, the rule may fire repeatedly.
 */
export interface TTSRRule {
  readonly id: string;
  readonly condition: RegExp;
  readonly scope: ScopeFilter;
  readonly body: string;
  readonly oneShot?: boolean;
}

/**
 * Options to `createTTSRRule`. Mirrors `TTSRRule` but accepts string
 * conditions and an optional default scope.
 */
export interface CreateTTSRRuleOptions {
  readonly id: string;
  readonly condition: RegExp | string;
  readonly scope?: ScopeFilter;
  readonly body: string;
  readonly oneShot?: boolean;
  /** Regex flags when `condition` is a string. Default: no flags. */
  readonly flags?: string;
}

/**
 * Build a `TTSRRule` from a partial input, validating every field.
 *
 * Throws on invalid input - TTSR rules are not the place to fail
 * silently. A malformed regex, an empty body, an unreachable scope,
 * or an empty id all indicate a configuration bug that the caller
 * needs to fix.
 */
export function createTTSRRule(opts: CreateTTSRRuleOptions): TTSRRule {
  const id = (opts.id ?? "").trim();
  if (id.length === 0) {
    throw new Error("TTSR rule id must be a non-empty string");
  }

  const body = opts.body ?? "";
  if (typeof body !== "string" || body.trim().length === 0) {
    throw new Error(`TTSR rule '${id}' must have a non-empty body`);
  }

  // Normalize condition: regex passthrough; string compiles to RegExp.
  // We strip the `g` flag because TTSR uses `RegExp.test`, and a sticky
  // global state would make matches non-idempotent across calls.
  let condition: RegExp;
  if (opts.condition instanceof RegExp) {
    const flags = opts.condition.flags.replace(/g/g, "");
    condition = new RegExp(opts.condition.source, flags);
  } else if (typeof opts.condition === "string") {
    const flags = (opts.flags ?? "").replace(/g/g, "");
    try {
      condition = new RegExp(opts.condition, flags);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`TTSR rule '${id}' has invalid regex: ${msg}`);
    }
  } else {
    throw new Error(`TTSR rule '${id}' condition must be a RegExp or non-empty string`);
  }

  const scope: ScopeFilter = opts.scope ?? "any";
  if (!isReachableScope(scope)) {
    throw new Error(`TTSR rule '${id}' scope is unreachable (no tokens matched): '${scope}'`);
  }

  const oneShot = opts.oneShot ?? true;

  return {
    id,
    condition,
    scope,
    body,
    oneShot,
  };
}

/**
 * Front-matter shape we accept in markdown rule files.
 *
 * Two equivalent forms are recognized:
 *
 *   ---
 *   id: no-todos
 *   ttsr-condition: /TODO|FIXME/
 *   ttsr-scope: text, tool:edit(*.{ts,tsx})
 *   ---
 *   Stop writing TODOs. Implement the behavior or remove the line.
 *
 * And the snake_case variants `ttsr_condition` / `ttsr_scope`.
 */
interface FrontMatter {
  readonly id?: string;
  readonly oneShot?: boolean;
  readonly condition?: string;
  readonly scope?: string;
  readonly body: string;
}

/**
 * Slug a markdown filename or first-line heading into a rule id.
 *
 * Lowercases, replaces non-word runs with `-`, trims leading/trailing
 * separators. Returns empty string for empty input.
 */
function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/\.(md|mdc|markdown)$/i, "")
    .replace(/[^\w]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Strip `/.../flags` regex literal wrappers if present, returning
 * { source, flags }. If the value does not look like a regex literal
 * we pass it through as the source with empty flags.
 */
function parseRegexLiteral(value: string): { source: string; flags: string } | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  const m = /^\/(.+)\/([a-z]*)$/i.exec(trimmed);
  if (m && typeof m[1] === "string") {
    return { source: m[1], flags: m[2] ?? "" };
  }
  return { source: trimmed, flags: "" };
}

/**
 * Tiny YAML-ish front-matter reader. We do NOT depend on a YAML lib.
 * The keys we accept are simple scalars (string / boolean) and we
 * trim/unquote them by hand. Anything that looks like a list value
 * (joined with `, `) is preserved as a single string and forwarded
 * to the scope tokenizer which already understands commas.
 */
function readFrontMatter(text: string): FrontMatter | undefined {
  // Markdown front-matter delimited by `---` on its own line.
  const m = /^---\s*\n([\s\S]*?)\n---\s*\n?/.exec(text);
  if (!m) {
    return undefined;
  }

  const head = m[1] ?? "";
  const body = text.slice(m[0].length).trim();
  const map: Record<string, string> = {};

  for (const rawLine of head.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    let val = line.slice(idx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    map[key] = val;
  }

  const conditionVal =
    map["ttsr-condition"] ??
    map["ttsr_condition"] ??
    map["condition"] ??
    map["ttsr_trigger"] ??
    undefined;

  const scopeVal = map["ttsr-scope"] ?? map["ttsr_scope"] ?? map["scope"] ?? undefined;

  const idVal = map["id"] ?? map["name"] ?? undefined;
  const oneShotRaw = map["one-shot"] ?? map["oneshot"] ?? map["one_shot"];
  const oneShot =
    typeof oneShotRaw === "string"
      ? !["false", "no", "0", "off"].includes(oneShotRaw.toLowerCase())
      : undefined;

  return {
    ...(idVal !== undefined ? { id: idVal } : {}),
    ...(oneShot !== undefined ? { oneShot } : {}),
    ...(conditionVal !== undefined ? { condition: conditionVal } : {}),
    ...(scopeVal !== undefined ? { scope: scopeVal } : {}),
    body,
  };
}

/**
 * Parse a markdown rule file into a TTSRRule, or `null` if the text
 * does not declare TTSR front-matter (no `---` block, or no
 * `ttsr-condition` key).
 *
 * `fallbackId` is used when the front-matter omits an `id`. Typical
 * callers pass the source filename.
 *
 * Validation errors throw - same contract as `createTTSRRule`.
 */
export function parseRuleFromMarkdown(text: string, fallbackId = ""): TTSRRule | null {
  if (typeof text !== "string" || text.trim().length === 0) {
    return null;
  }

  const fm = readFrontMatter(text);
  if (!fm) return null;
  if (typeof fm.condition !== "string" || fm.condition.trim().length === 0) {
    return null;
  }
  if (typeof fm.body !== "string" || fm.body.trim().length === 0) {
    return null;
  }

  const literal = parseRegexLiteral(fm.condition);
  if (!literal) return null;

  const idSource = fm.id ?? fallbackId;
  const id = slugify(idSource);
  if (id.length === 0) {
    throw new Error("TTSR markdown rule needs an `id:` in front-matter or a non-empty fallbackId");
  }

  return createTTSRRule({
    id,
    condition: literal.source,
    flags: literal.flags,
    scope: fm.scope ?? "any",
    body: fm.body,
    ...(fm.oneShot !== undefined ? { oneShot: fm.oneShot } : {}),
  });
}

/**
 * Round-trip helper: serialise a TTSRRule back to markdown
 * front-matter. Used by the runner for `mem_save` snapshots and
 * by tests for parse/serialise symmetry.
 */
export function serializeRuleToMarkdown(rule: TTSRRule): string {
  const flags = rule.condition.flags;
  const source = rule.condition.source;
  const conditionLiteral = flags ? `/${source}/${flags}` : `/${source}/`;
  const lines: string[] = [
    "---",
    `id: ${rule.id}`,
    `ttsr-condition: ${conditionLiteral}`,
    `ttsr-scope: ${rule.scope}`,
  ];
  if (rule.oneShot === false) {
    lines.push("one-shot: false");
  }
  lines.push("---", "", rule.body);
  return lines.join("\n");
}
