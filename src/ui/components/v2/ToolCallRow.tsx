/**
 * ToolCallRow — single-line tool invocation entry rendered inside the
 * v2 borderless transcript.
 *
 * Pattern (Codex `render/highlight.rs` lineage):
 *
 *   ▎ Read src/foo.ts                                     12 K lines
 *   ▎ Edit src/bar.ts                                     +14/-3
 *   ▎ Bash npm run build                                  exit 0
 *
 * The leading `▎` (`glyph.gutterAccent`) is a left-gutter ornament that
 * replaces what the legacy ChatView did with a rounded Card wrap.
 * That's a *huge* visual saving: 4 visible borders collapse to one
 * thin glyph per row.
 *
 * Tool state colors (DeepSeek-TUI three-accent pattern, §2.4):
 *   running → primary (cyan signature) — the moment is happening
 *   ok      → muted (intentionally undercelebrated; don't shout on every Read)
 *   fail    → error (loud red — this is the one a user needs to see)
 *
 * The text content uses `tone.text` so it remains readable against any
 * palette; metadata uses `tone.muted`.
 */

import React from "react";
import { Box, Text } from "ink";
import { glyph, type Tone } from "../../theme/tokens.js";
import { useThemeTone } from "../../theme/context.js";

export type ToolCallState = "running" | "ok" | "fail";

export interface ToolCallRowProps {
  /** Tool name (e.g. `Read`, `Edit`, `Bash`). */
  readonly name: string;
  /** Right-trailing argument summary (e.g. `src/foo.ts`). */
  readonly arg?: string;
  /** Right-aligned metadata (e.g. `12 K lines`, `exit 0`, `+14/-3`). */
  readonly meta?: string;
  /** Tool execution state — drives the leading status glyph + tint. */
  readonly state?: ToolCallState;
}

interface StateStyle {
  /** Tone slot for the leading gutter glyph + status mark. */
  readonly tone: "primary" | "muted" | "error";
  /** Status glyph rendered between gutter and tool name. */
  readonly mark: string;
}

const STATE_STYLES: Readonly<Record<ToolCallState, StateStyle>> = {
  running: { tone: "primary", mark: glyph.statusActive },
  ok: { tone: "muted", mark: glyph.statusOk },
  fail: { tone: "error", mark: glyph.statusFail },
};

/**
 * Pull a tone-key slot from the Tone bundle safely. The keys we use
 * are all top-level string fields, so this is a straightforward index.
 */
function pickToneColor(tone: Tone, slot: "primary" | "muted" | "error"): string {
  return tone[slot];
}

export function ToolCallRow({
  name,
  arg,
  meta,
  state = "ok",
}: ToolCallRowProps): React.ReactElement {
  const { tone } = useThemeTone();
  const style = STATE_STYLES[state];
  const stateColor = pickToneColor(tone, style.tone);

  return (
    <Box justifyContent="space-between">
      <Box gap={1}>
        {/* Left-gutter accent — drawn in `tone.gutter` (muted) so it
            reads as ornament rather than competing with state colors. */}
        <Text color={tone.gutter}>{glyph.gutterAccent}</Text>
        {/* Status mark — running spins (we render a static dot; the
            spinner stays attached to the parent context to avoid
            multiple parallel animation loops). */}
        <Text color={stateColor} bold>
          {style.mark}
        </Text>
        <Text color={tone.text} bold>
          {name}
        </Text>
        {arg !== undefined && arg.length > 0 && <Text color={tone.muted}>{arg}</Text>}
      </Box>
      {meta !== undefined && meta.length > 0 && <Text color={tone.muted}>{meta}</Text>}
    </Box>
  );
}
