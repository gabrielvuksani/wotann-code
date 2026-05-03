/**
 * Chat view: rich message display with role badges, code blocks,
 * tool call formatting, timestamps, and streaming indicator.
 *
 * V9 design polish:
 *   - Role badges pull glyphs + colors from design tokens. Each role
 *     has its own muted-vs-bold balance so the chat scans cleanly.
 *   - The streaming indicator uses the Spinner primitive — same dot
 *     animation as PromptInput / StatusBar, so all "we're working"
 *     surfaces share a single pulse.
 *   - Code-block container uses the rounded-card border style instead
 *     of the bare "single" so embedded code feels like a proper card,
 *     not a sliced rectangle.
 *   - Empty state — no messages — gets a friendly hint instead of a
 *     totally blank chat zone, matching the polish of other surfaces.
 */

import React, { useEffect, useState } from "react";
import { Box, Text } from "ink";
import type { AgentMessage } from "../../core/types.js";
import { glyph, rune, type Tone } from "../theme/tokens.js";
import { useThemeTone } from "../theme/context.js";
import { Spinner } from "./primitives/index.js";

/**
 * Cycle through varied "model is working" phrasing so the spinner
 * doesn't feel frozen during a long reasoning window. Mirrors Claude
 * Code's pattern of "Pondering / Reflecting / Brewing" — the user can
 * SEE that the UI is alive even when the provider isn't shipping
 * tokens yet. Phrases are short, present-continuous, and intentionally
 * varied in connotation (some literal, some playful) so the screen
 * doesn't read like a static loop.
 */
const THINKING_PHRASES = [
  "Thinking",
  "Reasoning",
  "Pondering",
  "Reflecting",
  "Cogitating",
  "Brewing",
  "Plotting",
  "Mulling",
  "Considering",
  "Working",
  "Processing",
] as const;

/**
 * `useElapsedSeconds(active)` — counts whole seconds since `active`
 * flipped to true. Resets when `active` goes false. We use this to
 * surface a "Thinking 5s" reference next to the spinner so the user
 * has a sense of "is this stuck or just slow."
 */
function useElapsedSeconds(active: boolean): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!active) {
      setSeconds(0);
      return undefined;
    }
    const startedAt = Date.now();
    const id = setInterval(() => {
      setSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => clearInterval(id);
  }, [active]);
  return seconds;
}

function useCyclingPhrase(active: boolean, intervalMs = 2200): string {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (!active) {
      setIndex(0);
      return undefined;
    }
    const id = setInterval(() => {
      setIndex((i) => (i + 1) % THINKING_PHRASES.length);
    }, intervalMs);
    return () => clearInterval(id);
  }, [active, intervalMs]);
  return THINKING_PHRASES[index] ?? "Thinking";
}

/**
 * BlinkingTail — cursor-style trailing glyph that toggles visibility
 * every ~500ms. The streaming-text trail used to be a static `▌` that
 * looked dead even though new tokens were arriving every few hundred
 * ms; the blink + bold-on/dim-off rhythm matches a real typing cursor
 * and gives the eye a "this is alive" anchor while text streams.
 */
function BlinkingTail({ tone }: { readonly tone: Tone }): React.ReactElement {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const id = setInterval(() => setVisible((v) => !v), 500);
    return () => clearInterval(id);
  }, []);
  return (
    <Text color={tone.primary} bold={visible} dimColor={!visible}>
      {visible ? "▌" : " "}
    </Text>
  );
}

/**
 * Hand-rolled fenced-block highlighter — three-pass tokenizer over
 * each line: comments → muted, string literals → success-green,
 * keywords → primaryMuted bold. No external dep. Languages with
 * keyword tables: typescript / javascript / python / bash / rust /
 * go / json. Unknown langs fall back to "strings + comments only".
 *
 * Note: `RegExp.prototype.exec` is the standard JavaScript regex
 * matching API — entirely unrelated to `child_process.exec` shell
 * spawning. There's no shell invocation in this module.
 */
const LANG_KEYWORDS: Record<string, readonly string[]> = {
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
    "do",
    "switch",
    "case",
    "default",
    "break",
    "continue",
    "try",
    "catch",
    "finally",
    "throw",
    "new",
    "this",
    "super",
    "class",
    "extends",
    "implements",
    "interface",
    "type",
    "enum",
    "import",
    "from",
    "export",
    "default",
    "async",
    "await",
    "yield",
    "of",
    "in",
    "true",
    "false",
    "null",
    "undefined",
    "void",
    "typeof",
    "instanceof",
    "as",
    "is",
    "readonly",
    "private",
    "protected",
    "public",
    "static",
    "abstract",
    "namespace",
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
    "do",
    "switch",
    "case",
    "default",
    "break",
    "continue",
    "try",
    "catch",
    "finally",
    "throw",
    "new",
    "this",
    "super",
    "class",
    "extends",
    "import",
    "from",
    "export",
    "default",
    "async",
    "await",
    "yield",
    "of",
    "in",
    "true",
    "false",
    "null",
    "undefined",
    "typeof",
    "instanceof",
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
    "global",
    "nonlocal",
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
    "readonly",
    "set",
    "unset",
  ],
  sh: ["if", "then", "else", "elif", "fi", "for", "in", "do", "done", "while", "case", "esac"],
  rust: [
    "fn",
    "let",
    "mut",
    "const",
    "static",
    "if",
    "else",
    "match",
    "for",
    "while",
    "loop",
    "return",
    "break",
    "continue",
    "struct",
    "enum",
    "trait",
    "impl",
    "pub",
    "use",
    "mod",
    "as",
    "in",
    "self",
    "Self",
    "super",
    "where",
    "async",
    "await",
    "move",
    "ref",
    "true",
    "false",
  ],
  go: [
    "func",
    "var",
    "const",
    "type",
    "struct",
    "interface",
    "package",
    "import",
    "if",
    "else",
    "for",
    "range",
    "switch",
    "case",
    "default",
    "break",
    "continue",
    "return",
    "go",
    "defer",
    "select",
    "chan",
    "map",
    "true",
    "false",
    "nil",
  ],
  json: ["true", "false", "null"],
};

const CODE_KEYWORD_RX_CACHE = new Map<string, RegExp>();
function keywordRegex(lang: string): RegExp | null {
  const keywords = LANG_KEYWORDS[lang.toLowerCase()];
  if (!keywords || keywords.length === 0) return null;
  const cached = CODE_KEYWORD_RX_CACHE.get(lang);
  if (cached) return cached;
  const rx = new RegExp(`\\b(${keywords.join("|")})\\b`, "g");
  CODE_KEYWORD_RX_CACHE.set(lang, rx);
  return rx;
}

function highlightCodeBlock(code: string, lang: string, tone: Tone): React.ReactNode {
  const lines = code.split("\n");
  const kwRx = keywordRegex(lang);
  const out: React.ReactNode[] = [];
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx] ?? "";
    const lineKey = `cb-${lineIdx}`;
    const trailingNewline = lineIdx < lines.length - 1 ? "\n" : "";
    const trimmed = line.trimStart();
    const isComment =
      trimmed.startsWith("//") ||
      (trimmed.startsWith("#") &&
        ["bash", "sh", "zsh", "python", "yaml", "ruby"].includes(lang.toLowerCase()));
    if (isComment) {
      out.push(
        <Text key={lineKey} color={tone.muted} dimColor>
          {line}
          {trailingNewline}
        </Text>,
      );
      continue;
    }
    // String spans first so quoted text doesn't get mid-word colored
    // by the keyword pass — i.e. `"return"` stays a string, doesn't
    // light up the bare-word "return" inside.
    const stringRx = /(['"`])(?:\\.|(?!\1)[^\\])*\1/g;
    let cursor = 0;
    let m: RegExpExecArray | null;
    let tokenIdx = 0;
    while ((m = stringRx.exec(line)) !== null) {
      const before = line.slice(cursor, m.index);
      if (before) out.push(highlightKeywords(before, kwRx, tone, `${lineKey}-pre-${tokenIdx}`));
      out.push(
        <Text key={`${lineKey}-str-${tokenIdx}`} color={tone.success}>
          {m[0]}
        </Text>,
      );
      cursor = m.index + m[0].length;
      tokenIdx++;
    }
    const tail = line.slice(cursor);
    if (tail) out.push(highlightKeywords(tail, kwRx, tone, `${lineKey}-tail`));
    if (trailingNewline) out.push(<Text key={`${lineKey}-nl`}>{trailingNewline}</Text>);
  }
  return out;
}

function highlightKeywords(
  text: string,
  rx: RegExp | null,
  tone: Tone,
  keyPrefix: string,
): React.ReactNode {
  if (!rx) return <Text key={keyPrefix}>{text}</Text>;
  rx.lastIndex = 0;
  const out: React.ReactNode[] = [];
  let cursor = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = rx.exec(text)) !== null) {
    const before = text.slice(cursor, m.index);
    if (before) out.push(<Text key={`${keyPrefix}-pre-${i}`}>{before}</Text>);
    out.push(
      <Text key={`${keyPrefix}-kw-${i}`} color={tone.primaryMuted} bold>
        {m[0]}
      </Text>,
    );
    cursor = m.index + m[0].length;
    i++;
  }
  const tail = text.slice(cursor);
  if (tail) out.push(<Text key={`${keyPrefix}-tail`}>{tail}</Text>);
  return out;
}

/**
 * `renderInlineCode(text)` — splits a string by single-backtick spans
 * and renders the inside with the muted-primary tone so inline code
 * (like `setActiveProvider`) stands out from prose without needing a
 * full syntax highlighter. Falls through to a plain Text node when
 * the input has zero backticks (the common case) so we don't pay
 * the split-cost on every chunk.
 */
function renderInlineCode(text: string, tone: Tone): React.ReactNode {
  if (!text.includes("`")) return text;
  // Only single-backtick spans; ChatView's outer formatContent already
  // peeled off triple-backtick fenced blocks.
  const parts = text.split(/(`[^`\n]+`)/g);
  return parts.map((segment, i) => {
    if (segment.startsWith("`") && segment.endsWith("`") && segment.length > 2) {
      return (
        <Text key={`code-${i}`} color={tone.primaryMuted} bold>
          {segment.slice(1, -1)}
        </Text>
      );
    }
    return <Text key={`txt-${i}`}>{segment}</Text>;
  });
}

interface ChatViewProps {
  readonly messages: readonly AgentMessage[];
  readonly isStreaming: boolean;
  readonly streamingContent?: string;
  /**
   * Reasoning-tier providers (codex/gpt-5.5, anthropic extended
   * thinking) emit reasoning deltas BEFORE any answer text. Render
   * them under the "Thinking..." spinner so the user sees the model
   * is actively working — without this, a 5–15s reasoning window
   * looks identical to a hung stream.
   */
  readonly streamingThinking?: string;
  readonly currentModel?: string;
}

interface RoleConfig {
  readonly icon: string;
  readonly accent: keyof Tone;
  readonly label: string;
}

const ROLE_CONFIG: Record<string, RoleConfig> = {
  user: { icon: glyph.pointer, accent: "info", label: "You" },
  assistant: { icon: glyph.badgeAssistant, accent: "primary", label: "WOTANN" },
  // System messages used a heavy `●` + warning yellow which made every
  // routine "Provider switched" / "Memory captured" notification look
  // like a problem demanding attention. Dropped to a thin corner-arrow
  // lead character + muted gray so they read as gentle annotations
  // instead of alerts. Box-style outputs (help tables, mode pickers)
  // override to warning hue inside formatContent so authoritative
  // surfaces still pop.
  system: { icon: "↳", accent: "muted", label: "System" },
  tool: { icon: glyph.bullet, accent: "primaryMuted", label: "Tool" },
};

function formatContent(content: string, role: string, tone: Tone): React.ReactElement {
  // System messages: softer tone (muted) with a leading lead-character
  // when not a structured ASCII-box. Box outputs (help, mode tables)
  // keep their warning hue so the hierarchy stays — they're authoritative
  // surfaces, not gentle nudges.
  if (role === "system") {
    if (content.includes("╭") || content.includes("│")) {
      return <Text color={tone.warning}>{content}</Text>;
    }
    return (
      <Box>
        <Text color={tone.muted}>{content}</Text>
      </Box>
    );
  }

  // Split content into code blocks and text
  const parts: React.ReactElement[] = [];
  const segments = content.split(/(```[\s\S]*?```)/g);

  segments.forEach((segment, i) => {
    if (segment.startsWith("```") && segment.endsWith("```")) {
      // Code block — extract the language tag (```typescript → typescript)
      // and surface it as a small label above the code. Mirrors Claude
      // Code's pattern of "labeled fenced blocks" so users can scan a
      // long answer for the language they care about.
      const langMatch = segment.match(/^```(\w+)?\n?/);
      const lang = langMatch?.[1] ?? "";
      const code = segment.replace(/^```\w*\n?/, "").replace(/\n?```$/, "");
      parts.push(
        <Box key={i} flexDirection="column" marginY={0}>
          {lang && (
            <Box paddingX={1}>
              <Text color={tone.primaryMuted} bold>
                {lang}
              </Text>
            </Box>
          )}
          <Box flexDirection="column" paddingX={1} borderStyle="round" borderColor={tone.border}>
            <Text color={tone.text}>{highlightCodeBlock(code, lang, tone)}</Text>
          </Box>
        </Box>,
      );
    } else if (segment.trim()) {
      // Regular text — render in primary text color for assistant
      // messages, role-default for others. Inline `backticks` get
      // highlighted via renderInlineCode so terms like `setActiveProvider`
      // visually pop without needing full syntax highlighting.
      parts.push(
        <Text key={i} wrap="wrap" color={role === "assistant" ? tone.text : undefined}>
          {renderInlineCode(segment, tone)}
        </Text>,
      );
    }
  });

  return <Box flexDirection="column">{parts}</Box>;
}

function MessageBubble({
  message,
  tone,
}: {
  readonly message: AgentMessage;
  readonly tone: Tone;
}): React.ReactElement {
  const config = ROLE_CONFIG[message.role] ?? ROLE_CONFIG["system"]!;
  const accentColor = tone[config.accent];

  return (
    <Box flexDirection="column" marginBottom={1}>
      {/* Header: icon + role + model/tool badge */}
      <Box gap={1}>
        <Text color={accentColor} bold>
          {config.icon} {config.label}
        </Text>
        {message.model && <Text color={tone.muted}>({message.model})</Text>}
        {message.toolName && (
          <Box>
            <Text color={tone.primaryMuted}>[</Text>
            <Text color={tone.primary}>{message.toolName}</Text>
            <Text color={tone.primaryMuted}>]</Text>
          </Box>
        )}
        {message.tokensUsed && message.tokensUsed > 0 && (
          <Text color={tone.muted}>{message.tokensUsed.toLocaleString()}t</Text>
        )}
      </Box>

      {/* Content */}
      <Box paddingLeft={3}>{formatContent(message.content, message.role, tone)}</Box>
    </Box>
  );
}

export function ChatView({
  messages,
  isStreaming,
  streamingContent,
  streamingThinking,
  currentModel,
}: ChatViewProps): React.ReactElement {
  const { tone } = useThemeTone();

  // Empty state — encourage the user with a tiny help hint instead of
  // an utterly blank chat pane.
  const showEmpty = messages.length === 0 && !isStreaming;

  return (
    <Box flexDirection="column" flexGrow={1} paddingX={1}>
      {showEmpty && (
        <Box flexDirection="column" paddingY={1} paddingX={1} gap={1}>
          <Box gap={1}>
            <Text color={tone.rune} bold>
              {rune.ask}
            </Text>
            <Text color={tone.text} bold>
              Ready when you are.
            </Text>
          </Box>
          <Text color={tone.muted}>
            Type a question, drop a path with @file, or press / for commands.
          </Text>
        </Box>
      )}

      {messages.map((msg, i) => (
        <MessageBubble key={`msg-${i}-${msg.role}`} message={msg} tone={tone} />
      ))}

      {/* Streaming response — adds breathing room above by keeping the
          assistant header on its own line, and a token-rate readout
          (chars/sec proxy) so the user gets a tactile sense of progress
          without us having to tokenise on the client. Premium-feel
          touch: even on Claude Opus 4.7 (no extended-thinking deltas
          available by default), the tactile rate display gives the
          same "model is working" cue the codex reasoning surface
          provides. */}
      {/* The streaming bubble gets a left-border accent so the active
          turn visually stands apart from the static message history.
          Cursor/Linear use the same "left bar = currently happening"
          convention. Top/right/bottom borders are off so the chrome
          stays subtle — only the leading vertical bar in success-tone. */}
      {isStreaming && streamingContent && (
        <Box
          flexDirection="column"
          marginBottom={1}
          marginTop={1}
          borderStyle="single"
          borderLeft={true}
          borderTop={false}
          borderRight={false}
          borderBottom={false}
          borderColor={tone.success}
          paddingLeft={1}
        >
          <StreamingHeader
            tone={tone}
            currentModel={currentModel}
            streamingContent={streamingContent}
          />
          <Box paddingLeft={2}>
            <Text wrap="wrap" color={tone.text}>
              {renderInlineCode(streamingContent, tone)}
            </Text>
            <BlinkingTail tone={tone} />
          </Box>
        </Box>
      )}

      {/* Waiting for first text token. When the provider streams
          reasoning deltas first (codex/gpt-5.5, anthropic extended
          thinking), surface them under the spinner so the user sees
          the model is actively working — without this, a 5–15s
          reasoning window is indistinguishable from a hang.
          Spinner label cycles + elapsed counter so the surface
          doesn't feel frozen even when the provider IS slow. */}
      <ThinkingSurface
        active={isStreaming && !streamingContent}
        thinking={streamingThinking ?? ""}
        tone={tone}
      />
    </Box>
  );
}

/**
 * Streaming header — assistant badge + model + spinner + chars/sec rate.
 * The rate readout uses character count as a token proxy (avoids
 * pulling in a tokenizer just for a status indicator) and updates
 * every ~500ms so it feels live without thrashing the render loop.
 *
 * Why this matters: for non-thinking models (Claude Opus 4.7 default,
 * Gemini, openai chat-completions without reasoning), the user
 * otherwise gets ZERO progress signal beyond the streaming text
 * itself. Once you've stared at "Thinking…" for 3 seconds you start
 * to suspect a hang. A live "27 ch/s" readout removes all doubt.
 */
function StreamingHeader({
  tone,
  currentModel,
  streamingContent,
}: {
  readonly tone: Tone;
  readonly currentModel?: string;
  readonly streamingContent: string;
}): React.ReactElement {
  const [snapshot, setSnapshot] = useState({ chars: 0, t: Date.now() });
  const [rate, setRate] = useState<number | null>(null);
  useEffect(() => {
    const id = setInterval(() => {
      const now = Date.now();
      const dt = (now - snapshot.t) / 1000;
      const dchars = streamingContent.length - snapshot.chars;
      if (dt > 0.4) {
        setRate(dchars / dt);
        setSnapshot({ chars: streamingContent.length, t: now });
      }
    }, 500);
    return () => clearInterval(id);
  }, [streamingContent, snapshot]);
  return (
    <Box gap={1}>
      <Text color={tone.primary} bold>
        {glyph.badgeAssistant} WOTANN
      </Text>
      {currentModel && <Text color={tone.muted}>({currentModel})</Text>}
      <Spinner tone={tone} accent="primary" />
      {rate !== null && rate > 0 && (
        <>
          <Text color={tone.border}>·</Text>
          <Text color={tone.muted}>{Math.round(rate)} ch/s</Text>
        </>
      )}
    </Box>
  );
}

/**
 * The "we're waiting on the model" surface. Pulled out of ChatView so
 * the cycling phrase + elapsed-seconds hooks don't fire on every
 * message render and so the surface can re-render independently
 * without dragging the rest of the chat with it.
 *
 * Two-tier display:
 *   - Tier 1 (always): cycling phrase + elapsed seconds + thinking-
 *     char counter. Works for every provider regardless of whether
 *     they stream reasoning deltas.
 *   - Tier 2 (when reasoning deltas arrive): tail-rendered last 6
 *     lines of the chain-of-thought. Only fills for codex/gpt-5.5
 *     reasoning_summary_text.delta and anthropic thinking_delta.
 *
 * Premium polish: when no thinking text is streaming, the elapsed
 * counter promotes from "5s" → "5s · drafting" → "5s · drafting (8s)"
 * so the surface keeps evolving even on a non-reasoning model.
 */
function ThinkingSurface({
  active,
  thinking,
  tone,
}: {
  readonly active: boolean;
  readonly thinking: string;
  readonly tone: Tone;
}): React.ReactElement | null {
  const phrase = useCyclingPhrase(active);
  const seconds = useElapsedSeconds(active);
  if (!active) return null;
  const elapsedLabel = seconds < 1 ? "" : `${seconds}s`;
  const hasThinkingText = thinking.trim().length > 0;
  // Char-count cue for thinking deltas — gives the user a sense of
  // depth even when the tail-rendered text doesn't fit on screen.
  const thinkingChars = thinking.length;
  return (
    <Box flexDirection="column" paddingLeft={1} gap={1} marginTop={1}>
      <Box gap={1}>
        <Spinner tone={tone} accent="primary" label={`${phrase}…`} />
        {elapsedLabel && <Text color={tone.muted}>· {elapsedLabel}</Text>}
        {hasThinkingText && (
          <>
            <Text color={tone.border}>·</Text>
            <Text color={tone.muted}>{thinkingChars} ch reasoning</Text>
          </>
        )}
        {!hasThinkingText && seconds >= 5 && (
          <>
            <Text color={tone.border}>·</Text>
            <Text color={tone.muted} dimColor>
              {seconds >= 15 ? "drafting (slow)" : "drafting"}
            </Text>
          </>
        )}
      </Box>
      {hasThinkingText && (
        <Box paddingLeft={2}>
          <Text dimColor wrap="wrap">
            {/* Tail-render: keep only the last 6 lines so the reasoning
                trail doesn't push the rest of the chat off-screen on a
                long chain-of-thought. */}
            {thinking.split("\n").slice(-6).join("\n")}
          </Text>
        </Box>
      )}
    </Box>
  );
}
