/**
 * DESIGN.md linter.
 *
 * Rules enforced:
 * 1. Token aliases ({tokens.color.primary} or {colors.primary}) must resolve.
 * 2. WCAG AA contrast for any explicitly-paired foreground/background tokens.
 * 3. Structural: tokens must have a name + non-empty value, prose annotations
 *    should have a non-empty rationale paragraph.
 *
 * The linter is pure — it operates on a parsed DesignMdAst (from
 * designmd-parser.ts) and returns errors+warnings without I/O.
 *
 * WCAG AA thresholds (W3C SC 1.4.3):
 *   - Normal text: 4.5:1
 *   - Large text (>=18pt regular OR >=14pt bold): 3.0:1
 *
 * Token annotations don't carry size info, so the conservative AA threshold
 * (4.5:1) is applied to all paired tokens unless the pair is explicitly
 * marked as a large-text pair.
 */

import type {
  DesignMdAst,
  DesignMdFrontmatter,
  DesignMdTokenAnnotation,
} from "./designmd-parser.js";

export interface LintLocation {
  readonly line: number;
  readonly col: number;
}

export interface Lint {
  readonly code: string;
  readonly message: string;
  readonly location?: LintLocation;
}

export interface LintReport {
  readonly errors: readonly Lint[];
  readonly warnings: readonly Lint[];
}

const WCAG_AA_NORMAL = 4.5;
const WCAG_AA_LARGE = 3.0;
const ALIAS_RX = /\{([a-zA-Z0-9_.-]+)\}/g;

function srgbToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function relativeLuminance(r: number, g: number, b: number): number {
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

function parseHex(hex: string): { r: number; g: number; b: number } | null {
  const m = hex.trim().match(/^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
  if (!m || typeof m[1] !== "string") return null;
  let h = m[1];
  if (h.length === 3) {
    h = h
      .split("")
      .map((c) => c + c)
      .join("");
  }
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return { r, g, b };
}

/** Compute WCAG 2.x contrast ratio between two sRGB hex colors. Returns 0 on parse failure. */
export function contrastRatio(fgHex: string, bgHex: string): number {
  const fg = parseHex(fgHex);
  const bg = parseHex(bgHex);
  if (!fg || !bg) return 0;
  const lFg = relativeLuminance(fg.r, fg.g, fg.b);
  const lBg = relativeLuminance(bg.r, bg.g, bg.b);
  const lighter = Math.max(lFg, lBg);
  const darker = Math.min(lFg, lBg);
  return (lighter + 0.05) / (darker + 0.05);
}

function tokenLookup(fm: DesignMdFrontmatter, path: string): string | undefined {
  // Path may be "colors.primary" or "tokens.color.primary" (legacy).
  const segments = path.split(".").filter((s) => s.length > 0);
  if (segments.length === 0) return undefined;
  let s = segments;
  if (s[0] === "tokens") s = s.slice(1);
  if (s.length < 2) return undefined;
  const category = s[0];
  const rest = s.slice(1);
  const key = rest.join(".");
  switch (category) {
    case "color":
    case "colors":
      return fm.colors[key];
    case "palette":
    case "palettes": {
      if (rest.length < 2) return undefined;
      const palette = fm.palettes[rest[0] ?? ""];
      if (!palette) return undefined;
      return palette[rest.slice(1).join(".")];
    }
    case "spacing":
      return fm.spacing[key];
    case "rounded":
      return fm.rounded[key];
    default:
      return undefined;
  }
}

function resolveAlias(value: string, fm: DesignMdFrontmatter): string {
  return value.replace(ALIAS_RX, (match, path: string) => {
    const resolved = tokenLookup(fm, path);
    return typeof resolved === "string" ? resolved : match;
  });
}

function findUnresolvedAliases(value: string, fm: DesignMdFrontmatter): string[] {
  const unresolved: string[] = [];
  let m: RegExpExecArray | null;
  ALIAS_RX.lastIndex = 0;
  while ((m = ALIAS_RX.exec(value)) !== null) {
    const path = m[1];
    if (typeof path !== "string") continue;
    if (tokenLookup(fm, path) === undefined) unresolved.push(path);
  }
  return unresolved;
}

function checkAliases(fm: DesignMdFrontmatter): Lint[] {
  const errors: Lint[] = [];
  const visit = (location: string, value: string): void => {
    for (const unresolved of findUnresolvedAliases(value, fm)) {
      errors.push({
        code: "alias.unresolved",
        message: `Unresolved token alias \`{${unresolved}}\` in ${location}`,
      });
    }
  };
  for (const [k, v] of Object.entries(fm.colors)) visit(`colors.${k}`, v);
  for (const [k, v] of Object.entries(fm.spacing)) visit(`spacing.${k}`, v);
  for (const [k, v] of Object.entries(fm.rounded)) visit(`rounded.${k}`, v);
  for (const [name, comp] of Object.entries(fm.components)) {
    for (const [field, val] of Object.entries(comp)) {
      if (typeof val === "string") visit(`components.${name}.${field}`, val);
    }
    if (comp.pair) {
      visit(`components.${name}.pair.fg`, comp.pair.fg);
      visit(`components.${name}.pair.bg`, comp.pair.bg);
    }
  }
  for (const [name, pair] of Object.entries(fm.pairs)) {
    visit(`pairs.${name}.fg`, pair.fg);
    visit(`pairs.${name}.bg`, pair.bg);
  }
  return errors;
}

interface ResolvedPair {
  readonly location: string;
  readonly fg: string;
  readonly bg: string;
  readonly large: boolean;
}

function collectPairs(fm: DesignMdFrontmatter): ResolvedPair[] {
  const out: ResolvedPair[] = [];
  for (const [name, pair] of Object.entries(fm.pairs)) {
    out.push({
      location: `pairs.${name}`,
      fg: resolveAlias(pair.fg, fm),
      bg: resolveAlias(pair.bg, fm),
      large: false,
    });
  }
  for (const [name, comp] of Object.entries(fm.components)) {
    if (comp.pair) {
      out.push({
        location: `components.${name}.pair`,
        fg: resolveAlias(comp.pair.fg, fm),
        bg: resolveAlias(comp.pair.bg, fm),
        large: false,
      });
    }
  }
  return out;
}

function checkContrast(pairs: readonly ResolvedPair[]): Lint[] {
  const errors: Lint[] = [];
  for (const pair of pairs) {
    if (!parseHex(pair.fg) || !parseHex(pair.bg)) continue;
    const ratio = contrastRatio(pair.fg, pair.bg);
    const threshold = pair.large ? WCAG_AA_LARGE : WCAG_AA_NORMAL;
    if (ratio + 1e-9 < threshold) {
      errors.push({
        code: "wcag.aa.contrast",
        message: `${pair.location}: contrast ratio ${ratio.toFixed(2)}:1 between fg=${pair.fg} and bg=${pair.bg} fails WCAG AA (need ${threshold.toFixed(1)}:1)`,
      });
    }
  }
  return errors;
}

function checkStructure(
  fm: DesignMdFrontmatter,
  annotations: readonly DesignMdTokenAnnotation[],
): { errors: Lint[]; warnings: Lint[] } {
  const errors: Lint[] = [];
  const warnings: Lint[] = [];
  const allTokens: Array<{ category: string; name: string; value: string }> = [];
  for (const [k, v] of Object.entries(fm.colors)) {
    allTokens.push({ category: "colors", name: k, value: v });
  }
  for (const [k, v] of Object.entries(fm.spacing)) {
    allTokens.push({ category: "spacing", name: k, value: v });
  }
  for (const [k, v] of Object.entries(fm.rounded)) {
    allTokens.push({ category: "rounded", name: k, value: v });
  }
  for (const t of allTokens) {
    if (t.name.trim().length === 0) {
      errors.push({
        code: "token.missing-name",
        message: `${t.category}: token has empty name`,
      });
    }
    if (t.value.trim().length === 0) {
      errors.push({
        code: "token.missing-value",
        message: `${t.category}.${t.name}: token has empty value`,
      });
    }
  }
  for (const ann of annotations) {
    if (ann.rationale.length === 0) {
      warnings.push({
        code: "rationale.empty",
        message: `Annotation \`${ann.name} (${ann.value})\` has no rationale paragraph`,
      });
    }
  }
  return { errors, warnings };
}

/**
 * Lint a parsed DESIGN.md AST. Pure function; returns immutable report.
 */
export function lintDesignMd(ast: DesignMdAst): LintReport {
  const fm = ast.frontmatter;
  const aliasErrors = checkAliases(fm);
  const pairs = collectPairs(fm);
  const contrastErrors = checkContrast(pairs);
  const structure = checkStructure(fm, ast.tokenAnnotations);
  const errors: Lint[] = [...aliasErrors, ...contrastErrors, ...structure.errors];
  const warnings: Lint[] = [...structure.warnings];
  return { errors, warnings };
}
