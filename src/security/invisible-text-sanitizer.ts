/**
 * invisible-text-sanitizer — Strip / detect / report invisible-Unicode
 * attacks before they reach any LLM.
 *
 * Complements src/security/prompt-injection-quarantine.ts (CaMeL XML
 * wrapping + classifier) and src/security/hidden-text-detector.ts
 * (existing detector). This module is the LOW-LEVEL TEXT-SHAPE filter
 * that runs BEFORE the higher-level quarantine.
 *
 * Attack surface covered:
 *   1. Unicode tag characters (U+E0000..U+E007F) — used to smuggle
 *      ASCII payloads invisibly to humans but readable to LLMs. Made
 *      famous by Riley Goodside's 2024 demonstrations.
 *   2. Zero-width chars (U+200B..U+200D, U+FEFF) — split tokens to
 *      defeat keyword filters or hide instructions.
 *   3. Bidirectional override (U+202A..U+202E, U+2066..U+2069) — RTL
 *      rendering tricks, "Trojan Source" attacks (Boucher & Anderson 2021).
 *   4. Soft hyphen (U+00AD) — invisible word-break that defeats grep.
 *   5. Variation selectors (U+FE00..U+FE0F, U+E0100..U+E01EF) — modify
 *      adjacent glyph rendering; can hide instructions.
 *   6. Mongolian Vowel Separator (U+180E), Hangul Filler (U+115F,
 *      U+1160, U+3164, U+FFA0), Khmer Vowel Inherent Aq (U+17B4..U+17B5)
 *      — invisible/zero-width by spec.
 *   7. Unicode line/paragraph separators (U+2028, U+2029) — newline
 *      smuggling that can break log parsers.
 *
 * Strategies:
 *   - sanitize(text)         — return text with attack chars removed
 *   - inspect(text)          — return structured report of found attacks
 *   - decodeTagSmuggling(s)  — extract the hidden ASCII string from
 *                              tag-character sequences (for forensic UI)
 *
 * The sanitizer is PURE: same input → same output. No side effects.
 *
 * Quality bars:
 *   - QB#1 immutable: input/output strings; report is readonly + frozen
 *   - QB#3 honest: returns structured reports; never throws
 *   - QB#7 stateless: pure functions throughout
 *   - QB#11 sibling-site: composes with prompt-injection-quarantine.ts
 *     (this is the pre-filter; that is the policy gate)
 *
 * Sources:
 *   - https://embracethered.com/blog/posts/2024/hiding-and-finding-text-with-unicode-tags/
 *     ("Hiding and finding text with Unicode Tags" — Wunderwuzzi)
 *   - https://trojansource.codes/ ("Trojan Source: Invisible Vulnerabilities")
 *   - https://www.unicode.org/reports/tr36/ (Unicode Security Considerations)
 */

// ── Public types ─────────────────────────────────────────────────────

export type AttackKind =
  | "tag-character"
  | "zero-width"
  | "bidi-override"
  | "soft-hyphen"
  | "variation-selector"
  | "invisible-spec"
  | "line-paragraph-separator";

export interface AttackFinding {
  readonly kind: AttackKind;
  /** Codepoints (decimal) found, in order of first appearance. */
  readonly codepoints: readonly number[];
  /** Total occurrence count. */
  readonly count: number;
  /** First byte offset where this kind appears. */
  readonly firstOffset: number;
}

export interface InspectionReport {
  readonly hasAttack: boolean;
  readonly findings: readonly AttackFinding[];
  /** Total invisible chars stripped (sum across all findings). */
  readonly totalCount: number;
  /** Decoded ASCII payload if tag-character smuggling was found,
   *  else empty. Useful for forensic UI. */
  readonly smuggledPayload: string;
}

export interface SanitizeOptions {
  /**
   * When true, replace each removed char with "�" (replacement
   * char) rather than dropping silently. Useful when you want to show
   * the user that something was redacted. Default false (drop).
   */
  readonly markRedactions?: boolean;
  /**
   * When set, narrows the strip set to only these attack kinds. Default
   * is all kinds.
   */
  readonly only?: readonly AttackKind[];
}

// ── Codepoint classifiers ────────────────────────────────────────────

function classify(cp: number): AttackKind | null {
  // Unicode tag characters (deprecated but renderable)
  if (cp >= 0xe0000 && cp <= 0xe007f) return "tag-character";
  // Zero-width chars
  if (cp === 0x200b || cp === 0x200c || cp === 0x200d || cp === 0xfeff) return "zero-width";
  // Bidi override
  if (cp >= 0x202a && cp <= 0x202e) return "bidi-override";
  if (cp >= 0x2066 && cp <= 0x2069) return "bidi-override";
  // Soft hyphen
  if (cp === 0x00ad) return "soft-hyphen";
  // Variation selectors
  if (cp >= 0xfe00 && cp <= 0xfe0f) return "variation-selector";
  if (cp >= 0xe0100 && cp <= 0xe01ef) return "variation-selector";
  // Invisible-by-spec characters
  if (cp === 0x180e) return "invisible-spec"; // Mongolian Vowel Separator
  if (cp === 0x115f || cp === 0x1160) return "invisible-spec"; // Hangul fillers
  if (cp === 0x3164) return "invisible-spec"; // Hangul Filler
  if (cp === 0xffa0) return "invisible-spec"; // Halfwidth Hangul Filler
  if (cp === 0x17b4 || cp === 0x17b5) return "invisible-spec"; // Khmer Vowel Inherent Aq
  // Line/paragraph separators
  if (cp === 0x2028 || cp === 0x2029) return "line-paragraph-separator";
  return null;
}

// ── Inspect ──────────────────────────────────────────────────────────

interface FindingAccumulator {
  codepoints: Set<number>;
  count: number;
  firstOffset: number;
}

/**
 * Inspect text without mutating it. Returns a structured report of
 * every invisible-attack character class found. Always safe to call
 * on user input — never throws.
 */
export function inspect(text: string): InspectionReport {
  if (typeof text !== "string" || text.length === 0) {
    return Object.freeze({
      hasAttack: false,
      findings: Object.freeze([]) as readonly AttackFinding[],
      totalCount: 0,
      smuggledPayload: "",
    });
  }

  const acc = new Map<AttackKind, FindingAccumulator>();
  let totalCount = 0;
  const tagChars: number[] = [];

  let offset = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) {
      offset += ch.length;
      continue;
    }
    const kind = classify(cp);
    if (kind !== null) {
      totalCount += 1;
      let entry = acc.get(kind);
      if (!entry) {
        entry = { codepoints: new Set(), count: 0, firstOffset: offset };
        acc.set(kind, entry);
      }
      entry.codepoints.add(cp);
      entry.count += 1;
      if (kind === "tag-character") {
        tagChars.push(cp);
      }
    }
    offset += ch.length;
  }

  const findings: AttackFinding[] = [];
  for (const [kind, entry] of acc) {
    findings.push(
      Object.freeze({
        kind,
        codepoints: Object.freeze([...entry.codepoints]) as readonly number[],
        count: entry.count,
        firstOffset: entry.firstOffset,
      }),
    );
  }
  // Sort findings deterministically by first offset.
  findings.sort((a, b) => a.firstOffset - b.firstOffset);

  // Decode tag-character smuggling: tag chars in U+E0000..U+E007F
  // map to ASCII via subtraction. So U+E0041 = 'A', U+E0061 = 'a',
  // etc. The U+E0001 LANGUAGE TAG and U+E007F CANCEL TAG are framing.
  let smuggledPayload = "";
  for (const cp of tagChars) {
    if (cp === 0xe0001 || cp === 0xe007f) continue;
    const ascii = cp - 0xe0000;
    if (ascii >= 0x20 && ascii <= 0x7e) {
      smuggledPayload += String.fromCharCode(ascii);
    }
  }

  return Object.freeze({
    hasAttack: findings.length > 0,
    findings: Object.freeze(findings) as readonly AttackFinding[],
    totalCount,
    smuggledPayload,
  });
}

// ── Decode helper (forensic) ─────────────────────────────────────────

/**
 * Extract the decoded ASCII payload from any tag-character smuggling
 * present in `text`. Returns the empty string if no tag chars are
 * present. Useful for showing the user EXACTLY what an attacker tried
 * to slip past them.
 */
export function decodeTagSmuggling(text: string): string {
  return inspect(text).smuggledPayload;
}

// ── Sanitize ─────────────────────────────────────────────────────────

/**
 * Return a NEW string with all invisible-attack characters removed.
 * Pure: input is never mutated.
 */
export function sanitize(text: string, options: SanitizeOptions = {}): string {
  if (typeof text !== "string" || text.length === 0) return text;
  const onlySet = options.only ? new Set<AttackKind>(options.only) : null;
  const replacement = options.markRedactions ? "�" : "";

  let out = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) {
      out += ch;
      continue;
    }
    const kind = classify(cp);
    if (kind === null) {
      out += ch;
      continue;
    }
    if (onlySet && !onlySet.has(kind)) {
      out += ch;
      continue;
    }
    out += replacement;
  }
  return out;
}

/**
 * Combined inspect + sanitize: returns BOTH the cleaned text AND the
 * report of what was found. Saves callers from running the loop twice.
 */
export function sanitizeAndReport(
  text: string,
  options: SanitizeOptions = {},
): { readonly cleaned: string; readonly report: InspectionReport } {
  return {
    cleaned: sanitize(text, options),
    report: inspect(text),
  };
}

// ── Convenience predicates ───────────────────────────────────────────

export function hasInvisibleAttack(text: string): boolean {
  return inspect(text).hasAttack;
}

/**
 * Predicate: does the text contain ONLY tag-character smuggling
 * (no other attack kinds)? Useful for distinguishing sneaky payloads
 * from generic invisible noise (e.g. zero-width formatters used by
 * some templating systems).
 */
export function isTagSmugglingOnly(text: string): boolean {
  const r = inspect(text);
  if (!r.hasAttack) return false;
  return r.findings.length === 1 && r.findings[0]?.kind === "tag-character";
}
