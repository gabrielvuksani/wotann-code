/**
 * CodeBlock — v2 left-gutter code block renderer.
 *
 * Replaces the legacy "rounded card around the code" pattern from
 * `ChatView.tsx` with a per-line `▎` left-gutter accent. Codex uses
 * the same single-character bar (`render/highlight.rs`) — it carries
 * the visual weight of a frame without the cost of a 4-sided border
 * arms race.
 *
 * Highlighter: the three-pass tokenizer (comment → string → keyword)
 * mirrors the one in `ChatView.tsx`. We re-implement here instead of
 * importing to keep the v2 surfaces self-contained (the legacy file
 * stays usable by v1 without circular references). The keyword tables
 * are kept tight so the bundle cost stays small; languages outside
 * the table fall through to "strings + comments only" which still
 * gives a useful visual cue.
 *
 * No frame. No background. Per hard rule §4.5: cards inside the
 * transcript are forbidden.
 */

import React from "react";
import { Box, Text } from "ink";
import { glyph, type Tone } from "../../theme/tokens.js";
import { useThemeTone } from "../../theme/context.js";

export interface CodeBlockProps {
  /** Raw source code (may contain `\n`). */
  readonly code: string;
  /** Language hint — drives the keyword table choice. Default: "". */
  readonly lang?: string;
  /**
   * Optional label rendered above the block (e.g. file path). Drawn
   * dim above the first gutter row so the user knows what they're
   * looking at without needing a frame title.
   */
  readonly label?: string;
}

/**
 * Compact keyword tables — same set as ChatView but pruned to the
 * frequencies actually seen in WOTANN-style transcripts. Adding a
 * language here is a one-line addition.
 */
const LANG_KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  typescript: [
    "const",
    "let",
    "var",
    "function",
    "return",
    "if",
    "else",
    "for",
    "while",
    "switch",
    "case",
    "break",
    "continue",
    "try",
    "catch",
    "finally",
    "throw",
    "new",
    "this",
    "class",
    "extends",
    "interface",
    "type",
    "enum",
    "import",
    "from",
    "export",
    "default",
    "async",
    "await",
    "true",
    "false",
    "null",
    "undefined",
    "typeof",
    "as",
    "is",
    "readonly",
    "private",
    "protected",
    "public",
    "static",
  ],
  javascript: [
    "const",
    "let",
    "var",
    "function",
    "return",
    "if",
    "else",
    "for",
    "while",
    "switch",
    "case",
    "break",
    "continue",
    "try",
    "catch",
    "finally",
    "throw",
    "new",
    "this",
    "class",
    "extends",
    "import",
    "from",
    "export",
    "default",
    "async",
    "await",
    "true",
    "false",
    "null",
    "undefined",
    "typeof",
  ],
  python: [
    "def",
    "class",
    "return",
    "if",
    "elif",
    "else",
    "for",
    "while",
    "break",
    "continue",
    "try",
    "except",
    "finally",
    "raise",
    "with",
    "as",
    "import",
    "from",
    "lambda",
    "True",
    "False",
    "None",
    "and",
    "or",
    "not",
    "is",
    "in",
    "pass",
    "yield",
    "async",
    "await",
  ],
  bash: [
    "if",
    "then",
    "else",
    "elif",
    "fi",
    "for",
    "in",
    "do",
    "done",
    "while",
    "case",
    "esac",
    "function",
    "return",
    "echo",
    "export",
    "local",
  ],
  json: ["true", "false", "null"],
};

const KW_RX_CACHE = new Map<string, RegExp>();

function keywordRegex(lang: string): RegExp | null {
  const keywords = LANG_KEYWORDS[lang.toLowerCase()];
  if (keywords === undefined || keywords.length === 0) return null;
  const cached = KW_RX_CACHE.get(lang);
  if (cached !== undefined) {
    cached.lastIndex = 0;
    return cached;
  }
  const rx = new RegExp(`\\b(${keywords.join("|")})\\b`, "g");
  KW_RX_CACHE.set(lang, rx);
  return rx;
}

/**
 * Highlight a single line's keywords. Stateless; returns an array of
 * Text fragments. Comment / string lines are handled in the outer pass.
 */
function highlightKeywords(
  text: string,
  rx: RegExp | null,
  tone: Tone,
  keyPrefix: string,
): React.ReactNode {
  if (rx === null) return <Text key={keyPrefix}>{text}</Text>;
  rx.lastIndex = 0;
  const out: React.ReactNode[] = [];
  let cursor = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = rx.exec(text)) !== null) {
    const before = text.slice(cursor, m.index);
    if (before.length > 0) out.push(<Text key={`${keyPrefix}-pre-${i}`}>{before}</Text>);
    out.push(
      <Text key={`${keyPrefix}-kw-${i}`} color={tone.primaryMuted} bold>
        {m[0]}
      </Text>,
    );
    cursor = m.index + m[0].length;
    i++;
  }
  const tail = text.slice(cursor);
  if (tail.length > 0) out.push(<Text key={`${keyPrefix}-tail`}>{tail}</Text>);
  return <>{out}</>;
}

/**
 * Render a single source line as React nodes — handling comments,
 * strings, then keywords. The three-pass order matters: strings must
 * be peeled off BEFORE keyword highlighting so quoted text doesn't get
 * mid-word colored (e.g. `"return"` stays a single green span instead
 * of having the word `return` light up inside).
 */
function renderLine(line: string, lang: string, tone: Tone, key: string): React.ReactNode {
  const kwRx = keywordRegex(lang);
  const trimmed = line.trimStart();
  const isComment =
    trimmed.startsWith("//") ||
    (trimmed.startsWith("#") &&
      ["bash", "sh", "zsh", "python", "yaml", "ruby"].includes(lang.toLowerCase()));
  if (isComment) {
    return (
      <Text color={tone.muted} dimColor>
        {line}
      </Text>
    );
  }
  const stringRx = /(['"`])(?:\\.|(?!\1)[^\\])*\1/g;
  const out: React.ReactNode[] = [];
  let cursor = 0;
  let m: RegExpExecArray | null;
  let tokenIdx = 0;
  while ((m = stringRx.exec(line)) !== null) {
    const before = line.slice(cursor, m.index);
    if (before.length > 0) {
      out.push(highlightKeywords(before, kwRx, tone, `${key}-pre-${tokenIdx}`));
    }
    out.push(
      <Text key={`${key}-str-${tokenIdx}`} color={tone.success}>
        {m[0]}
      </Text>,
    );
    cursor = m.index + m[0].length;
    tokenIdx++;
  }
  const tail = line.slice(cursor);
  if (tail.length > 0) out.push(highlightKeywords(tail, kwRx, tone, `${key}-tail`));
  // Empty line: render a single space so Ink reserves the row height.
  if (out.length === 0) return <Text> </Text>;
  return <Text>{out}</Text>;
}

export function CodeBlock({ code, lang = "", label }: CodeBlockProps): React.ReactElement {
  const { tone } = useThemeTone();
  // Strip trailing newline so we don't emit a blank gutter row.
  const trimmedCode = code.endsWith("\n") ? code.slice(0, -1) : code;
  const lines = trimmedCode.length === 0 ? [""] : trimmedCode.split("\n");

  return (
    <Box flexDirection="column">
      {label !== undefined && label.length > 0 && (
        <Box gap={1}>
          <Text color={tone.gutter}>{glyph.gutterAccent}</Text>
          <Text color={tone.muted}>{label}</Text>
          {lang.length > 0 && (
            <Text color={tone.muted} dimColor>
              ({lang})
            </Text>
          )}
        </Box>
      )}
      {lines.map((line, i) => (
        <Box key={`code-line-${i}`} gap={1}>
          <Text color={tone.gutter}>{glyph.gutterAccent}</Text>
          {renderLine(line, lang, tone, `code-${i}`)}
        </Box>
      ))}
    </Box>
  );
}
