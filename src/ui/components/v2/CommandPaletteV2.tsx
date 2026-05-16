/**
 * CommandPaletteV2 — inline-above-composer slash popup.
 *
 * Differences vs the legacy `CommandPalette` (which stays in tree for
 * `Ctrl+P`):
 *
 *   1. Inline positioning — drawn ABOVE the composer frame, not as a
 *      centered overlay. Matches Codex's command popup placement so the
 *      user sees the popup attached to the input they're typing in.
 *
 *   2. Match-offset bolding — each rendered command shows the typed
 *      query characters in BOLD inside the command label (Codex
 *      `Option<Vec<usize>>` pattern). Makes it instantly clear WHY a
 *      command matched (e.g. `/cm` lights up the `c` and `m` of
 *      `/compact`).
 *
 *   3. Section headers — entries can be grouped (built-in / skills /
 *      mcp), DeepSeek-TUI pattern. Each section renders a single muted
 *      header line above its entries.
 *
 *   4. Hard-rule §4.5 #5: match-offset bolding lives ONLY in palettes.
 *      Do not apply it to the transcript or status row.
 *
 * Keyboard model: Arrow keys navigate, Enter selects, Esc dismisses,
 * any other key is *passed up* (this popup does not own typing — the
 * underlying PromptInput stays the input owner; this popup only reacts
 * to the prefix `/query` that the composer hands in via `query`).
 */

import React, { useCallback, useEffect, useState } from "react";
import { Box, Text, useInput } from "ink";
import { glyph } from "../../theme/tokens.js";
import { useThemeTone } from "../../theme/context.js";

/** A single selectable command in the palette. */
export interface V2PaletteEntry {
  /** Slash-prefixed command id, e.g. `/compact`. */
  readonly id: string;
  /** Human label — usually equals `id` but can be richer (e.g. `Compact context`). */
  readonly label: string;
  /** Short description rendered dim after the label. */
  readonly description?: string;
}

/** Grouped section — header + entries. Empty sections are skipped. */
export interface V2PaletteSection {
  /** Section heading rendered dim above the entries. */
  readonly header: string;
  readonly entries: readonly V2PaletteEntry[];
}

export interface CommandPaletteV2Props {
  /** Current typed query (typically `value.slice(1)` from PromptInput). */
  readonly query: string;
  /** Section groups to filter and display. */
  readonly sections: readonly V2PaletteSection[];
  /** Called when the user selects a command (Enter). */
  readonly onSelect: (entry: V2PaletteEntry) => void;
  /** Called when the user dismisses the popup (Esc). */
  readonly onClose: () => void;
  /** Max total rows across all sections. Default 8. */
  readonly maxVisible?: number;
}

/** A matched entry plus the indices that matched the query (for bolding). */
interface MatchedEntry {
  readonly entry: V2PaletteEntry;
  readonly section: string;
  /** Indices into entry.label that the query characters matched. */
  readonly matchedRanges: readonly number[];
  /** Lower is better — used for stable ranking. */
  readonly score: number;
}

/**
 * Fuzzy-match a query against a label. Returns the matched character
 * indices or `null` if any query char is missing. Greedy left-to-right;
 * the score is "sum of gap lengths between matches" — lower = tighter.
 *
 * Empty query matches everything with score 0 and no highlighted ranges.
 */
function fuzzyMatch(label: string, query: string): { ranges: number[]; score: number } | null {
  if (query.length === 0) return { ranges: [], score: 0 };
  const lowerLabel = label.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const ranges: number[] = [];
  let cursor = 0;
  let score = 0;
  for (const ch of lowerQuery) {
    const idx = lowerLabel.indexOf(ch, cursor);
    if (idx === -1) return null;
    if (ranges.length > 0) {
      const lastIdx = ranges[ranges.length - 1] ?? 0;
      score += idx - lastIdx - 1;
    } else {
      score += idx;
    }
    ranges.push(idx);
    cursor = idx + 1;
  }
  return { ranges, score };
}

/**
 * Render a label with the matched character indices in BOLD. Stateless
 * helper so the row map below stays compact.
 */
function renderMatched(
  label: string,
  matchedRanges: readonly number[],
  baseColor: string,
  matchColor: string,
  isActive: boolean,
): React.ReactElement {
  if (matchedRanges.length === 0) {
    return (
      <Text color={baseColor} bold={isActive}>
        {label}
      </Text>
    );
  }
  const ranges = new Set(matchedRanges);
  return (
    <Text>
      {label.split("").map((ch, i) => {
        const isMatch = ranges.has(i);
        return (
          <Text key={`ch-${i}`} color={isMatch ? matchColor : baseColor} bold={isMatch || isActive}>
            {ch}
          </Text>
        );
      })}
    </Text>
  );
}

interface MatchedSection {
  readonly header: string;
  readonly matches: readonly MatchedEntry[];
}

/**
 * Filter + rank a sections list. Sections with zero matches are dropped
 * so an empty section header never paints. Results within a section are
 * sorted by score then label length (ties broken by shortest label —
 * `/log` should beat `/logbook` for query `log`).
 */
function filterSections(
  sections: readonly V2PaletteSection[],
  query: string,
  maxTotal: number,
): MatchedSection[] {
  const filtered: MatchedSection[] = [];
  let remaining = maxTotal;
  for (const section of sections) {
    if (remaining <= 0) break;
    const matches: MatchedEntry[] = [];
    for (const entry of section.entries) {
      const m = fuzzyMatch(entry.label, query);
      if (m === null) continue;
      matches.push({
        entry,
        section: section.header,
        matchedRanges: m.ranges,
        score: m.score,
      });
    }
    matches.sort((a, b) => {
      if (a.score !== b.score) return a.score - b.score;
      return a.entry.label.length - b.entry.label.length;
    });
    const capped = matches.slice(0, remaining);
    if (capped.length > 0) {
      filtered.push({ header: section.header, matches: capped });
      remaining -= capped.length;
    }
  }
  return filtered;
}

const DEFAULT_MAX_VISIBLE = 8;

export function CommandPaletteV2({
  query,
  sections,
  onSelect,
  onClose,
  maxVisible = DEFAULT_MAX_VISIBLE,
}: CommandPaletteV2Props): React.ReactElement | null {
  const { tone } = useThemeTone();
  // Flatten all visible matches into one cursor-addressable list so
  // up/down arrow keys navigate seamlessly across section boundaries.
  const matchedSections = filterSections(sections, query, maxVisible);
  const flatMatches: readonly MatchedEntry[] = matchedSections.flatMap((s) => s.matches);
  const [cursor, setCursor] = useState(0);

  // Clamp cursor when the match set shrinks — typing a more specific
  // query would otherwise leave the highlight stranded on a row that
  // no longer exists.
  useEffect(() => {
    if (cursor >= flatMatches.length) setCursor(Math.max(0, flatMatches.length - 1));
  }, [flatMatches.length, cursor]);

  const handleSelect = useCallback(() => {
    const target = flatMatches[cursor] ?? flatMatches[0];
    if (target === undefined) return;
    onSelect(target.entry);
  }, [flatMatches, cursor, onSelect]);

  useInput((input, key) => {
    if (key.escape) {
      onClose();
      return;
    }
    if (key.return) {
      handleSelect();
      return;
    }
    if (key.upArrow) {
      setCursor((prev) => Math.max(0, prev - 1));
      return;
    }
    if (key.downArrow) {
      setCursor((prev) => Math.min(flatMatches.length - 1, prev + 1));
      return;
    }
    // Pass-through: any other key is the composer's job. We deliberately
    // do NOT update internal query state — the prop drives content.
    void input;
  });

  // Empty-state: render an honest "no matching commands" line so the
  // user knows the popup did open, just nothing matched. Better than
  // silently rendering nothing — that reads as a bug.
  if (flatMatches.length === 0) {
    return (
      <Box flexDirection="column" borderStyle="round" borderColor={tone.warning} paddingX={1}>
        <Text color={tone.muted}>No matching commands</Text>
      </Box>
    );
  }

  // Track the absolute index across sections so we can pick the active
  // row consistently with the cursor state.
  let absoluteIdx = 0;

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={tone.warning} paddingX={1}>
      {matchedSections.map((section, sIdx) => (
        <Box key={`section-${sIdx}-${section.header}`} flexDirection="column">
          {/* Section header — only render if we have multiple sections,
              otherwise the visual band is wasted ink. */}
          {matchedSections.length > 1 && (
            <Text color={tone.muted} dimColor>
              {section.header}
            </Text>
          )}
          {section.matches.map((match) => {
            const isActive = absoluteIdx === cursor;
            const idx = absoluteIdx;
            absoluteIdx += 1;
            return (
              <Box key={`match-${match.entry.id}-${idx}`} gap={1}>
                <Text color={isActive ? tone.warning : tone.border}>
                  {isActive ? glyph.arrowRight : " "}
                </Text>
                {renderMatched(
                  match.entry.label,
                  match.matchedRanges,
                  isActive ? tone.warning : tone.muted,
                  isActive ? tone.warning : tone.primary,
                  isActive,
                )}
                {match.entry.description !== undefined && (
                  <>
                    <Text color={tone.muted}>{glyph.bullet}</Text>
                    <Text color={tone.muted}>{match.entry.description}</Text>
                  </>
                )}
              </Box>
            );
          })}
        </Box>
      ))}
      <Box marginTop={0}>
        <Text color={tone.muted} dimColor>
          ↑/↓ navigate · Enter run · Esc close
        </Text>
      </Box>
    </Box>
  );
}
