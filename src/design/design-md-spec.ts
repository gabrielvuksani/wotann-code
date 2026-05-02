/**
 * design.md spec — typed token document parser (Port B).
 *
 * Distinct from `designmd-parser.ts` (free-form rationale prose) and
 * `design-tokens-parser.ts` (W3C DTCG handoff bundles): this module
 * implements a *strict* design-token brief format with TYPED tokens
 * categorized by role (color, spacing, typography, radius, shadow).
 *
 * Format:
 *
 *   ---
 *   tokens:
 *     color:
 *       primary: "#1A1C1E"
 *       accent: "rgb(123, 45, 67)"
 *     spacing:
 *       sm: "8px"
 *       md: "16px"
 *     typography:
 *       h1: { fontFamily: "Inter", fontSize: "32px", fontWeight: 700 }
 *     radius:
 *       sm: "4px"
 *     shadow:
 *       low: "0 1px 2px rgba(0,0,0,0.05)"
 *   ---
 *
 *   ## Rationale
 *   Plain markdown documenting *why* the tokens exist.
 *
 * Pure module — accepts a string, returns an immutable AST. No I/O.
 *
 * Quality bars upheld:
 *   QB#6 honest stubs: malformed YAML throws (caller catches and reports
 *   with line context). No silent "empty doc" fallback.
 *   QB#7 per-call state: every parse returns a fresh TokenDoc. No cache.
 */

import YAML from "yaml";

// ── Public types ─────────────────────────────────────────────────────────

/**
 * Token roles. Each role has its own validation rules in the linter:
 *   color → must be a valid CSS color literal
 *   spacing → must be a length (px, rem, em, vh, vw, %)
 *   typography → must be an object with a non-empty fontFamily or fontSize
 *   radius → must be a length
 *   shadow → must be a non-empty shadow string
 */
export type TokenRole = "color" | "spacing" | "typography" | "radius" | "shadow";

export interface TypographyValue {
  readonly fontFamily?: string;
  readonly fontSize?: string;
  readonly fontWeight?: string | number;
  readonly lineHeight?: string | number;
  readonly letterSpacing?: string;
}

export type TokenValue = string | TypographyValue;

export interface Token {
  readonly name: string;
  readonly role: TokenRole;
  readonly value: TokenValue;
  /** 1-indexed line number where this token's key appears in the source. */
  readonly line: number;
}

export interface TokenDoc {
  readonly tokens: ReadonlyMap<string, Token>;
  readonly sections: readonly Section[];
  readonly raw: string;
}

export interface Section {
  readonly title: string;
  readonly body: string;
  readonly line: number;
}

// ── Constants ────────────────────────────────────────────────────────────

const FRONTMATTER_FENCE = "---";
const TOKEN_ROLES: readonly TokenRole[] = ["color", "spacing", "typography", "radius", "shadow"];

// ── Helpers ──────────────────────────────────────────────────────────────

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function splitFrontmatter(raw: string): { yaml: string; body: string; bodyStartLine: number } {
  const lines = raw.split(/\r?\n/);
  if (lines[0]?.trim() !== FRONTMATTER_FENCE) {
    return { yaml: "", body: raw, bodyStartLine: 1 };
  }
  let endIdx = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i]?.trim() === FRONTMATTER_FENCE) {
      endIdx = i;
      break;
    }
  }
  if (endIdx === -1) {
    throw new Error("design.md: opening --- fence has no matching closing fence");
  }
  const yaml = lines.slice(1, endIdx).join("\n");
  const body = lines.slice(endIdx + 1).join("\n");
  return { yaml, body, bodyStartLine: endIdx + 2 };
}

function findKeyLine(yaml: string, dotPath: readonly string[]): number {
  // Best-effort: walks the YAML text looking for nested keys at indent
  // boundaries. Returns 1 when the path can't be located. The result is
  // a *display* aid (lint messages); never used for control flow.
  const lines = yaml.split(/\r?\n/);
  let depth = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    const expected = dotPath[depth];
    if (!expected) return 1;
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx <= 0) continue;
    const key = trimmed.slice(0, colonIdx).trim();
    const expectedIndent = depth * 2;
    if (key === expected && indent === expectedIndent) {
      depth += 1;
      if (depth === dotPath.length) return i + 2; // +2 for '---' fence + 1-indexed
    }
  }
  return 1;
}

function parseSections(body: string, bodyStartLine: number): readonly Section[] {
  const lines = body.split(/\r?\n/);
  const sections: Section[] = [];
  let current: { title: string; line: number; bodyLines: string[] } | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const headerMatch = line.match(/^##\s+(.+?)\s*$/);
    if (headerMatch) {
      if (current) {
        sections.push({
          title: current.title,
          body: current.bodyLines.join("\n").trim(),
          line: current.line,
        });
      }
      current = { title: headerMatch[1] ?? "", line: bodyStartLine + i, bodyLines: [] };
    } else if (current) {
      current.bodyLines.push(line);
    }
  }
  if (current) {
    sections.push({
      title: current.title,
      body: current.bodyLines.join("\n").trim(),
      line: current.line,
    });
  }
  return sections;
}

function coerceTypography(v: unknown): TypographyValue | null {
  if (!isObject(v)) return null;
  const out: TypographyValue = {
    ...(typeof v["fontFamily"] === "string" ? { fontFamily: v["fontFamily"] } : {}),
    ...(typeof v["fontSize"] === "string" ? { fontSize: v["fontSize"] } : {}),
    ...(typeof v["fontWeight"] === "string" || typeof v["fontWeight"] === "number"
      ? { fontWeight: v["fontWeight"] as string | number }
      : {}),
    ...(typeof v["lineHeight"] === "string" || typeof v["lineHeight"] === "number"
      ? { lineHeight: v["lineHeight"] as string | number }
      : {}),
    ...(typeof v["letterSpacing"] === "string" ? { letterSpacing: v["letterSpacing"] } : {}),
  };
  return out;
}

function extractTokens(parsed: unknown, yaml: string): ReadonlyMap<string, Token> {
  const out = new Map<string, Token>();
  if (!isObject(parsed)) return out;
  const tokensNode = parsed["tokens"];
  if (!isObject(tokensNode)) return out;
  for (const role of TOKEN_ROLES) {
    const roleNode = tokensNode[role];
    if (!isObject(roleNode)) continue;
    for (const [key, rawValue] of Object.entries(roleNode)) {
      const fullName = `${role}.${key}`;
      const line = findKeyLine(yaml, ["tokens", role, key]);
      let value: TokenValue | null = null;
      if (role === "typography") {
        value = coerceTypography(rawValue);
        if (!value) continue;
      } else if (typeof rawValue === "string") {
        value = rawValue;
      } else if (typeof rawValue === "number") {
        // Numeric spacing/radius — coerce to "{n}px" for downstream consumers.
        value = `${rawValue}px`;
      } else {
        continue;
      }
      out.set(fullName, { name: fullName, role, value, line });
    }
  }
  return out;
}

// ── Public API ───────────────────────────────────────────────────────────

/**
 * Parse a design.md source string into a typed TokenDoc. Throws on
 * malformed YAML; returns a doc with empty tokens map when no
 * frontmatter is present.
 */
export function parseDesignMdSpec(raw: string): TokenDoc {
  const { yaml, body, bodyStartLine } = splitFrontmatter(raw);
  let parsed: unknown = {};
  if (yaml.trim().length > 0) {
    try {
      parsed = YAML.parse(yaml);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`design.md: invalid YAML frontmatter — ${msg}`);
    }
  }
  const tokens = extractTokens(parsed, yaml);
  const sections = parseSections(body, bodyStartLine);
  return { tokens, sections, raw };
}

/** All token names defined in the doc, sorted ascending. */
export function listTokenNames(doc: TokenDoc): readonly string[] {
  return [...doc.tokens.keys()].sort();
}

/** All tokens of a given role. */
export function tokensByRole(doc: TokenDoc, role: TokenRole): readonly Token[] {
  const out: Token[] = [];
  for (const token of doc.tokens.values()) {
    if (token.role === role) out.push(token);
  }
  return out;
}

/** Every supported token role. Frozen for safe iteration. */
export const ALL_TOKEN_ROLES: readonly TokenRole[] = TOKEN_ROLES;
