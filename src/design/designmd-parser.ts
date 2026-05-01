/**
 * DESIGN.md parser.
 *
 * DESIGN.md (google-labs-code spec) combines YAML frontmatter design tokens
 * with markdown rationale prose. The frontmatter is the normative machine-
 * readable spec; the markdown body documents *why* the tokens exist
 * ("Boston Clay" — name + value + why).
 *
 * Format reference:
 *
 *   ---
 *   name: Heritage
 *   colors:
 *     primary: "#1A1C1E"
 *     pair-cta:
 *       fg: "{colors.primary}"
 *       bg: "{colors.tertiary}"
 *   typography:
 *     h1:
 *       fontFamily: Public Sans
 *       fontSize: 3rem
 *   spacing:
 *     sm: 8px
 *   ---
 *
 *   ## Colors
 *   - **Primary (#1A1C1E):** Deep ink for headlines and core text.
 *
 * This is a different, more narrative format than W3C DTCG (handled by
 * design-tokens-parser.ts). Both can coexist — DTCG is for handoff bundles,
 * DESIGN.md is for human-readable design system docs that agents can lint.
 *
 * The parser is pure: callers pass the raw markdown string and receive an
 * immutable AST. No I/O. No exceptions thrown for normal "missing section"
 * conditions; only thrown errors are for malformed YAML.
 */

import YAML from "yaml";

export interface DesignMdTypographyToken {
  readonly fontFamily?: string;
  readonly fontSize?: string;
  readonly fontWeight?: string | number;
  readonly lineHeight?: string | number;
  readonly letterSpacing?: string;
  readonly fontFeature?: string;
  readonly fontVariation?: string;
}

export interface DesignMdPair {
  readonly fg: string;
  readonly bg: string;
}

export interface DesignMdComponent {
  readonly backgroundColor?: string;
  readonly textColor?: string;
  readonly typography?: string;
  readonly rounded?: string;
  readonly padding?: string;
  readonly size?: string;
  readonly height?: string;
  readonly width?: string;
  readonly pair?: DesignMdPair;
}

export interface DesignMdFrontmatter {
  readonly version?: string;
  readonly name?: string;
  readonly description?: string;
  readonly colors: Readonly<Record<string, string>>;
  readonly palettes: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly typography: Readonly<Record<string, DesignMdTypographyToken>>;
  readonly spacing: Readonly<Record<string, string>>;
  readonly rounded: Readonly<Record<string, string>>;
  readonly components: Readonly<Record<string, DesignMdComponent>>;
  readonly pairs: Readonly<Record<string, DesignMdPair>>;
}

export interface DesignMdSection {
  readonly title: string;
  readonly body: string;
  readonly line: number;
}

export interface DesignMdTokenAnnotation {
  readonly name: string;
  readonly value: string;
  readonly rationale: string;
}

export interface DesignMdAst {
  readonly frontmatter: DesignMdFrontmatter;
  readonly sections: readonly DesignMdSection[];
  readonly tokenAnnotations: readonly DesignMdTokenAnnotation[];
  readonly raw: string;
}

const FRONTMATTER_FENCE = "---";
const TOKEN_ANNOTATION_RX = /\*\*([^*]+?)\s*\(([^)]+)\)\s*:?\*\*\s*(.*)/;

function isStringRecord(value: unknown): value is Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  for (const v of Object.values(value)) {
    if (typeof v !== "string") return false;
  }
  return true;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asStringRecord(value: unknown): Record<string, string> {
  if (!isObjectRecord(value)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === "string") out[k] = v;
    else if (typeof v === "number" || typeof v === "boolean") out[k] = String(v);
  }
  return out;
}

function asTypographyMap(value: unknown): Record<string, DesignMdTypographyToken> {
  if (!isObjectRecord(value)) return {};
  const out: Record<string, DesignMdTypographyToken> = {};
  for (const [tokenName, raw] of Object.entries(value)) {
    if (!isObjectRecord(raw)) continue;
    const tok: DesignMdTypographyToken = {
      fontFamily: typeof raw.fontFamily === "string" ? raw.fontFamily : undefined,
      fontSize: typeof raw.fontSize === "string" ? raw.fontSize : undefined,
      fontWeight:
        typeof raw.fontWeight === "string" || typeof raw.fontWeight === "number"
          ? raw.fontWeight
          : undefined,
      lineHeight:
        typeof raw.lineHeight === "string" || typeof raw.lineHeight === "number"
          ? raw.lineHeight
          : undefined,
      letterSpacing: typeof raw.letterSpacing === "string" ? raw.letterSpacing : undefined,
      fontFeature: typeof raw.fontFeature === "string" ? raw.fontFeature : undefined,
      fontVariation: typeof raw.fontVariation === "string" ? raw.fontVariation : undefined,
    };
    out[tokenName] = tok;
  }
  return out;
}

function asPalettes(value: unknown): Record<string, Record<string, string>> {
  if (!isObjectRecord(value)) return {};
  const out: Record<string, Record<string, string>> = {};
  for (const [k, v] of Object.entries(value)) {
    if (isStringRecord(v)) out[k] = { ...v };
  }
  return out;
}

function asPair(value: unknown): DesignMdPair | undefined {
  if (!isObjectRecord(value)) return undefined;
  const fg = value.fg;
  const bg = value.bg;
  if (typeof fg !== "string" || typeof bg !== "string") return undefined;
  return { fg, bg };
}

function asComponents(value: unknown): Record<string, DesignMdComponent> {
  if (!isObjectRecord(value)) return {};
  const out: Record<string, DesignMdComponent> = {};
  for (const [name, raw] of Object.entries(value)) {
    if (!isObjectRecord(raw)) continue;
    const pair = asPair(raw.pair);
    const comp: DesignMdComponent = {
      backgroundColor: typeof raw.backgroundColor === "string" ? raw.backgroundColor : undefined,
      textColor: typeof raw.textColor === "string" ? raw.textColor : undefined,
      typography: typeof raw.typography === "string" ? raw.typography : undefined,
      rounded: typeof raw.rounded === "string" ? raw.rounded : undefined,
      padding: typeof raw.padding === "string" ? raw.padding : undefined,
      size: typeof raw.size === "string" ? raw.size : undefined,
      height: typeof raw.height === "string" ? raw.height : undefined,
      width: typeof raw.width === "string" ? raw.width : undefined,
      pair,
    };
    out[name] = comp;
  }
  return out;
}

function asPairs(value: unknown): Record<string, DesignMdPair> {
  if (!isObjectRecord(value)) return {};
  const out: Record<string, DesignMdPair> = {};
  for (const [k, v] of Object.entries(value)) {
    const pair = asPair(v);
    if (pair) out[k] = pair;
  }
  return out;
}

interface SplitResult {
  readonly frontmatterYaml: string;
  readonly body: string;
  readonly bodyStartLine: number;
}

function splitFrontmatter(raw: string): SplitResult {
  const lines = raw.split(/\r?\n/);
  if (lines[0]?.trim() !== FRONTMATTER_FENCE) {
    return { frontmatterYaml: "", body: raw, bodyStartLine: 1 };
  }
  let closeIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]?.trim() === FRONTMATTER_FENCE) {
      closeIdx = i;
      break;
    }
  }
  if (closeIdx === -1) {
    throw new Error("DESIGN.md frontmatter: opening `---` fence has no closing `---` fence");
  }
  const frontmatterYaml = lines.slice(1, closeIdx).join("\n");
  const body = lines.slice(closeIdx + 1).join("\n");
  return { frontmatterYaml, body, bodyStartLine: closeIdx + 2 };
}

function parseSections(body: string, bodyStartLine: number): DesignMdSection[] {
  const lines = body.split(/\r?\n/);
  const sections: DesignMdSection[] = [];
  let current: { title: string; line: number; lines: string[] } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const m = line.match(/^##\s+(.+?)\s*$/);
    if (m && typeof m[1] === "string") {
      if (current) {
        sections.push({
          title: current.title,
          body: current.lines.join("\n").trim(),
          line: current.line,
        });
      }
      current = { title: m[1], line: bodyStartLine + i, lines: [] };
      continue;
    }
    if (current) current.lines.push(line);
  }
  if (current) {
    sections.push({
      title: current.title,
      body: current.lines.join("\n").trim(),
      line: current.line,
    });
  }
  return sections;
}

function parseTokenAnnotations(sections: readonly DesignMdSection[]): DesignMdTokenAnnotation[] {
  const out: DesignMdTokenAnnotation[] = [];
  for (const section of sections) {
    const lines = section.body.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.replace(/^\s*[-*]\s+/, "");
      const match = trimmed.match(TOKEN_ANNOTATION_RX);
      if (!match) continue;
      const name = match[1]?.trim() ?? "";
      const value = match[2]?.trim() ?? "";
      const rationale = match[3]?.trim() ?? "";
      if (name.length === 0) continue;
      out.push({ name, value, rationale });
    }
  }
  return out;
}

/**
 * Parse a DESIGN.md file (raw markdown string) into an immutable AST.
 *
 * Throws if the YAML frontmatter is malformed. Missing fields are filled with
 * empty objects so callers can iterate without null-checking every category.
 */
export function parseDesignMd(raw: string): DesignMdAst {
  if (typeof raw !== "string") {
    throw new TypeError("parseDesignMd: input must be a string");
  }
  const { frontmatterYaml, body, bodyStartLine } = splitFrontmatter(raw);
  let parsed: unknown = {};
  if (frontmatterYaml.trim().length > 0) {
    try {
      parsed = YAML.parse(frontmatterYaml) ?? {};
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`DESIGN.md frontmatter YAML is malformed: ${msg}`);
    }
  }
  if (!isObjectRecord(parsed)) {
    throw new Error("DESIGN.md frontmatter must be a YAML mapping (key: value pairs)");
  }
  const fm: DesignMdFrontmatter = {
    version: typeof parsed.version === "string" ? parsed.version : undefined,
    name: typeof parsed.name === "string" ? parsed.name : undefined,
    description: typeof parsed.description === "string" ? parsed.description : undefined,
    colors: asStringRecord(parsed.colors),
    palettes: asPalettes(parsed.palettes),
    typography: asTypographyMap(parsed.typography),
    spacing: asStringRecord(parsed.spacing),
    rounded: asStringRecord(parsed.rounded),
    components: asComponents(parsed.components),
    pairs: asPairs(parsed.pairs),
  };
  const sections = parseSections(body, bodyStartLine);
  const tokenAnnotations = parseTokenAnnotations(sections);
  return {
    frontmatter: fm,
    sections,
    tokenAnnotations,
    raw,
  };
}
