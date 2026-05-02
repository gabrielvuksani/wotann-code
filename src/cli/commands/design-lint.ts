/**
 * `wotann design lint` — Port B CLI.
 *
 * Lints a `design.md` token brief (parsed via design-md-spec.ts) for:
 *   1. Tokens used in code that aren't defined in the brief
 *   2. Tokens defined in the brief but not used anywhere in code
 *   3. Naming convention (kebab-case for the leaf segment)
 *   4. Color values that aren't valid CSS colors
 *
 * Pure module — accepts inputs via options object (no fs reads inside the
 * lint function itself). The CLI wrapper (lintBriefAgainstSources) is a
 * thin convenience that adds path-resolution + fs reads.
 *
 * Quality bars:
 *   QB#6 honest stubs: empty source-file list does NOT silently pass; it
 *   surfaces a warning so the user knows lint coverage is incomplete.
 *   QB#7 per-call state: every invocation builds a fresh report; nothing
 *   is cached at module scope.
 *   QB#19 zombie-instance check: this command is wired into src/index.ts
 *   and tested in tests/cli/design-lint.test.ts.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { parseDesignMdSpec, type Token, type TokenDoc } from "../../design/design-md-spec.js";

// ── Public types ─────────────────────────────────────────────────────────

export interface LintFinding {
  readonly severity: "error" | "warning";
  readonly code: string;
  readonly message: string;
  /** Absolute path or descriptive label of the file the finding refers to. */
  readonly file?: string;
  readonly line?: number;
}

export interface LintReport {
  readonly findings: readonly LintFinding[];
  readonly errorCount: number;
  readonly warningCount: number;
  readonly tokensDefined: number;
  readonly tokensUsed: number;
  readonly tokensUnused: readonly string[];
  readonly tokensUndefined: readonly string[];
}

export interface LintInput {
  readonly doc: TokenDoc;
  /** Map of file path -> file content for code lookup. */
  readonly sources: ReadonlyMap<string, string>;
}

// ── Validation: CSS color literal ────────────────────────────────────────

const HEX_RX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const RGB_RX =
  /^rgba?\(\s*[\d.]+%?\s*[, ]\s*[\d.]+%?\s*[, ]\s*[\d.]+%?(\s*[/, ]\s*[\d.]+%?)?\s*\)$/;
const HSL_RX =
  /^hsla?\(\s*[\d.]+(deg|rad|turn|grad)?\s*[, ]\s*[\d.]+%\s*[, ]\s*[\d.]+%(\s*[/, ]\s*[\d.]+%?)?\s*\)$/;

// Limited safe-set of CSS named colors. Not exhaustive — the linter is
// strict-by-default so a typo like "blcak" is caught.
const NAMED_COLORS = new Set<string>(
  (
    "transparent currentcolor inherit initial unset black white red green blue " +
    "yellow orange purple pink gray grey brown cyan magenta lime navy teal " +
    "silver gold beige ivory salmon khaki violet indigo tomato maroon olive aqua fuchsia"
  ).split(" "),
);

function isValidCssColor(v: string): boolean {
  const trimmed = v.trim().toLowerCase();
  if (HEX_RX.test(trimmed)) return true;
  if (RGB_RX.test(trimmed)) return true;
  if (HSL_RX.test(trimmed)) return true;
  if (NAMED_COLORS.has(trimmed)) return true;
  if (trimmed.startsWith("color(") && trimmed.endsWith(")")) return true;
  if (trimmed.startsWith("var(") && trimmed.endsWith(")")) return true;
  return false;
}

// ── Validation: kebab-case ──────────────────────────────────────────────

const KEBAB_RX = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

function isKebabCase(name: string): boolean {
  return KEBAB_RX.test(name);
}

// ── Source scanning ─────────────────────────────────────────────────────

function findTokenReferences(content: string): Set<string> {
  const refs = new Set<string>();
  const cssVarRx = /--((?:color|spacing|typography|radius|shadow)-[a-z0-9-]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = cssVarRx.exec(content)) !== null) {
    if (m[1]) {
      const idx = m[1].indexOf("-");
      if (idx > 0) {
        const role = m[1].slice(0, idx);
        const rest = m[1].slice(idx + 1);
        refs.add(`${role}.${rest}`);
      }
    }
  }
  const bracketRx = /(?:tokens\.|\{)\s*(color|spacing|typography|radius|shadow)\.([a-z0-9-]+)/gi;
  while ((m = bracketRx.exec(content)) !== null) {
    if (m[1] && m[2]) refs.add(`${m[1].toLowerCase()}.${m[2].toLowerCase()}`);
  }
  return refs;
}

// ── Main lint ───────────────────────────────────────────────────────────

export function lintDesignMd(input: LintInput): LintReport {
  const findings: LintFinding[] = [];
  const definedNames = new Set(input.doc.tokens.keys());
  const usedNames = new Set<string>();

  for (const [filePath, content] of input.sources) {
    const refs = findTokenReferences(content);
    for (const ref of refs) {
      usedNames.add(ref);
      if (!definedNames.has(ref)) {
        findings.push({
          severity: "error",
          code: "UNDEFINED_TOKEN",
          message: `Token \`${ref}\` is referenced but not defined in the brief`,
          file: filePath,
        });
      }
    }
  }

  const unused: string[] = [];
  for (const name of definedNames) {
    if (!usedNames.has(name)) unused.push(name);
  }
  for (const name of unused) {
    const token = input.doc.tokens.get(name);
    findings.push({
      severity: "warning",
      code: "UNUSED_TOKEN",
      message: `Token \`${name}\` is defined but not used in any scanned source file`,
      ...(token ? { line: token.line } : {}),
    });
  }

  for (const token of input.doc.tokens.values()) {
    const leaf = token.name.split(".").slice(1).join(".");
    if (!isKebabCase(leaf)) {
      findings.push({
        severity: "warning",
        code: "NAMING_CONVENTION",
        message: `Token \`${token.name}\` leaf segment must be kebab-case (got \`${leaf}\`)`,
        line: token.line,
      });
    }
  }

  for (const token of input.doc.tokens.values()) {
    if (token.role !== "color") continue;
    const v = token.value;
    if (typeof v !== "string") continue;
    if (v.trim().startsWith("{") && v.trim().endsWith("}")) continue;
    if (!isValidCssColor(v)) {
      findings.push({
        severity: "error",
        code: "INVALID_COLOR",
        message: `Token \`${token.name}\` value \`${v}\` is not a valid CSS color`,
        line: token.line,
      });
    }
  }

  if (input.sources.size === 0) {
    findings.push({
      severity: "warning",
      code: "NO_SOURCES",
      message:
        "No source files scanned — undefined/unused token rules are silently disabled. Pass a directory or file globs to enable code-vs-brief checks.",
    });
  }

  const errorCount = findings.filter((f) => f.severity === "error").length;
  const warningCount = findings.filter((f) => f.severity === "warning").length;

  return {
    findings,
    errorCount,
    warningCount,
    tokensDefined: definedNames.size,
    tokensUsed: usedNames.size,
    tokensUnused: unused,
    tokensUndefined: [...usedNames].filter((n) => !definedNames.has(n)),
  };
}

// ── Convenience: file system wrapper ────────────────────────────────────

const SCANNABLE_EXTENSIONS = new Set(
  ".ts .tsx .js .jsx .css .scss .less .vue .svelte .astro .html .md .swift .kt".split(" "),
);

function* walkSources(root: string): Generator<string> {
  if (!existsSync(root)) return;
  const stack: string[] = [root];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur) continue;
    let stats;
    try {
      stats = statSync(cur);
    } catch {
      continue;
    }
    if (stats.isDirectory()) {
      const base = cur.split("/").pop() ?? "";
      if (
        base === "node_modules" ||
        base === "dist" ||
        base === "build" ||
        base === ".git" ||
        base === ".next" ||
        base === ".wotann"
      ) {
        continue;
      }
      try {
        for (const child of readdirSync(cur)) stack.push(join(cur, child));
      } catch {
        continue;
      }
    } else if (stats.isFile()) {
      if (SCANNABLE_EXTENSIONS.has(extname(cur))) yield cur;
    }
  }
}

export function lintBriefAgainstSources(briefPath: string, sourceRoot: string): LintReport {
  const briefAbs = resolve(briefPath);
  if (!existsSync(briefAbs)) {
    throw new Error(`design.md not found: ${briefAbs}`);
  }
  const briefRaw = readFileSync(briefAbs, "utf-8");
  const doc = parseDesignMdSpec(briefRaw);
  const sources = new Map<string, string>();
  const rootAbs = resolve(sourceRoot);
  if (existsSync(rootAbs)) {
    for (const filePath of walkSources(rootAbs)) {
      try {
        sources.set(filePath, readFileSync(filePath, "utf-8"));
      } catch {
        // Unreadable files (perms, broken symlinks) silently skipped.
      }
    }
  }
  return lintDesignMd({ doc, sources });
}

export function formatLintReport(report: LintReport): string {
  const out: string[] = [];
  out.push(`design.md lint: ${report.errorCount} error(s), ${report.warningCount} warning(s)`);
  out.push(
    `  Defined: ${report.tokensDefined}  Used: ${report.tokensUsed}  Unused: ${report.tokensUnused.length}  Undefined: ${report.tokensUndefined.length}`,
  );
  if (report.findings.length === 0) {
    out.push("  (no issues found)");
    return out.join("\n");
  }
  for (const f of report.findings) {
    const prefix = f.severity === "error" ? "ERROR" : "WARN ";
    const loc = f.file ? ` ${f.file}` : "";
    const line = typeof f.line === "number" && f.line > 0 ? `:${f.line}` : "";
    out.push(`  ${prefix} ${f.code}${loc}${line} — ${f.message}`);
  }
  return out.join("\n");
}

export type { Token, TokenDoc };
