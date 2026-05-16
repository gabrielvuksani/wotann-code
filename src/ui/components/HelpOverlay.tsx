/**
 * Help Overlay — paginated, searchable command help.
 *
 * Replaces the 88-line ASCII block at `App.tsx:1600-1690` with a real
 * Ink overlay. The legacy block was a single static system message
 * that didn't scroll, couldn't be searched, and showed every command
 * at once regardless of category — which means on a 24-row terminal
 * the user saw the footer hints first and had to scroll backwards
 * through their transcript to find the commands.
 *
 * ── UX ────────────────────────────────────────────────────────────────────
 *  - Header shows the active category (tab bar across the top).
 *  - Left/Right or Tab cycles categories. Up/Down scrolls within.
 *  - `/` starts type-to-search; the filter applies across categories.
 *  - Esc closes.
 *  - Body lists `<command>  <description>` rows, indented and aligned.
 *
 * ── Categories ────────────────────────────────────────────────────────────
 *  Session · Config · Intelligence · Tools · Execution · Channels ·
 *  Diagnostics · Terminal · Privacy · Misc
 *
 * The category strings match the `SlashCommand.category` union in
 * src/ui/slash-commands/index.ts so a single source of truth populates
 * the overlay automatically.
 *
 * ── Quality bars ──────────────────────────────────────────────────────────
 *  - QB#7 per-mount state: selection/search live in React state.
 *  - QB#6 honest empty state: when a category has no matching commands
 *    we render a friendly "no commands match" line rather than fake one.
 */

import React, { useCallback, useMemo, useState } from "react";
import { Box, Text, useInput } from "ink";
import { useThemeTone } from "../theme/context.js";
import { Card, KeyHintBar } from "./primitives/index.js";

export type HelpCategory =
  | "Session"
  | "Config"
  | "Intelligence"
  | "Tools"
  | "Execution"
  | "Channels"
  | "Diagnostics"
  | "Terminal"
  | "Privacy"
  | "Misc";

export interface HelpEntry {
  readonly command: string;
  readonly description: string;
  readonly category: HelpCategory;
}

interface HelpOverlayProps {
  readonly entries: readonly HelpEntry[];
  readonly onClose: () => void;
  readonly initialCategory?: HelpCategory;
  /** Rows visible at once in the body. */
  readonly maxRows?: number;
}

const CATEGORY_ORDER: readonly HelpCategory[] = [
  "Session",
  "Config",
  "Intelligence",
  "Tools",
  "Execution",
  "Channels",
  "Diagnostics",
  "Terminal",
  "Privacy",
  "Misc",
];

const FOOTER_HINTS = [
  { keys: "←/→ or Tab", description: "category" },
  { keys: "↑/↓", description: "scroll" },
  { keys: "Type", description: "search" },
  { keys: "Esc", description: "close" },
];

const DEFAULT_MAX_ROWS = 14;

export function HelpOverlay({
  entries,
  onClose,
  initialCategory = "Session",
  maxRows = DEFAULT_MAX_ROWS,
}: HelpOverlayProps): React.ReactElement {
  const { tone } = useThemeTone();
  const [categoryIdx, setCategoryIdx] = useState(
    Math.max(0, CATEGORY_ORDER.indexOf(initialCategory)),
  );
  const [scroll, setScroll] = useState(0);
  const [query, setQuery] = useState("");

  const activeCategory = CATEGORY_ORDER[categoryIdx] ?? "Session";

  // Filter entries: by category AND by search query (case-insensitive
  // substring match over command + description).
  const filtered = useMemo<readonly HelpEntry[]>(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (e.category !== activeCategory) return false;
      if (q.length === 0) return true;
      return e.command.toLowerCase().includes(q) || e.description.toLowerCase().includes(q);
    });
  }, [entries, activeCategory, query]);

  const clampScroll = useCallback(
    (s: number) => Math.max(0, Math.min(s, Math.max(0, filtered.length - maxRows))),
    [filtered.length, maxRows],
  );

  useInput((input, key) => {
    if (key.escape) {
      onClose();
      return;
    }
    if (key.leftArrow || (key.shift && key.tab)) {
      setCategoryIdx((p) => Math.max(0, p - 1));
      setScroll(0);
      return;
    }
    if (key.rightArrow || key.tab) {
      setCategoryIdx((p) => Math.min(CATEGORY_ORDER.length - 1, p + 1));
      setScroll(0);
      return;
    }
    if (key.upArrow) {
      setScroll((p) => clampScroll(p - 1));
      return;
    }
    if (key.downArrow) {
      setScroll((p) => clampScroll(p + 1));
      return;
    }
    if (key.backspace || key.delete) {
      setQuery((p) => p.slice(0, -1));
      setScroll(0);
      return;
    }
    if (input && !key.ctrl && !key.meta) {
      setQuery((p) => p + input);
      setScroll(0);
    }
  });

  const visibleEntries = filtered.slice(scroll, scroll + maxRows);
  const commandWidth = Math.max(8, ...filtered.map((e) => e.command.length));

  // Per-category counts (across the ENTRY pool, not the filtered slice)
  // — so the tab labels still reflect the size of each section.
  const countsByCategory = useMemo(() => {
    const counts: Record<HelpCategory, number> = {
      Session: 0,
      Config: 0,
      Intelligence: 0,
      Tools: 0,
      Execution: 0,
      Channels: 0,
      Diagnostics: 0,
      Terminal: 0,
      Privacy: 0,
      Misc: 0,
    };
    for (const e of entries) counts[e.category] += 1;
    return counts;
  }, [entries]);

  return (
    <Card
      tone={tone}
      title={`Help — ${activeCategory}`}
      meta={`${filtered.length} of ${entries.length} commands`}
      accent="primary"
    >
      {/* Category tab strip */}
      <Box flexWrap="wrap" gap={1} marginBottom={1}>
        {CATEGORY_ORDER.map((cat, idx) => {
          const active = idx === categoryIdx;
          const count = countsByCategory[cat];
          return (
            <Text
              key={cat}
              color={active ? tone.primary : tone.muted}
              bold={active}
              dimColor={!active}
            >
              {active ? `[${cat} ${count}]` : `${cat} ${count}`}
            </Text>
          );
        })}
      </Box>

      {/* Search input row */}
      <Box gap={1}>
        <Text color={tone.muted}>filter:</Text>
        <Text color={tone.text}>{query.length === 0 ? "(none)" : query}</Text>
      </Box>

      {/* Body */}
      <Box flexDirection="column" marginTop={1}>
        {visibleEntries.length === 0 ? (
          <Text color={tone.muted}>No commands match in this category.</Text>
        ) : (
          visibleEntries.map((entry) => (
            <Box key={`help-${entry.command}`} gap={1}>
              <Text color={tone.primary} bold>
                {entry.command.padEnd(commandWidth)}
              </Text>
              <Text color={tone.text}>{entry.description}</Text>
            </Box>
          ))
        )}
        {filtered.length > maxRows && (
          <Box marginTop={1}>
            <Text color={tone.muted} dimColor>
              {scroll + visibleEntries.length} / {filtered.length} (↑/↓ scrolls)
            </Text>
          </Box>
        )}
      </Box>

      <Box marginTop={1}>
        <KeyHintBar bindings={FOOTER_HINTS} tone={tone} />
      </Box>
    </Card>
  );
}
